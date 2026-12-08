// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Verifier, Registry, Market} from "./Custody.sol";
import {MarketplaceCustody} from "./MarketplaceCustody.sol";

interface ISlhDsaVerifier {
    function verifyPure(bytes calldata key, bytes calldata context, bytes calldata message, bytes calldata signature)
        external view returns (bool);
}

contract HashVaultVerifier is Verifier {
    ISlhDsaVerifier public immutable slh;

    constructor(ISlhDsaVerifier verifier_) {
        require(address(verifier_).code.length != 0);
        slh = verifier_;
    }

    function verify(address key, bytes calldata digest, bytes calldata proof) external view returns (bool) {
        if (key.code.length != 33 || digest.length != 32 || proof.length != 7856) return false;
        bytes memory publicKey = new bytes(32);
        assembly ("memory-safe") {
            extcodecopy(key, add(publicKey, 0x20), 1, 32)
        }
        try slh.verifyPure(publicKey, "", digest, proof) returns (bool matched) {
            return matched;
        } catch {
            return false;
        }
    }
}

contract HashVaultPublicKey {
    constructor(bytes memory publicKey) {
        require(publicKey.length == 32);
        assembly ("memory-safe") {
            let start := add(publicKey, 0x1f)
            mstore8(start, 0)
            return(start, 33)
        }
    }
}

contract HashBrowserMarketplaceVault is MarketplaceCustody {
    address public immutable creator;

    constructor(Verifier verifier_, Registry registry_, Market market_, bytes memory publicKey)
        MarketplaceCustody(verifier_, registry_, market_, address(new HashVaultPublicKey(publicKey)))
    {
        creator = msg.sender;
    }

    function _signatureLength() internal pure override returns (uint256) {
        return 7856;
    }
}
