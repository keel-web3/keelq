// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface ITokenGators {
    function getApproved(uint256 tokenId) external view returns (address);
    function safeTransferFrom(address from, address to, uint256 tokenId) external;
}

interface IKeelQVaultCreator {
    function creator() external view returns (address);
}

contract TokenGatorsVaultRouter {
    ITokenGators public immutable collection;
    address public immutable registrar;
    mapping(address vault => address creator) public vaultCreator;

    error Unauthorized();
    error InvalidVault();
    error MissingTokenApproval();
    event VaultRegistered(address indexed vault, address indexed creator);

    constructor(ITokenGators collection_) {
        if (address(collection_).code.length == 0) revert InvalidVault();
        collection = collection_;
        registrar = msg.sender;
    }

    function registerVault(address vault, address creator) external {
        if (msg.sender != registrar) revert Unauthorized();
        if (vault.code.length == 0 || creator == address(0) || vaultCreator[vault] != address(0) ||
            IKeelQVaultCreator(vault).creator() != creator) revert InvalidVault();
        vaultCreator[vault] = creator;
        emit VaultRegistered(vault, creator);
    }

    function deposit(address vault, uint256 tokenId) external {
        if (vaultCreator[vault] != msg.sender) revert Unauthorized();
        if (collection.getApproved(tokenId) != address(this)) revert MissingTokenApproval();
        collection.safeTransferFrom(msg.sender, vault, tokenId);
    }

    function release(address vault, uint256 tokenId) external {
        if (vaultCreator[vault] != msg.sender) revert Unauthorized();
        if (collection.getApproved(tokenId) != address(this)) revert MissingTokenApproval();
        collection.safeTransferFrom(vault, msg.sender, tokenId);
    }
}
