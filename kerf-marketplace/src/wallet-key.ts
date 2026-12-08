import {getAddress,hexToBytes,parseSignature,recoverMessageAddress,toHex,type Hex} from 'viem';
import {quantumKeyFromSeed,type BrowserQuantumKey} from './quantum';

const curveOrder=0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const encoder=new TextEncoder();

export function walletKeyChallenge(chainId:number,owner:string){
  return [
    'KeelQ private quantum key derivation v1',
    'Wallet to protect: '+getAddress(owner).toLowerCase(),
    'Chain ID: '+chainId,
    'Keep this signature private. It unlocks the quantum signing key for this wallet.',
  ].join('\n');
}

async function recoveryMaterial(chainId:number,owner:string,recovery:string,signature:Hex){
  if(owner.toLowerCase()===recovery.toLowerCase())throw Error('Choose a separate private recovery wallet.');
  const message=walletKeyChallenge(chainId,owner);
  const signer=await recoverMessageAddress({message,signature});
  if(signer.toLowerCase()!==recovery.toLowerCase())throw Error('The wallet signed with a different account.');
  const {r,s}=parseSignature(signature);
  const scalar=BigInt(s);
  const lowS=scalar>curveOrder/2n?curveOrder-scalar:scalar;
  const input=hexToBytes((r+toHex(lowS,{size:32}).slice(2)) as Hex);
  try{
    return await crypto.subtle.importKey('raw',new Uint8Array(input).buffer,'HKDF',false,['deriveBits','deriveKey']);
  }finally{input.fill(0);}
}

export async function walletQuantumKey(chainId:number,owner:string,recovery:string,signature:Hex,
  expectedPublicKeyHash?:string):Promise<BrowserQuantumKey>{
  const material=await recoveryMaterial(chainId,owner,recovery,signature);
  const seed=await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',
    salt:encoder.encode('KeelQ wallet quantum seed v1'),info:encoder.encode(walletKeyChallenge(chainId,owner))},material,256);
  return quantumKeyFromSeed(new Uint8Array(seed),chainId,owner,expectedPublicKeyHash);
}

export async function walletWrappingKey(chainId:number,owner:string,recovery:string,signature:Hex){
  const material=await recoveryMaterial(chainId,owner,recovery,signature);
  return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:encoder.encode('KeelQ wallet recovery wrapping key v1'),
    info:encoder.encode(walletKeyChallenge(chainId,owner))},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
