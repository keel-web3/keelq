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

## Revocable NFT use permissions (new vault builds)

A friend, your everyday wallet, or an app can receive recognition for one ERC-721 and one named right, such as access to a display or a token-gated experience. Use the delegate's wallet address and, for app-specific sharing, the application's agreed address. A zero app scope is intentionally public to all participating apps; apps checking a specific scope also recognize a matching public grant. Revoking an app-scoped grant alone does not cancel a separate public grant.

- Read `nftUseDigest` and sign it locally with the vault's existing quantum key. Submit `setNFTUse` with those exact terms and the proof. Expiration and signing deadline are Unix seconds. Set expiration to zero to revoke the exact scope. Choose explicit nonzero right identifiers agreed with the app; the contract does not interpret these labels. Permissions are public on-chain, not private invitations.
- Apps authenticate the delegate wallet themselves, verify the vault implementation and collection they trust, and check `hasNFTUse` for the actual action. Recheck for subsequent use instead of caching indefinitely. App support is opt-in. Apps that only check `ownerOf` or another delegation registry do not recognize these permissions automatically.
- Shares call no app code, confer no transfer or listing authority, and never set an ERC-721 approval. A transfer or token approval invalidates that token's grants. A collection-wide operator approval invalidates the collection's grants, and sharing is unavailable while any collection-wide approval remains active. Returning an NFT to the vault does not restore old grants. These are use permissions for standard ERC-721s, not a guarantee about a collection's external administrator powers or what an app rewards.
- The existing Base deployments are immutable and do not have these methods. This is a source-level capability of the separate `NFTSharingVault` variant. It is not an upgrade to the unified swap vault; verify and enroll any new custody destination before moving an asset. It adds no recovery operator, timelock, or change to the existing quantum transaction policy.

See `kerf-marketplace/src/nft-use.ts` for preparation and read helpers. Run `npm --prefix contracts test` with Foundry's `anvil` on PATH for the local custody tests.
