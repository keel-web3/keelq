// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { IOrderStatus, IQuantumGateVerifier, IGatedGators } from "./SignedZoneQuantumGate.sol";

interface IGatorApprovals is IGatedGators {
    function tokensOfOwner(address owner) external view returns (uint256[] memory);
    function getApproved(uint256 id) external view returns (address);
    function isApprovedForAll(address owner, address operator) external view returns (bool);
}

/// @notice A one-order Base pilot that reads the ordinary Seaport fill state.
contract OrderStatusQuantumGate {
    address public constant ZONE = 0x000056F7000000EcE9003ca63978907a00FFD100;
    address public constant CONDUIT = 0x1E0049783F008A0085193E00003D00cd54003c71;
    bytes32 public constant CONDUIT_KEY = 0x0000007b02230091a7ed01230072f7006a004d60a8d4e71d599b8104250f0000;

    address public immutable seller;
    uint256 public immutable tokenId;
    IGatorApprovals public immutable collection;
    IOrderStatus public immutable seaport;
    IQuantumGateVerifier public immutable verifier;
    address public immutable key;

    bytes32 public orderHash;
    uint256 public expiry;

    error TransferDenied();
    event OrderSealed(bytes32 indexed hash, uint256 indexed id, uint256 price);

    constructor(IGatorApprovals nft, address owner, uint256 id,
                IOrderStatus market, IQuantumGateVerifier checker, address publicKey) {
        collection = nft;
        seller = owner;
        tokenId = id;
        seaport = market;
        verifier = checker;
        key = publicKey;
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x00000000 || interfaceId == 0x01ffc9a7;
    }

    function digest(bytes32 hash) public view returns (bytes32) {
        return keccak256(abi.encode("Gator Seaport order status approval", block.chainid, address(this),
            address(collection), seller, tokenId, hash));
    }

    function sealOrder(IOrderStatus.Components calldata order, bytes calldata proof) external {
        if (orderHash != bytes32(0) || order.offerer != seller || !_acceptOrder(order) ||
            order.conduitKey != CONDUIT_KEY || order.counter != seaport.getCounter(seller) ||
            order.endTime <= block.timestamp || order.startTime >= order.endTime ||
            order.offer.length != 1 || collection.ownerOf(tokenId) != seller) revert TransferDenied();
        IOrderStatus.Item calldata item = order.offer[0];
        if (item.itemType != 2 || item.token != address(collection) || item.identifierOrCriteria != tokenId ||
            item.startAmount != 1 || item.endAmount != 1) revert TransferDenied();

        uint256 price;
        uint256 sellerPaid;
        for (uint256 i; i < order.consideration.length; ++i) {
            IOrderStatus.Payment calldata payment = order.consideration[i];
            if (payment.itemType != 0 || payment.token != address(0) || payment.identifierOrCriteria != 0 ||
                payment.startAmount == 0 || payment.startAmount != payment.endAmount) revert TransferDenied();
            price += payment.startAmount;
            if (payment.recipient == seller) sellerPaid += payment.startAmount;
        }
        (address receiver, uint256 due) = collection.royaltyInfo(tokenId, price);
        uint256 royalty;
        for (uint256 i; i < order.consideration.length; ++i) {
            if (order.consideration[i].recipient == receiver) royalty += order.consideration[i].startAmount;
        }
        bytes32 hash = seaport.getOrderHash(order);
        if (sellerPaid == 0 || due == 0 || royalty != due ||
            proof.length != 2420 || !verifier.verify(key, abi.encodePacked(digest(hash)), proof)) revert TransferDenied();
        orderHash = hash;
        expiry = order.endTime;
        emit OrderSealed(hash, tokenId, price);
    }

    function applyCollectionTransferPolicy(address operator, address from, address to) public view virtual {
        if (msg.sender != address(collection) || operator != CONDUIT || from != seller || to == seller ||
            orderHash == bytes32(0) || block.timestamp > expiry ||
            collection.ownerOf(tokenId) != seller || !_fullyFilled() ||
            collection.getApproved(tokenId) != CONDUIT || collection.isApprovedForAll(seller, CONDUIT)) {
            revert TransferDenied();
        }
        // The deployed Gator collection calls the legacy validator without a token ID.
        // Require the signed edition to be the only one this conduit could move.
        uint256[] memory owned = collection.tokensOfOwner(seller);
        for (uint256 i; i < owned.length; ++i) {
            if (owned[i] != tokenId && collection.getApproved(owned[i]) == CONDUIT) revert TransferDenied();
        }
    }

    function _acceptOrder(IOrderStatus.Components calldata order) internal pure virtual returns (bool) {
        return order.orderType == 2 && order.zone == ZONE;
    }

    function _fullyFilled() private view returns (bool) {
        (, bool cancelled, uint256 filled, uint256 size) = seaport.getOrderStatus(orderHash);
        return !cancelled && size != 0 && filled == size;
    }
}
