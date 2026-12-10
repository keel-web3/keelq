// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Custody, Verifier, Registry, Market, NFT, Components, Item, Payment} from "./Custody.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

interface CollectionApproval {
    function setApprovalForAll(address operator, bool approved) external;
    function getApproved(uint256 id) external view returns (address);
}

interface MarketCancellation {
    function cancel(Components[] calldata orders) external returns (bool);
}

contract MarketplaceCustody is Custody {
    address public constant SIGNED_ZONE = 0x000056F7000000EcE9003ca63978907a00FFD100;
    address public constant CONDUIT = 0x1E0049783F008A0085193E00003D00cd54003c71;
    bytes32 public constant CONDUIT_KEY = 0x0000007b02230091a7ed01230072f7006a004d60a8d4e71d599b8104250f0000;
    bytes4 private constant VALID = 0x1626ba7e;
    bytes4 private constant INVALID = 0xffffffff;
    bytes32 private constant LOGIN = keccak256("VaultLogin(bytes32 messageHash,uint64 expires)");

    struct Listing {
        bytes32 proofHash;
        uint256 endTime;
        address collection;
        uint256 tokenId;
        bytes32 orderHash;
        uint256 counter;
    }
    mapping(bytes32 => Listing) public marketplaceListings;
    mapping(address => mapping(uint256 => bytes32)) public tokenListingDigest;
    event MarketplaceOrderCounterAdvanced(address indexed collection, uint256 indexed tokenId);
    event MarketplaceListingAuthorized(bytes32 indexed orderHash, address indexed collection, uint256 indexed tokenId);
    event MarketplaceListingCancelled(bytes32 indexed orderHash);

    // Use grants are assertions for opt-in apps, never ERC-721 approvals.
    struct NFTUseGrant {
        uint64 expires;
        uint64 tokenEpoch;
        uint64 collectionEpoch;
    }
    mapping(bytes32 => NFTUseGrant) private nftUses;
    mapping(address => mapping(uint256 => uint64)) private tokenUseEpoch;
    mapping(address => uint64) private collectionUseEpoch;
    mapping(address => mapping(address => bool)) private collectionOperators;
    mapping(address => uint256) private collectionOperatorCount;
    event NFTUseChanged(address indexed collection, uint256 indexed tokenId, address indexed delegate,
        address app, bytes32 right, uint64 expires);

    function nftUseDigest(address collection, uint256 tokenId, address delegate, address app, bytes32 right,
        uint64 expires, uint256 deadline) external view returns (bytes32)
    {
        return actionDigest(_nftUseAction(collection, tokenId, delegate, app, right, expires), nonce, deadline);
    }

    /// A zero app permits any opt-in app to recognize the named use. A zero expiry revokes exactly this grant.
    function setNFTUse(address collection, uint256 tokenId, address delegate, address app, bytes32 right,
        uint64 expires, uint256 deadline, bytes calldata proof) external guarded
    {
        if (delegate == address(0) || right == bytes32(0) ||
            (expires != 0 && (expires <= block.timestamp || !_isShareable(collection, tokenId)))) revert Invalid();
        bytes32 id = keccak256(abi.encode(collection, tokenId, delegate, app, right));
        _authorize(_nftUseAction(collection, tokenId, delegate, app, right, expires), deadline, proof);
        if (expires == 0) delete nftUses[id];
        else nftUses[id] = NFTUseGrant(expires, tokenUseEpoch[collection][tokenId], collectionUseEpoch[collection]);
        emit NFTUseChanged(collection, tokenId, delegate, app, right, expires);
    }

    /// The app must independently authenticate the delegate. This does not authorize a vault call or signature.
    function hasNFTUse(address collection, uint256 tokenId, address delegate, address app, bytes32 right)
        external view returns (bool)
    {
        if (!_isShareable(collection, tokenId)) return false;
        return _hasGrant(collection, tokenId, delegate, app, right) ||
            (app != address(0) && _hasGrant(collection, tokenId, delegate, address(0), right));
    }

    function _hasGrant(address collection, uint256 tokenId, address delegate, address app, bytes32 right)
        private view returns (bool)
    {
        NFTUseGrant memory grant = nftUses[keccak256(abi.encode(collection, tokenId, delegate, app, right))];
        return grant.expires != 0 && grant.expires > block.timestamp &&
            grant.tokenEpoch == tokenUseEpoch[collection][tokenId] &&
            grant.collectionEpoch == collectionUseEpoch[collection];
    }

    function _isShareable(address collection, uint256 tokenId) private view returns (bool) {
        if (collectionOperatorCount[collection] != 0) return false;
        try NFT(collection).ownerOf(tokenId) returns (address owner) {
            if (owner != address(this)) return false;
        } catch { return false; }
        try CollectionApproval(collection).getApproved(tokenId) returns (address operator) {
            return operator == address(0);
        } catch { return false; }
    }

    function _nftUseAction(address collection, uint256 tokenId, address delegate, address app, bytes32 right, uint64 expires)
        private pure returns (bytes32)
    {
        return keccak256(abi.encode("setNFTUse", collection, tokenId, delegate, app, right, expires));
    }

    function _beforeCustodyApproval(address collection, uint256 tokenId) internal override {
        ++tokenUseEpoch[collection][tokenId];
    }

    constructor(Verifier v, Registry registry_, Market m, address key) Custody(v, registry_, m, key) {}

    function loginDigest(bytes32 messageHash, uint64 expires) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(LOGIN, messageHash, expires)));
    }

    function marketplaceApproval(address collection, address operator, uint256 tokenId, bool collectionWide,
        bool approved, uint256 deadline, bytes calldata proof) external guarded
    {
        if (collection.code.length == 0 || operator == address(0) || (collectionWide && tokenId != 0)) revert Invalid();
        _authorize(keccak256(abi.encode("marketplaceApproval", collection, operator, tokenId, collectionWide, approved)),
            deadline, proof);
        if (collectionWide) {
            if (collectionOperators[collection][operator] != approved) {
                collectionOperators[collection][operator] = approved;
                if (approved) {
                    ++collectionOperatorCount[collection];
                    ++collectionUseEpoch[collection];
                } else --collectionOperatorCount[collection];
            }
            CollectionApproval(collection).setApprovalForAll(operator, approved);
        }
        else {
            _beforeCustodyExit(collection, tokenId);
            NFT(collection).approve(approved ? operator : address(0), tokenId);
        }
    }

    function sealMarketplaceOrder(Components calldata order, uint256 deadline, bytes calldata proof) external guarded {
        if (
            order.offerer != address(this) || order.offer.length != 1 || order.consideration.length == 0 ||
            order.consideration[0].recipient != address(this) || order.counter != market.getCounter(address(this)) ||
            order.endTime <= block.timestamp || order.endTime <= order.startTime ||
            (order.conduitKey != CONDUIT_KEY && order.conduitKey != bytes32(0)) ||
            !((order.orderType == 2 && order.zone == SIGNED_ZONE) ||
              (order.orderType == 0 && order.zone == address(0)))
        ) revert Invalid();
        Item calldata item = order.offer[0];
        if (item.itemType != 2 || item.startAmount != 1 || item.endAmount != 1 || NFT(item.token).ownerOf(item.id) != address(this))
            revert Invalid();
        for (uint256 i; i < order.consideration.length; ++i) {
            Payment calldata payout = order.consideration[i];
            if (payout.itemType != 0 || payout.token != address(0) || payout.id != 0 ||
                payout.startAmount == 0 || payout.startAmount != payout.endAmount || payout.recipient == address(0))
                revert Invalid();
        }
        bytes32 hash = market.getOrderHash(order);
        (, bytes32 separator,) = market.information();
        bytes32 digest = keccak256(abi.encodePacked(hex"1901", separator, hash));
        bytes32 previous = tokenListingDigest[item.token][item.id];
        if (previous != bytes32(0) && previous != digest) {
            Listing memory pending = marketplaceListings[previous];
            if (pending.endTime >= block.timestamp && pending.counter == order.counter) {
                (, bool cancelled, uint256 filled,) = market.getOrderStatus(pending.orderHash);
                if (!cancelled && filled == 0) revert Invalid();
            }
        }
        _authorize(keccak256(abi.encode("sealMarketplaceOrder", hash)), deadline, proof);
        delete marketplaceListings[previous];
        tokenListingDigest[item.token][item.id] = digest;
        marketplaceListings[digest] = Listing(keccak256(proof), order.endTime, item.token, item.id, hash, order.counter);
        _beforeCustodyApproval(item.token, item.id);
        NFT(item.token).approve(order.conduitKey == CONDUIT_KEY ? CONDUIT : address(market), item.id);
        emit MarketplaceListingAuthorized(hash, item.token, item.id);
    }

    function cancelMarketplaceOrder(Components calldata order, uint256 deadline, bytes calldata proof) external guarded {
        if (order.offerer != address(this) || order.offer.length != 1) revert Invalid();
        bytes32 hash = market.getOrderHash(order);
        _authorize(keccak256(abi.encode("cancelMarketplaceOrder", hash)), deadline, proof);
        (, bytes32 separator,) = market.information();
        bytes32 digest = keccak256(abi.encodePacked(hex"1901", separator, hash));
        Item calldata item = order.offer[0];
        if (tokenListingDigest[item.token][item.id] == digest) delete tokenListingDigest[item.token][item.id];
        delete marketplaceListings[digest];
        Components[] memory orders = new Components[](1);
        orders[0] = order;
        if (!MarketCancellation(address(market)).cancel(orders)) revert Invalid();
        emit MarketplaceListingCancelled(hash);
    }

    function _beforeCustodyExit(address collection, uint256 tokenId) internal override {
        _beforeCustodyApproval(collection, tokenId);
        bytes32 digest = tokenListingDigest[collection][tokenId];
        if (digest == bytes32(0)) return;
        Listing memory listing = marketplaceListings[digest];
        delete tokenListingDigest[collection][tokenId];
        delete marketplaceListings[digest];
        // Only a live cached validation can survive removal of the signature.
        (bool validated, bool cancelled, uint256 filled,) = market.getOrderStatus(listing.orderHash);
        if (validated && !cancelled && filled == 0 && listing.counter == market.getCounter(address(this))) {
            market.incrementCounter();
            emit MarketplaceOrderCounterAdvanced(collection, tokenId);
        }
    }

    function isValidSignature(bytes32 digest, bytes calldata signature) public view override returns (bytes4) {
        uint256 proofLength = _signatureLength();
        if (signature.length == proofLength) {
            Listing memory listing = marketplaceListings[digest];
            if (listing.endTime >= block.timestamp && listing.proofHash == keccak256(signature) &&
                tokenListingDigest[listing.collection][listing.tokenId] == digest &&
                listing.counter == market.getCounter(address(this))) {
                try NFT(listing.collection).ownerOf(listing.tokenId) returns (address owner) {
                    if (owner == address(this)) return VALID;
                } catch {}
            }
            return super.isValidSignature(digest, signature);
        }

        // Include the original EIP-191 message so a login cannot validate a Seaport EIP-712 digest.
        if (signature.length < 12 + proofLength || signature[0] != 0x01) return INVALID;
        uint64 expires = uint64(bytes8(signature[1:9]));
        uint256 messageLength = uint16(bytes2(signature[9:11]));
        if (messageLength == 0 || messageLength > 1024 || signature.length != 11 + proofLength + messageLength ||
            block.timestamp > expires || MessageHashUtils.toEthSignedMessageHash(signature[11:11 + messageLength]) != digest)
            return INVALID;
        bytes calldata proof = signature[11 + messageLength:];
        return verifier.verify(keyBlob, abi.encodePacked(loginDigest(digest, expires)), proof) ? VALID : INVALID;
    }
}
