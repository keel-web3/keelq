// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {MarketplaceCustody} from "../extension-pilot/MarketplaceCustody.sol";
import {Verifier, Market, Registry} from "../extension-pilot/Custody.sol";

contract TestNFT is ERC721 {
    constructor() ERC721("Test Art", "ART") {}
    function mint(address to, uint256 id) external { _mint(to, id); }
}

// Test double binds the proof to its digest. Production still uses the existing PQ verifier.
contract TestVerifier is Verifier {
    function verify(address, bytes calldata digest, bytes calldata proof) external pure returns (bool) {
        return proof.length == 2420 && bytes32(proof[:32]) == bytes32(digest);
    }
}

contract UseDelegate {
    function transfer(TestNFT nft, address vault, uint256 id) external {
        nft.transferFrom(vault, address(this), id);
    }
}

contract NFTUseTest {
    MarketplaceCustody private immutable vault;
    TestNFT private immutable nft;
    UseDelegate private immutable friend;
    bytes32 private constant RIGHT = keccak256("keelq.use.access");
    address private constant APP = address(0xabc);
    uint256 private constant TOKEN = 4;
    uint256 private constant DEADLINE = type(uint256).max;

    constructor() {
        vault = new MarketplaceCustody(new TestVerifier(), Registry(address(0)), Market(address(0)), address(0));
        nft = new TestNFT();
        friend = new UseDelegate();
        nft.mint(address(vault), TOKEN);
    }

    function _proof(bytes32 digest) private pure returns (bytes memory) {
        return abi.encodePacked(digest, new bytes(2388));
    }

    function _set(address app, uint64 expiry) private {
        bytes memory proof = _proof(vault.nftUseDigest(address(nft), TOKEN, address(friend), app, RIGHT, expiry, DEADLINE));
        vault.setNFTUse(address(nft), TOKEN, address(friend), app, RIGHT, expiry, DEADLINE, proof);
    }

    function _has(address app, bytes32 right) private view returns (bool) {
        return vault.hasNFTUse(address(nft), TOKEN, address(friend), app, right);
    }

    function _approve(bool wide, bool approved) private {
        uint256 id = wide ? 0 : TOKEN;
        bytes memory proof = _proof(vault.actionDigest(keccak256(
            abi.encode("marketplaceApproval", address(nft), address(friend), id, wide, approved)
        ), vault.nonce(), DEADLINE));
        vault.marketplaceApproval(address(nft), address(friend), id, wide, approved, DEADLINE, proof);
    }

    function testUseOnlyAndRevoke() external {
        _set(APP, uint64(block.timestamp + 10));
        require(_has(APP, RIGHT) && !_has(address(0xdef), RIGHT) && !_has(APP, keccak256("other")));
        require(!vault.hasNFTUse(address(nft), TOKEN, address(this), APP, RIGHT));
        require(nft.ownerOf(TOKEN) == address(vault) && nft.getApproved(TOKEN) == address(0));
        try friend.transfer(nft, address(vault), TOKEN) { revert("delegate transferred NFT"); } catch {}
        _set(APP, 0);
        require(!_has(APP, RIGHT));
    }

    function testProofCannotBeChangedOrReused() external {
        uint64 expiry = uint64(block.timestamp + 10);
        bytes memory proof = _proof(vault.nftUseDigest(address(nft), TOKEN, address(friend), APP, RIGHT, expiry, DEADLINE));
        try vault.setNFTUse(address(nft), TOKEN, address(friend), address(0xdef), RIGHT, expiry, DEADLINE, proof) {
            revert("tampered scope accepted");
        } catch {}
        vault.setNFTUse(address(nft), TOKEN, address(friend), APP, RIGHT, expiry, DEADLINE, proof);
        try vault.setNFTUse(address(nft), TOKEN, address(friend), APP, RIGHT, expiry, DEADLINE, proof) {
            revert("replayed grant accepted");
        } catch {}
    }

    function testApprovedCollectionInvalidatesOldShares() external {
        _set(address(0), uint64(block.timestamp + 10));
        require(_has(APP, RIGHT));
        _approve(true, true);
        require(!_has(APP, RIGHT));
        _approve(true, false);
        require(!_has(APP, RIGHT));
        _set(APP, uint64(block.timestamp + 10));
        require(_has(APP, RIGHT));
    }

    function testExitAndReturnDoesNotRestoreShare() external {
        _set(APP, uint64(block.timestamp + 10));
        bytes32 release = vault.RELEASE();
        bytes memory proof = _proof(vault.actionDigest(keccak256(
            abi.encode("move", address(nft), TOKEN, address(this), release)
        ), vault.nonce(), DEADLINE));
        vault.move(address(nft), TOKEN, address(this), release, DEADLINE, proof);
        require(!_has(APP, RIGHT));
        nft.transferFrom(address(this), address(vault), TOKEN);
        require(!_has(APP, RIGHT));
    }

    function testApprovedTokenCannotBeSharedAndDoesNotRestoreOldGrant() external {
        _set(APP, uint64(block.timestamp + 10));
        _approve(false, true);
        require(!_has(APP, RIGHT));
        uint64 expiry = uint64(block.timestamp + 10);
        bytes memory proof = _proof(vault.nftUseDigest(address(nft), TOKEN, address(friend), APP, RIGHT, expiry, DEADLINE));
        try vault.setNFTUse(address(nft), TOKEN, address(friend), APP, RIGHT, expiry, DEADLINE, proof) {
            revert("shared token with an active approval");
        } catch {}
        _approve(false, false);
        require(!_has(APP, RIGHT));
    }

    function grantForExpiryTest() external { _set(APP, uint64(block.timestamp + 10)); }
    function assertGrantLive() external view { require(_has(APP, RIGHT)); }
    function assertGrantExpired() external view { require(!_has(APP, RIGHT)); }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }
}
