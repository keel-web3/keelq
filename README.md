# KeelQ

KeelQ adds post-quantum authorization to supported NFT actions and Base vault swaps. This repository contains the Chromium extension and Solidity reference contracts. See the [hosted pilot](https://q.onkeel.io), [extension documentation](https://q.onkeel.io/extension), and [integration notes](docs/integration.md).

## Build the Chromium extension

Use Node.js 24 or later and run the following from the repository root.

```sh
cd kerf-marketplace
npm ci
KEELQ_ORIGIN=https://q.onkeel.io \
KEELQ_EXTENSION_OUT="$PWD/dist/chrome" \
KEELQ_ERC20_FACTORY=0xCf0C4f94930eb20D62C847D435525d71356C4A75 \
KEELQ_UNIFIED_VAULT_FACTORY=0x69E2a52cF29365270ba34eC51b938Bd768A9602e \
KEELQ_NATIVE_SWAP_FACTORY=0xdD33A9E149FD096032531A41F6cFc4622ce7b3cb \
node build-extension.mjs
```

In Chromium, open `chrome://extensions`, enable Developer mode, and load `dist/chrome` as an unpacked extension. The hosted pilot accepts approved extension IDs. An unpacked build from a different path can have a different ID. This source publication is separate from Chrome Web Store distribution.

The extension prepares and checks calls through the configured HTTPS service. Quantum signing happens on your device. Your wallet confirms and broadcasts the transaction.

## Build the contracts

```sh
cd contracts
npm ci
npm run check
```

This source tree includes deployed pilot contracts and in-progress variants. The compile check uses pinned dependencies. Explorer verification for an existing address requires its original compiler input and constructor arguments. The [deployment index](docs/deployments.json) lists public addresses and recorded runtime hashes.
