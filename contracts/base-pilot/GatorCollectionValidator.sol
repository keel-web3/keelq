// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IOrderStatus, IQuantumGateVerifier} from "./SignedZoneQuantumGate.sol";
import {IGatorApprovals} from "./OrderStatusQuantumGate.sol";
import {ILimitBreakPolicy} from "./GatorWalletSaleGate.sol";

interface IGatorKeyFactory {
    function protectedAccount(address account) external view returns (bool);
}

interface IGatorKeySource {
    function keyBlob() external view returns (address);
}

/// @notice Collection-wide wallet-held TokenGators settlement. The legacy hook
/// omits token ID, so each holder can have only one conduit-approved token and
/// one current seal. Custody uses the independently verified legacy router.
contract GatorCollectionValidator {
    address public constant ZONE = 0x000056F7000000EcE9003ca63978907a00FFD100;
    address public constant CONDUIT = 0x1E0049783F008A0085193E00003D00cd54003c71;
    bytes32 public constant CONDUIT_KEY = 0x0000007b02230091a7ed01230072f7006a004d60a8d4e71d599b8104250f0000;
    uint256 public constant MAX_SELLER_HOLDINGS = 128;

    IGatorApprovals public immutable collection;
    IOrderStatus public immutable seaport;
    IQuantumGateVerifier public immutable verifier;
    IGatorKeyFactory public immutable keyFactory;
    ILimitBreakPolicy public immutable originalValidator;
    address public immutable router;
    uint120 public immutable policyList;

    struct Seal {
        address seller;
        uint64 endTime;
        bytes32 hash;
        uint256 counter;
    }

    mapping(address => address) public keyOf;
    mapping(address => uint256) public nonce;
    mapping(address => uint256) private _sellerToken;
    mapping(uint256 => Seal) public seals;
    error TransferDenied();
    event WalletActivated(address indexed seller, address indexed key);
    event OrderSealed(address indexed seller, uint256 indexed tokenId, bytes32 indexed hash);
    event SealRetired(address indexed seller, uint256 indexed tokenId, bytes32 indexed hash);

    constructor(
        IGatorApprovals nft, IOrderStatus market, IQuantumGateVerifier checker, IGatorKeyFactory factory,
        ILimitBreakPolicy original, address custodyRouter, uint120 list
    ) {
        collection = nft;
        seaport = market;
        verifier = checker;
        keyFactory = factory;
        originalValidator = original;
        router = custodyRouter;
        policyList = list;
        if (address(nft).code.length == 0 || address(market).code.length == 0 ||
            address(checker).code.length == 0 || address(factory).code.length == 0 ||
            custodyRouter.code.length == 0 || !_routerAllowed()) revert TransferDenied();
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x00000000 || interfaceId == 0x01ffc9a7;
    }

    function activationDigest(address seller, address source) public view returns (bytes32) {
        return keccak256(abi.encode("TokenGators quantum key", block.chainid, address(this), seller, source));
    }

    function activate(address source, bytes calldata proof) external {
        if (keyOf[msg.sender] != address(0) || !keyFactory.protectedAccount(source)) revert TransferDenied();
        address blob = IGatorKeySource(source).keyBlob();
        _verify(blob, activationDigest(msg.sender, source), proof);
        keyOf[msg.sender] = blob;
        emit WalletActivated(msg.sender, blob);
    }

    function digest(address seller, uint256 tokenId, bytes32 hash) public view returns (bytes32) {
        return keccak256(abi.encode("TokenGators quantum listing", block.chainid, address(this),
            address(collection), seller, tokenId, hash, nonce[seller]));
    }

    function sealOrder(IOrderStatus.Components calldata order, bytes calldata proof) external {
        address seller = msg.sender;
        bool supported = (order.orderType == 0 && order.zone == address(0)) ||
            (order.orderType == 2 && order.zone == ZONE);
        if (!supported || order.offerer != seller || order.conduitKey != CONDUIT_KEY ||
            order.counter != seaport.getCounter(seller) || order.endTime <= block.timestamp ||
            order.endTime > type(uint64).max || order.startTime >= order.endTime || order.offer.length != 1 ||
            order.consideration.length < 2 || order.consideration.length > 8) revert TransferDenied();
        IOrderStatus.Item calldata item = order.offer[0];
        uint256 tokenId = item.identifierOrCriteria;
        if (item.itemType != 2 || item.token != address(collection) || item.startAmount != 1 ||
            item.endAmount != 1 || collection.ownerOf(tokenId) != seller) revert TransferDenied();
        _requireSoleApproval(seller, tokenId);
        _requireRoyalty(order, tokenId);
        bytes32 hash = seaport.getOrderHash(order);
        (, bool cancelled, uint256 filled,) = seaport.getOrderStatus(hash);
        if (cancelled || filled != 0) revert TransferDenied();
        _verify(keyOf[seller], digest(seller, tokenId, hash), proof);
        ++nonce[seller];
        uint256 previous = _sellerToken[seller];
        if (previous != tokenId && seals[previous].seller == seller) delete seals[previous];
        _sellerToken[seller] = tokenId;
        seals[tokenId] = Seal(seller, uint64(order.endTime), hash, order.counter);
        emit OrderSealed(seller, tokenId, hash);
    }

    /// @notice Anyone can retire a seal after the holder has disposed of the
    /// token. An owned live order requires normal marketplace cancellation.
    function retire(uint256 tokenId) external {
        Seal memory seal = seals[tokenId];
        if (seal.seller == address(0) || _owns(tokenId, seal.seller)) revert TransferDenied();
        delete seals[tokenId];
        emit SealRetired(seal.seller, tokenId, seal.hash);
    }

    function applyCollectionTransferPolicy(address operator, address from, address to) external view {
        if (msg.sender != address(collection) || !_routerAllowed() || from == to) revert TransferDenied();
        if (operator == router) {
            // The old router cannot report the incoming token ID. Require stale
            // receiver seals to be retired before custody can return an NFT.
            uint256 previousToken = _sellerToken[to];
            if (seals[previousToken].seller == to && !_owns(previousToken, to)) revert TransferDenied();
            return;
        }
        if (operator != CONDUIT) revert TransferDenied();
        uint256 tokenId = _sellerToken[from];
        Seal memory seal = seals[tokenId];
        if (seal.seller != from || seal.endTime < block.timestamp ||
            seaport.getCounter(from) != seal.counter || !_owns(tokenId, from)) revert TransferDenied();
        _requireSoleApproval(from, tokenId);
        (, bool cancelled, uint256 filled, uint256 size) = seaport.getOrderStatus(seal.hash);
        if (cancelled || size == 0 || filled != size) revert TransferDenied();
        // The new seller's seal for this exact token overwrites any previous
        // owner's record before Seaport can return the token to that owner.
    }

    function _verify(address key, bytes32 message, bytes calldata proof) private view {
        if (key.code.length == 0 || proof.length != 2420 ||
            !verifier.verify(key, abi.encodePacked(message), proof)) revert TransferDenied();
    }

    function _owns(uint256 tokenId, address holder) private view returns (bool) {
        try collection.ownerOf(tokenId) returns (address actual) { return actual == holder; }
        catch { return false; }
    }

    function _requireSoleApproval(address seller, uint256 tokenId) private view {
        if (collection.balanceOf(seller) > MAX_SELLER_HOLDINGS ||
            collection.getApproved(tokenId) != CONDUIT ||
            collection.isApprovedForAll(seller, CONDUIT)) revert TransferDenied();
        uint256[] memory owned = collection.tokensOfOwner(seller);
        for (uint256 i; i < owned.length; ++i) {
            if (owned[i] != tokenId && collection.getApproved(owned[i]) == CONDUIT) revert TransferDenied();
        }
    }

    function _requireRoyalty(IOrderStatus.Components calldata order, uint256 tokenId) private view {
        uint256 price;
        uint256 proceeds;
        for (uint256 i; i < order.consideration.length; ++i) {
            IOrderStatus.Payment calldata p = order.consideration[i];
            if (p.itemType != 0 || p.token != address(0) || p.identifierOrCriteria != 0 ||
                p.startAmount == 0 || p.startAmount != p.endAmount || p.recipient == address(0)) revert TransferDenied();
            if (p.recipient == order.offerer) proceeds += p.startAmount;
            price += p.startAmount;
        }
        (address receiver, uint256 due) = collection.royaltyInfo(tokenId, price);
        uint256 paid;
        for (uint256 i; i < order.consideration.length; ++i) {
            if (order.consideration[i].recipient == receiver) paid += order.consideration[i].startAmount;
        }
        if (proceeds == 0 || receiver == order.offerer || due == 0 || paid != due) revert TransferDenied();
    }

    function _routerAllowed() private view returns (bool) {
        (bool disabled, bool wildcard, uint8 level, uint120 list, bool freezing, uint16 tokenType) =
            originalValidator.getCollectionSecurityPolicy(address(collection));
        return !disabled && wildcard && level == 4 && list == policyList && !freezing && tokenType == 0
            && originalValidator.isAccountWhitelistedByCollection(address(collection), router);
    }
}
