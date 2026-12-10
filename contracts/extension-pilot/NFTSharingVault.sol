// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {MarketplaceCustody} from "./MarketplaceCustody.sol";
import {Verifier, Registry, Market, NFT} from "./Custody.sol";

interface SharingNFTApproval {
    function getApproved(uint256 id) external view returns (address);
}

/// Separate ERC-721 custody variant; does not enlarge the unified swap vault.
contract NFTSharingVault is MarketplaceCustody {
    uint256 private immutable proofLength;

    constructor(Verifier v, Registry r, Market m, address keyBlob_, bool hashBased)
        MarketplaceCustody(v, r, m, keyBlob_)
    {
        proofLength = hashBased ? 7856 : 2420;
    }

    function _signatureLength() internal view override returns (uint256) {
        return proofLength;
    }

    function _beforeCollectionApproval(address collection, address operator, bool approved) internal override {
        if (collectionOperators[collection][operator] == approved) return;
        collectionOperators[collection][operator] = approved;
        if (approved) {
            ++collectionOperatorCount[collection];
            ++collectionUseEpoch[collection];
        } else --collectionOperatorCount[collection];
    }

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
        try SharingNFTApproval(collection).getApproved(tokenId) returns (address operator) {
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
}
