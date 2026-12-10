import { encodeFunctionData, parseAbi, type Address, type Hex, type PublicClient } from "viem";

export const nftUseAbi = parseAbi([
  "function nftUseDigest(address collection, uint256 tokenId, address delegate, address app, bytes32 right, uint64 expires, uint256 deadline) view returns (bytes32)",
  "function setNFTUse(address collection, uint256 tokenId, address delegate, address app, bytes32 right, uint64 expires, uint256 deadline, bytes proof)",
  "function hasNFTUse(address collection, uint256 tokenId, address delegate, address app, bytes32 right) view returns (bool)",
]);

export interface NFTUseScope {
  collection: Address;
  tokenId: bigint;
  delegate: Address;
  app: Address;
  right: Hex;
}

const scopeArgs = (scope: NFTUseScope) =>
  [scope.collection, scope.tokenId, scope.delegate, scope.app, scope.right] as const;

// Set expires to zero to revoke. Review the scope, vault and chain before signing;
// keep the PQ key on the device and have the connected wallet confirm submission.
export async function prepareNFTUse(client: PublicClient, vault: Address, scope: NFTUseScope,
  expires: bigint, deadline: bigint) {
  const args = [...scopeArgs(scope), expires, deadline] as const;
  const digest = await client.readContract({ address: vault, abi: nftUseAbi, functionName: "nftUseDigest", args });
  return {
    digest,
    transaction(proof: Hex) {
      return { to: vault, data: encodeFunctionData({
        abi: nftUseAbi, functionName: "setNFTUse", args: [...args, proof],
      }) };
    },
  };
}

// Apps authenticate the user's wallet independently and check a trusted vault and collection;
// an ordinary eth_call to a contract claiming this ABI is not itself identity verification.
export function hasNFTUse(client: PublicClient, vault: Address, scope: NFTUseScope) {
  return client.readContract({
    address: vault, abi: nftUseAbi, functionName: "hasNFTUse", args: scopeArgs(scope),
  });
}
