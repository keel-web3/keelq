// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IQuantumGateVerifier {
    function verify(address key, bytes calldata message, bytes calldata signature) external view returns (bool);
}

interface IGatedGators {
    function ownerOf(uint256 id) external view returns (address);
    function balanceOf(address owner) external view returns (uint256);
    function royaltyInfo(uint256 id, uint256 price) external view returns (address, uint256);
}

interface IOrderStatus {
    struct Item { uint8 itemType; address token; uint256 identifierOrCriteria; uint256 startAmount; uint256 endAmount; }
    struct Payment { uint8 itemType; address token; uint256 identifierOrCriteria; uint256 startAmount; uint256 endAmount; address recipient; }
    struct Components {
        address offerer; address zone; Item[] offer; Payment[] consideration;
        uint8 orderType; uint256 startTime; uint256 endTime; bytes32 zoneHash; uint256 salt; bytes32 conduitKey; uint256 counter;
    }
    function getOrderHash(Components calldata order) external view returns (bytes32);
    function getCounter(address offerer) external view returns (uint256);
    function getOrderStatus(bytes32 hash) external view returns (bool, bool, uint256, uint256);
}

/// @notice One-asset Base pilot. Buyers use native Seaport settlement, including
///         its authenticated SignedZone checks. Other transfers fail closed.
contract SignedZoneQuantumGate {
    address public constant ZONE = 0x000056F7000000EcE9003ca63978907a00FFD100;
    address public constant CONDUIT = 0x1E0049783F008A0085193E00003D00cd54003c71;
    bytes32 public constant CONDUIT_KEY = 0x0000007b02230091a7ed01230072f7006a004d60a8d4e71d599b8104250f0000;
    address public immutable seller;
    uint256 public immutable tokenId;
    bytes4 public immutable interfaceId;
    IGatedGators public immutable collection;
    IOrderStatus public immutable seaport;
    IQuantumGateVerifier public immutable verifier;
    address public immutable key;
    bytes32 public orderHash;
    uint256 private expiry;
    uint256 private activeBalance;
    bool public sold;

    error TransferDenied();
    event OrderSealed(bytes32 indexed hash, uint256 indexed id, uint256 price);
    event OrderSettled(bytes32 indexed hash, uint256 indexed id, address recipient);

    constructor(IGatedGators nft, address owner, uint256 id, bytes4 legacyInterface,
                IOrderStatus market, IQuantumGateVerifier checker, address publicKey) {
        collection = nft;
        seller = owner;
        tokenId = id;
        interfaceId = legacyInterface;
        seaport = market;
        verifier = checker;
        key = publicKey;
    }

    function supportsInterface(bytes4 id) external view returns (bool) {
        return id == interfaceId || id == 0x01ffc9a7;
    }

    function digest(bytes32 hash) public view returns (bytes32) {
        return keccak256(abi.encode("SignedZone TokenGators quantum order", block.chainid, address(this),
            address(collection), seller, tokenId, hash));
    }

    function sealOrder(IOrderStatus.Components calldata order, bytes calldata proof) external {
        if (sold || orderHash != bytes32(0) || order.offerer != seller || order.zone != ZONE || order.orderType != 2 ||
            order.conduitKey != CONDUIT_KEY || order.counter != seaport.getCounter(seller) ||
            order.endTime <= block.timestamp || order.startTime >= order.endTime ||
            order.offer.length != 1 || collection.ownerOf(tokenId) != seller) revert TransferDenied();
        IOrderStatus.Item calldata item = order.offer[0];
        if (item.itemType != 2 || item.token != address(collection) || item.identifierOrCriteria != tokenId ||
            item.startAmount != 1 || item.endAmount != 1) revert TransferDenied();
        uint256 price;
        uint256 sellerPayment;
        for (uint256 i; i < order.consideration.length; ++i) {
            IOrderStatus.Payment calldata payment = order.consideration[i];
            if (payment.itemType != 0 || payment.token != address(0) || payment.identifierOrCriteria != 0 ||
                payment.startAmount == 0 || payment.startAmount != payment.endAmount) revert TransferDenied();
            price += payment.startAmount;
            if (payment.recipient == seller) sellerPayment += payment.startAmount;
        }
        (address receiver, uint256 due) = collection.royaltyInfo(tokenId, price);
        uint256 paid;
        for (uint256 i; i < order.consideration.length; ++i) {
            if (order.consideration[i].recipient == receiver) paid += order.consideration[i].startAmount;
        }
        bytes32 hash = seaport.getOrderHash(order);
        if (sellerPayment == 0 || due == 0 || paid != due || proof.length != 2420 ||
            !verifier.verify(key, abi.encodePacked(digest(hash)), proof)) revert TransferDenied();
        orderHash = hash;
        expiry = order.endTime;
        emit OrderSealed(hash, tokenId, price);
    }

    function beforeAuthorizedTransfer(address operator, address token) external {
        if (msg.sender != ZONE || token != address(collection) || operator != CONDUIT || sold ||
            activeBalance != 0 || orderHash == bytes32(0) || block.timestamp > expiry ||
            collection.ownerOf(tokenId) != seller) revert TransferDenied();
        (, bool cancelled, uint256 filled,) = seaport.getOrderStatus(orderHash);
        if (cancelled || filled != 0) revert TransferDenied();
        activeBalance = collection.balanceOf(seller);
    }

    function applyCollectionTransferPolicy(address operator, address from, address to) external view {
        if (msg.sender != address(collection) || operator != CONDUIT || from != seller || to == seller ||
            activeBalance == 0 || collection.balanceOf(seller) != activeBalance ||
            collection.ownerOf(tokenId) != seller || !_fullyFilled()) revert TransferDenied();
    }

    function afterAuthorizedTransfer(address token) external {
        if (msg.sender != ZONE || token != address(collection) || activeBalance == 0 ||
            collection.balanceOf(seller) + 1 != activeBalance || !_fullyFilled()) revert TransferDenied();
        address buyer = collection.ownerOf(tokenId);
        if (buyer == seller) revert TransferDenied();
        activeBalance = 0;
        sold = true;
        emit OrderSettled(orderHash, tokenId, buyer);
    }

    function _fullyFilled() private view returns (bool) {
        (, bool cancelled, uint256 filled, uint256 size) = seaport.getOrderStatus(orderHash);
        return !cancelled && size != 0 && filled == size;
    }
}
