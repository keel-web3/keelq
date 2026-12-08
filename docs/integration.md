# KeelQ integration profile

This draft describes the KeelQ Base mainnet pilot (chain ID 8453). ERC-721 Quantum (ERC-721Q) is the name used for compatible KeelQ collections. The deployed ABI and current contract state determine each integration’s capabilities.

## Wallets and sites

1. Discover injected providers with [EIP-6963](https://eips.ethereum.org/EIPS/eip-6963). Bind approval to the selected account and chain, and check both again at submission.
2. Resolve the asset type, deployed contract, and registered quantum key. The unified factory exposes `predictVault(owner)` for deterministic custody. Receiving can precede deployment. Verify the vault’s runtime and owner before requesting authorization.
3. Read the appropriate digest from the deployed contract. Review the exact terms and produce the proof locally. Keep quantum seeds, recovery secrets, and passkey PRF output on the device.
4. Simulate the exact proof-bearing call from the expected account. Submit it through the selected wallet, then verify the destination, receipt status, and expected effect.

## Contract entry points

| Path | Reference | Integration surface |
| --- | --- | --- |
| Wallet-held ERC-721Q | ERC721QStrict | `approvalDigest`, `grantOperator`, `marketplaceDigest`, and `sealMarketplaceOrder`. Read the active collection policy. |
| Wallet-held ERC-721C | Collection transfer validator | Eligibility depends on the collection’s active validator and transfer hook. Preserve its royalty and operator constraints. |
| Vault custody | UnifiedVaultFactory, MarketplaceCustody | `predictVault`, `actionDigest`, and `sealMarketplaceOrder`. Verify contract signatures with [ERC-1271](https://eips.ethereum.org/EIPS/eip-1271). |
| Vault swaps | NativeVaultSwap | `swapDigest` binds trade terms and quote. A separate funding proof authorizes the vault debit. Settlement sends output back to the vault. |
| Wallet-held ERC-20Q | ERC20Q | Check the deployed token’s proof-bearing authorization and transfer methods before enabling the flow. |

TokenGators was the Base ERC-721C test collection. Its deployed validator is listed in the [Base deployment manifest](deployments.json) under its original Solidity name for source verification. Check the hook and policy of each additional ERC-721C collection before enabling it.

## Marketplace settlement

Use the marketplace’s [EIP-712](https://eips.ethereum.org/EIPS/eip-712) order workflow. In the tested Base Seaport path, the seller seals the exact order before publication. Check the offer, consideration recipients and amounts, conduit, counter, and validity window. Verify ownership, current approvals, seal, and cancellation state before checkout. Buyers use the normal checkout. Vault offers require ERC-1271 support. Independently validate settlement for every new venue.

## Integration tests

Test valid operations, wrong account or chain, altered amounts or recipients, expiry, replay, revocation, cancellation, insufficient balance, and wallet rejection. Verify the mined transfer, royalty or token output, and transaction status. Keep signing disabled for unfamiliar contracts, unsupported routes, and ambiguous providers.
