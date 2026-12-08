// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC721QStrict, IQuantumKeyRegistry, IQuantumSeaport, IQuantumVerifier} from "./ERC721QStrict.sol";
import {HashVaultPublicKey, HashVaultVerifier} from "../extension-pilot/HashBrowserMarketplaceVault.sol";

contract StrictHashKeySource {
    address public immutable keyBlob;

    constructor(address blob) {
        keyBlob = blob;
    }
}

contract StrictHashKeyRegistry is IQuantumKeyRegistry {
    IQuantumVerifier public immutable verifier;
    mapping(address source => bool) public protectedAccount;
    mapping(address owner => address source) public sourceOf;

    error InvalidEnrollment();
    event Registered(address indexed owner, address indexed source, address indexed keyBlob);

    constructor(HashVaultVerifier verifier_) {
        if (address(verifier_).code.length == 0) revert InvalidEnrollment();
        verifier = IQuantumVerifier(address(verifier_));
    }

    function enrollmentDigest(address owner, bytes32 publicKey) public view returns (bytes32) {
        return keccak256(abi.encode("KeelQ strict SLH-DSA enrollment v1", block.chainid, address(this), owner, publicKey));
    }

    function register(bytes32 publicKey, bytes calldata proof) external returns (address source) {
        if (sourceOf[msg.sender] != address(0) || proof.length != 7856) revert InvalidEnrollment();
        address keyBlob = address(new HashVaultPublicKey(abi.encodePacked(publicKey)));
        if (!verifier.verify(keyBlob, abi.encodePacked(enrollmentDigest(msg.sender, publicKey)), proof)) {
            revert InvalidEnrollment();
        }
        source = address(new StrictHashKeySource(keyBlob));
        sourceOf[msg.sender] = source;
        protectedAccount[source] = true;
        emit Registered(msg.sender, source, keyBlob);
    }
}

contract ERC721QStrictHash is ERC721QStrict {
    constructor(
        string memory name_, string memory symbol_, StrictHashKeyRegistry registry, address admin_,
        IQuantumSeaport market, address conduit_, bytes32 conduitKey_, address zone_
    ) ERC721QStrict(name_, symbol_, registry, admin_, registry.sourceOf(admin_), market, conduit_, conduitKey_, zone_) {}

    function _proofLength() internal pure override returns (uint256) {
        return 7856;
    }
}
