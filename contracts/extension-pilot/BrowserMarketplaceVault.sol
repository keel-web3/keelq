// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Verifier, Registry, Market} from "./Custody.sol";
import {MarketplaceCustody} from "./MarketplaceCustody.sol";

contract VaultPublicKey {
    constructor(bytes memory expandedKey) {
        require(expandedKey.length == 20545);
        assembly ("memory-safe") {
            return(add(expandedKey, 0x20), mload(expandedKey))
        }
    }
}

contract BrowserMarketplaceVault is MarketplaceCustody {
    // Discovery associates the vault with its creator. This address has no spending authority.
    address public immutable creator;

    constructor(Verifier verifier_, Registry registry_, Market market_, bytes memory expandedKey)
        MarketplaceCustody(verifier_, registry_, market_, address(new VaultPublicKey(expandedKey)))
    {
        creator = msg.sender;
    }
}
