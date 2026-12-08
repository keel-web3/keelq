import {ml_dsa44} from '@noble/post-quantum/ml-dsa.js';
import {slh_dsa_sha2_128s} from '@noble/post-quantum/slh-dsa.js';
import {concatHex,hexToBytes,keccak256,toHex} from 'viem';

export type QuantumScheme='ml-dsa-44'|'slh-dsa-sha2-128s';
export const latticeScheme:QuantumScheme='ml-dsa-44';
export const hashScheme:QuantumScheme='slh-dsa-sha2-128s';
const algorithm=(scheme:QuantumScheme)=>scheme===hashScheme?slh_dsa_sha2_128s:ml_dsa44;

type Backup={version:1;scheme?:QuantumScheme;chain:number;account:string;publicKey:string;salt:string;iv:string;ciphertext:string};
type RecoveryKit={backup:string;code:string};
type KeyAccess={expectedPublicKeyHash?:string;retainForRecovery?:boolean;rememberBackup?:boolean;websiteRpId?:string};
type Key={publicKey:string;sign:(digest:string)=>string;destroy:()=>void;
  recoveryKit?:()=>Promise<RecoveryKit>;protectWithNewPasskey?:(keepExisting?:boolean,preferDevice?:boolean,websiteRpId?:string)=>Promise<void>;
  protectWithWallet?:(wrappingKey:CryptoKey)=>Promise<void>};
const storageKey=(chain:number,account:string,scheme:QuantumScheme=latticeScheme)=>
  'keelq:quantum:v1:'+chain+':'+account.toLowerCase()+(scheme===latticeScheme?'':':'+scheme);
const aad=(chain:number,account:string,scheme:QuantumScheme)=>new TextEncoder().encode(storageKey(chain,account,scheme));
const walletStorageKey=(chain:number,account:string,scheme:QuantumScheme)=>storageKey(chain,account,scheme)+':wallet';
const additionalPasskeysKey=(chain:number,account:string,scheme:QuantumScheme)=>storageKey(chain,account,scheme)+':passkeys';
const walletAad=(chain:number,account:string,scheme:QuantumScheme,publicKey:string)=>
  new TextEncoder().encode(walletStorageKey(chain,account,scheme)+':'+publicKey);
const random=(n:number)=>crypto.getRandomValues(new Uint8Array(n));
const decode=(s:string)=>hexToBytes(s as `0x${string}`);
const encode=(u:Uint8Array)=>toHex(u);
const buffer=(u:Uint8Array)=>new Uint8Array(u).buffer;
function check(backup:Backup,chain:number,account:string,scheme:QuantumScheme) {
  if(backup.version!==1||backup.chain!==chain||backup.account.toLowerCase()!==account.toLowerCase()||
    (backup.scheme??latticeScheme)!==scheme||!new RegExp('^0x[0-9a-f]{'+(scheme===hashScheme?64:2624)+'}$','i').test(backup.publicKey)||!/^0x[0-9a-f]{32}$/i.test(backup.salt)||
    !/^0x[0-9a-f]{24}$/i.test(backup.iv)||!/^0x[0-9a-f]{96}$/i.test(backup.ciphertext))
    throw Error('This encrypted quantum backup is for a different wallet or network.');
}
export function backupIdentity(raw:string){
  try{
    if(raw.length>6000)throw Error();
    const backup=JSON.parse(raw);
    const scheme=backup.scheme??latticeScheme;
    if((backup.version!==1&&backup.version!==2)||![1,8453].includes(backup.chain)||
      !/^0x[0-9a-f]{40}$/i.test(backup.account)||![latticeScheme,hashScheme].includes(scheme))throw Error();
    check({...backup,version:1},backup.chain,backup.account,scheme);
    return {owner:backup.account as string,chainId:backup.chain as number,scheme:scheme as QuantumScheme,
      mode:(backup.version===2?'passkey':'password') as 'passkey'|'password'};
  }catch{throw Error('Choose an encrypted KeelQ key backup.');}
}

async function derive(password:string,salt:Uint8Array) {
  if(!crypto.subtle)throw Error('Open KeelQ on its local URL or an HTTPS connection.');
  const raw=new TextEncoder().encode(password);
  try {
    const input=await crypto.subtle.importKey('raw',buffer(raw),'PBKDF2',false,['deriveKey']);
    return await crypto.subtle.deriveKey({name:'PBKDF2',salt:buffer(salt),iterations:600000,hash:'SHA-256'},
      input,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  } finally {raw.fill(0);}
}
function checkFingerprint(expected:string|undefined,publicKey:string){
  if(expected&&keccak256(publicKey as `0x${string}`).toLowerCase()!==expected.toLowerCase())
    throw new QuantumKeyMismatch();
}
export class QuantumKeyMismatch extends Error {
  constructor(){super('This backup does not match the quantum key registered for this wallet.');}
}

async function passwordBackup(chain:number,account:string,seed:Uint8Array,publicKey:string,password:string,scheme:QuantumScheme):Promise<Backup>{
  const salt=random(16),iv=random(12);
  const aes=await derive(password,salt);
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv:buffer(iv),additionalData:buffer(aad(chain,account,scheme))},aes,buffer(seed));
  return {version:1,scheme,chain,account,publicKey,salt:encode(salt),iv:encode(iv),ciphertext:encode(new Uint8Array(ciphertext))};
}

function signer(seed:Uint8Array,chain:number,account:string,expected?:string,retainForRecovery=false,scheme:QuantumScheme=latticeScheme):Key {
  try {
    const selected=algorithm(scheme);
    const material=scheme===hashScheme?new Uint8Array(48):seed;
    if(scheme===hashScheme){
      const label=toHex('KeelQ SLH-DSA-SHA2-128s seed v1');
      for(let component=0;component<3;component++){
        const digest=decode(keccak256(concatHex([label,toHex(component,{size:1}),encode(seed)])));
        material.set(digest.subarray(0,16),component*16);
        digest.fill(0);
      }
    }
    const {publicKey,secretKey}=(()=>{try{return selected.keygen(material);}
      finally{if(material!==seed)material.fill(0);}})();
    const encoded=encode(publicKey);
    if(expected&&expected.toLowerCase()!==encoded.toLowerCase()){
      secretKey.fill(0);throw Error('The backup public key does not match.');
    }
    const retained=retainForRecovery?new Uint8Array(seed):undefined;
    let destroyed=false;
    const key:Key={publicKey:encoded,sign(digest:string){
      if(destroyed||!/^0x[0-9a-f]{64}$/i.test(digest))throw Error('Invalid quantum signing request.');
      return encode(selected.sign(decode(digest),secretKey));
    },destroy(){destroyed=true;secretKey.fill(0);retained?.fill(0);}};
    if(retained){
      key.recoveryKit=async()=>{
        if(destroyed)throw Error('Unlock the key again.');
        const entropy=random(24);
        try {
          const code=encode(entropy).slice(2).toUpperCase().match(/.{8}/g)!.join('-');
          const backup=await passwordBackup(chain,account,retained,encoded,code,scheme);
          if(destroyed)throw Error('Unlock the key again.');
          return {backup:JSON.stringify(backup),code};
        } finally {entropy.fill(0);}
      };
      key.protectWithNewPasskey=async (keepExisting,preferDevice,websiteRpId)=>{
        if(destroyed)throw Error('Unlock the key again.');
        const previous=savedBackup(chain,account,scheme);
        const slot=additionalPasskeysKey(chain,account,scheme);
        const other=localStorage.getItem(slot);
        const additional=other?JSON.parse(other):[];
        const backup=await passkeyBackup(chain,account,retained,encoded,scheme,preferDevice,websiteRpId);
        if(destroyed||savedBackup(chain,account,scheme)!==previous||localStorage.getItem(slot)!==other)
          throw Error('Unlock the current key again.');
        const primary=previous?JSON.parse(previous):undefined;
        if(keepExisting&&(primary?.version===2||primary?.version===3)){
          if(primary.publicKey!==encoded||additional.some((entry:PasskeyBackup)=>entry.publicKey!==encoded))
            throw Error('The saved passkeys belong to a different key.');
          localStorage.setItem(slot,JSON.stringify([...additional,backup]));
          return;
        }
        localStorage.setItem(storageKey(chain,account,scheme),JSON.stringify(backup));
      };
      key.protectWithWallet=async wrappingKey=>{
        if(destroyed)throw Error('Unlock the key again.');
        const id=walletStorageKey(chain,account,scheme);
        const previous=localStorage.getItem(id);
        if(previous&&JSON.parse(previous).publicKey!==encoded)throw Error('Remove the wallet recovery for the other key first.');
        const iv=random(12);
        const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv:buffer(iv),
          additionalData:buffer(walletAad(chain,account,scheme,encoded))},wrappingKey,buffer(retained));
        if(destroyed||localStorage.getItem(id)!==previous)throw Error('Unlock the current key again.');
        localStorage.setItem(id,JSON.stringify({version:1,publicKey:encoded,iv:encode(iv),ciphertext:encode(new Uint8Array(ciphertext))}));
      };
    }
    return key;
  } finally {seed.fill(0);}
}
export const savedBackup=(chain:number,account:string,scheme:QuantumScheme=latticeScheme)=>localStorage.getItem(storageKey(chain,account,scheme));
export const removeSavedBackup=(chain:number,account:string,scheme:QuantumScheme=latticeScheme)=>
  localStorage.removeItem(storageKey(chain,account,scheme));
export async function createKey(chain:number,account:string,password:string,scheme:QuantumScheme=latticeScheme) {
  if(password.length<12)throw Error('Use a password with at least 12 characters.');
  if(savedBackup(chain,account,scheme))throw Error('Unlock the existing browser key before creating another.');
  const seed=random(32);
  let key:Key|undefined;
  try {
    key=signer(new Uint8Array(seed),chain,account,undefined,false,scheme);
    const backup=await passwordBackup(chain,account,seed,key.publicKey,password,scheme);
    localStorage.setItem(storageKey(chain,account,scheme),JSON.stringify(backup));
    return key;
  } catch(error){key?.destroy();throw error;}
  finally{seed.fill(0);}
}
export async function unlockKey(chain:number,account:string,password:string,importText?:string,access:KeyAccess={},scheme:QuantumScheme=latticeScheme) {
  const raw=importText??savedBackup(chain,account,scheme);
  if(!raw)throw Error('Create a browser key or import its encrypted quantum backup.');
  if(raw.length>6000)throw Error('Select an encrypted KeelQ backup file.');
  let backup:Backup;
  try{backup=JSON.parse(raw);check(backup,chain,account,scheme);}
  catch{throw Error('Use the encrypted KeelQ backup for this wallet and network.');}
  checkFingerprint(access.expectedPublicKeyHash,backup.publicKey);
  const aes=await derive(password,decode(backup.salt));
  let seed;
  try {
    seed=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:buffer(decode(backup.iv)),
      additionalData:buffer(aad(chain,account,scheme))},aes,buffer(decode(backup.ciphertext))));
  }catch{throw Error('The quantum backup password is incorrect.');}
  const key=signer(seed,chain,account,backup.publicKey,access.retainForRecovery,scheme);
  if(importText) {
    const previous=savedBackup(chain,account,scheme);
    if(previous&&JSON.parse(previous).publicKey.toLowerCase()!==key.publicKey.toLowerCase()){
      key.destroy();throw Error('This browser already has a different key for this wallet.');
    }
    try {if(access.rememberBackup!==false)localStorage.setItem(storageKey(chain,account,scheme),JSON.stringify(backup));}
    catch(error){key.destroy();throw error;}
  }
  return key;
}
export type BrowserQuantumKey=Key;

export function hasWalletBackup(chain:number,account:string,scheme:QuantumScheme=latticeScheme){
  return localStorage.getItem(walletStorageKey(chain,account,scheme))!==null;
}
export function removeWalletBackup(chain:number,account:string,scheme:QuantumScheme=latticeScheme){
  localStorage.removeItem(walletStorageKey(chain,account,scheme));
}
export async function unlockWalletBackup(chain:number,account:string,wrappingKey:CryptoKey,expected?:string,
    scheme:QuantumScheme=latticeScheme){
  const raw=localStorage.getItem(walletStorageKey(chain,account,scheme));
  if(!raw)throw Error('Set up this recovery wallet with your original recovery file.');
  const {version,publicKey,iv,ciphertext}=JSON.parse(raw);
  if(version!==1||!/^0x[0-9a-f]{24}$/i.test(iv)||!/^0x[0-9a-f]{96}$/i.test(ciphertext))
    throw Error('The saved wallet recovery is invalid.');
  checkFingerprint(expected,publicKey);
  let seed:ArrayBuffer;
  try{
    seed=await crypto.subtle.decrypt({name:'AES-GCM',iv:buffer(decode(iv)),
      additionalData:buffer(walletAad(chain,account,scheme,publicKey))},wrappingKey,buffer(decode(ciphertext)));
  }catch{throw Error('This recovery wallet does not match the saved key.');}
  return signer(new Uint8Array(seed),chain,account,publicKey,true,scheme);
}

export function quantumKeyFromSeed(seed:Uint8Array,chain:number,account:string,expectedPublicKeyHash?:string,scheme:QuantumScheme=latticeScheme):BrowserQuantumKey {
  const key=signer(seed,chain,account,undefined,false,scheme);
  try{checkFingerprint(expectedPublicKeyHash,key.publicKey);}
  catch(error){key.destroy();throw error;}
  return key;
}

type PasskeyBackup = Omit<Backup,'version'> & {version:2;credential:string;platform?:boolean;websiteRpId?:string};
const credentialId=/^0x(?:[a-f0-9]{2}){1,1023}$/i;
function additionalPasskeys(chain:number,account:string,scheme:QuantumScheme):PasskeyBackup[]{
  const raw=localStorage.getItem(additionalPasskeysKey(chain,account,scheme));
  return raw?JSON.parse(raw):[];
}
export function savedPasskeyIds(chain:number,account:string,scheme:QuantumScheme=latticeScheme):string[]{
  const raw=savedBackup(chain,account,scheme);
  const primary=raw?JSON.parse(raw):undefined;
  return [...new Set([primary,...additionalPasskeys(chain,account,scheme)].filter(entry=>
    (entry?.version===2||entry?.version===3)&&credentialId.test(entry.credential)).map(entry=>String(entry.credential)))];
}
export function matchingSavedPasskey(chain:number,account:string,scheme:QuantumScheme,expected:string){
  return additionalPasskeys(chain,account,scheme).find(entry=>credentialId.test(entry.credential)&&
    keccak256(entry.publicKey as `0x${string}`).toLowerCase()===expected.toLowerCase())?.credential;
}
export function removeSavedPasskey(chain:number,account:string,credential:string,scheme:QuantumScheme=latticeScheme){
  const raw=savedBackup(chain,account,scheme);
  const primary=raw?JSON.parse(raw):undefined;
  const remaining=additionalPasskeys(chain,account,scheme).filter(entry=>entry.credential!==credential);
  if(primary?.credential===credential){
    const next=remaining.shift();
    if(next)localStorage.setItem(storageKey(chain,account,scheme),JSON.stringify(next));
    else removeSavedBackup(chain,account,scheme);
  }
  const slot=additionalPasskeysKey(chain,account,scheme);
  if(remaining.length)localStorage.setItem(slot,JSON.stringify(remaining));
  else localStorage.removeItem(slot);
}
export function unlockSavedPasskey(chain:number,account:string,credential:string,expected?:string,scheme:QuantumScheme=latticeScheme,websiteRpId?:string){
  const extra=additionalPasskeys(chain,account,scheme).find(entry=>entry.credential===credential);
  if(extra)return usePasskey(chain,account,false,JSON.stringify(extra),
    {expectedPublicKeyHash:expected,retainForRecovery:true,rememberBackup:false,websiteRpId:extra.websiteRpId===websiteRpId?websiteRpId:undefined},scheme);
  if(savedPasskeyIds(chain,account,scheme)[0]!==credential)throw Error('That passkey is no longer saved here.');
  return usePortablePasskey(chain,account,false,expected,scheme,false,websiteRpId);
}
type PrfResult = {prf?:{enabled?:boolean;results?:{first:ArrayBuffer}}};
type PrfExtensions = AuthenticationExtensionsClientInputs & {prf:{eval:{first:ArrayBuffer}}};

function passkeyInput(salt:Uint8Array):PrfExtensions {
  return {prf:{eval:{first:buffer(salt)}}};
}

function prf(credential:PublicKeyCredential|null) {
  return (credential?.getClientExtensionResults() as PrfResult|undefined)?.prf;
}

async function authenticate(credential:string|undefined,salt:Uint8Array,preferDevice=false,rpId?:string) {
  const capabilities=preferDevice&&!credential?await (PublicKeyCredential as typeof PublicKeyCredential&{
    getClientCapabilities?:()=>Promise<Record<string,boolean>>;
  }).getClientCapabilities?.().catch(()=>undefined):undefined;
  if(preferDevice&&!credential&&!capabilities?.immediateGet)
    throw new DOMException('Local-only passkey selection is unavailable in this browser.','NotAllowedError');
  const request:CredentialRequestOptions&{uiMode?:'immediate'}={publicKey:{
    ...(rpId?{rpId}:{}),
    challenge:buffer(random(32)),...(credential?{allowCredentials:[{id:buffer(decode(credential)),type:'public-key'}]}:{}),
    ...(preferDevice?{hints:['client-device']}:{}),userVerification:'required',extensions:passkeyInput(salt),
  },...(capabilities?.immediateGet?{uiMode:'immediate'}:{})};
  const result=await navigator.credentials.get(request) as PublicKeyCredential|null;
  if(!result||(credential&&encode(new Uint8Array(result.rawId))!==credential))throw Error('Choose the passkey originally used for this account.');
  return prf(result)?.results?.first;
}

async function passkeyAes(secret:ArrayBuffer|undefined) {
  if(secret?.byteLength!==32)throw Error('This passkey provider does not support encrypted storage. Choose another provider or use recovery options.');
  try{return await crypto.subtle.importKey('raw',secret,'AES-GCM',false,['encrypt','decrypt']);}
  finally {new Uint8Array(secret).fill(0);}
}

export function savedKeyMode(chain:number,account:string,scheme:QuantumScheme=latticeScheme):'passkey'|'password'|undefined {
  const raw=savedBackup(chain,account,scheme);
  if(!raw)return;
  return [2,3].includes(JSON.parse(raw).version)?'passkey':'password';
}

function portablePasskeySalt(chain:number,account:string,scheme:QuantumScheme){
  return decode(keccak256(toHex('KeelQ passkey key derivation v1|'+storageKey(chain,account,scheme))));
}

export function sharedPasskeyRecord(chain:number,account:string,scheme:QuantumScheme,rpId:string){
  const raw=savedBackup(chain,account,scheme);
  const primary=raw?JSON.parse(raw):undefined;
  const record=[...additionalPasskeys(chain,account,scheme).reverse(),primary].find(entry=>entry?.websiteRpId===rpId);
  return record?JSON.stringify(record):undefined;
}

export async function unlockWebsitePasskey(raw:string,chain:number,account:string,scheme:QuantumScheme,
    websiteRpId:string,expectedPublicKeyHash?:string){
  const record=JSON.parse(raw);
  if(record?.version===2)
    return usePasskey(chain,account,false,raw,{expectedPublicKeyHash,websiteRpId,rememberBackup:false,retainForRecovery:true},scheme);
  if(record?.version!==3||!credentialId.test(record.credential))throw Error('The shared passkey record is invalid.');
  checkFingerprint(expectedPublicKeyHash,record.publicKey);
  const secret=await authenticate(record.credential,portablePasskeySalt(chain,account,scheme),true,websiteRpId);
  if(secret?.byteLength!==32)throw Error('Choose an authenticator that supports passkey PRF.');
  return signer(new Uint8Array(secret),chain,account,record.publicKey,true,scheme);
}

export async function usePortablePasskey(chain:number,account:string,create:boolean,expectedPublicKeyHash?:string,
    scheme:QuantumScheme=latticeScheme,preferDevice=false,websiteRpId?:string,discoverOnly=false){
  const raw=discoverOnly?undefined:savedBackup(chain,account,scheme);
  const saved=raw?JSON.parse(raw):undefined;
  if(saved?.version===2)return usePasskey(chain,account,false,undefined,{expectedPublicKeyHash,retainForRecovery:true,
    websiteRpId:saved.websiteRpId===websiteRpId?websiteRpId:undefined},scheme);
  if(!globalThis.PublicKeyCredential||!navigator.credentials||!crypto.subtle)
    throw Error('This browser does not support passkeys.');
  if(saved&&saved.version!==3)throw Error('Use the password for the saved key, then set up its passkey.');
  const rpId=(!saved||saved.websiteRpId===websiteRpId)?websiteRpId:undefined;
  const salt=portablePasskeySalt(chain,account,scheme);
  let credential:string|undefined=saved?.credential;
  let secret:ArrayBuffer|undefined;
  if(!saved&&create&&!expectedPublicKeyHash){
    const registration=await navigator.credentials.create({publicKey:{
      rp:{name:'KeelQ',...(rpId?{id:rpId}:{})},user:{id:buffer(random(32)),name:account,displayName:'KeelQ '+account.slice(0,8)},
      challenge:buffer(random(32)),pubKeyCredParams:[{type:'public-key',alg:-7},{type:'public-key',alg:-257}],
      authenticatorSelection:{residentKey:'required',userVerification:'required',
        ...(preferDevice?{authenticatorAttachment:'platform'}:{})},
      ...(preferDevice?{hints:['client-device']}:{}),attestation:'none',extensions:passkeyInput(salt),
    }}) as PublicKeyCredential|null;
    if(!registration)throw Error('Passkey setup was canceled.');
    credential=encode(new Uint8Array(registration.rawId));
    secret=prf(registration)?.results?.first;
  }
  secret??=await authenticate(credential,salt,preferDevice||saved?.platform===true,rpId);
  if(secret?.byteLength!==32)throw Error('Choose a passkey provider that supports PRF.');
  const key=signer(new Uint8Array(secret),chain,account,saved?.publicKey,true,scheme);
  try {
    checkFingerprint(expectedPublicKeyHash,key.publicKey);
    if(credential&&!saved){
      if(savedBackup(chain,account,scheme))throw Error('A key was already created. Unlock it again.');
      localStorage.setItem(storageKey(chain,account,scheme),JSON.stringify({version:3,publicKey:key.publicKey,credential,
        platform:preferDevice,websiteRpId:rpId}));
    }
    return key;
  }catch(error){key.destroy();throw error;}
}

// A generated secret has enough entropy to be used for file-free recovery.
// Ordinary passwords still unlock the encrypted backup format.
export function portableRecoveryCode(){
  return 'keelq-v1-'+encode(random(24)).slice(2);
}
export async function keyFromRecoveryCode(code:string,chain:number,account:string,expectedPublicKeyHash?:string,
    scheme:QuantumScheme=latticeScheme){
  if(!/^keelq-v1-[a-f0-9]{48}$/i.test(code))throw Error('Enter your generated KeelQ recovery key.');
  const secret=decode('0x'+code.slice(9));
  try{
    const material=await crypto.subtle.importKey('raw',buffer(secret),'HKDF',false,['deriveBits']);
    const seed=await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',
      salt:new TextEncoder().encode('KeelQ recovery key derivation v1'),info:aad(chain,account,scheme)},material,256);
    return quantumKeyFromSeed(new Uint8Array(seed),chain,account,expectedPublicKeyHash,scheme);
  }finally{secret.fill(0);}
}

export async function usePasskey(chain:number,account:string,create:boolean,importText?:string,access:KeyAccess={},scheme:QuantumScheme=latticeScheme) {
  if(!globalThis.PublicKeyCredential||!navigator.credentials||!crypto.subtle)
    throw Error('Open KeelQ in a browser that supports passkeys.');
  const raw=importText??savedBackup(chain,account,scheme);
  if(raw){
    let backup:PasskeyBackup;
    try {
      if(raw.length>6000)throw Error();
      backup=JSON.parse(raw);
      if(backup.version!==2||!credentialId.test(backup.credential))throw Error();
      check({...backup,version:1},chain,account,scheme);
    } catch {throw Error('Use the encrypted passkey backup for this wallet and network.');}
    checkFingerprint(access.expectedPublicKeyHash,backup.publicKey);
    const aes=await passkeyAes(await authenticate(backup.credential,decode(backup.salt),
      Boolean(backup.platform||access.websiteRpId),access.websiteRpId));
    let seed:Uint8Array;
    try {
      seed=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:buffer(decode(backup.iv)),
        additionalData:buffer(aad(chain,account,scheme))},aes,buffer(decode(backup.ciphertext))));
    } catch {throw Error('This passkey could not unlock the quantum key.');}
    const key=signer(seed,chain,account,backup.publicKey,access.retainForRecovery,scheme);
    if(importText){
      const previous=savedBackup(chain,account,scheme);
      try{
        if(previous&&JSON.parse(previous).publicKey.toLowerCase()!==key.publicKey.toLowerCase())
          throw Error('This browser already has a different key for this account.');
        if(access.rememberBackup!==false)localStorage.setItem(storageKey(chain,account,scheme),JSON.stringify({
          ...backup,websiteRpId:access.websiteRpId,
        }));
      }catch(error){key.destroy();throw error;}
    }
    return key;
  }
  if(!create||access.expectedPublicKeyHash)throw Error('Restore the passkey backup for the existing quantum key.');
  const seed=random(32);
  let key:Key|undefined;
  try {
    key=signer(new Uint8Array(seed),chain,account,undefined,false,scheme);
    const backup=await passkeyBackup(chain,account,seed,key.publicKey,scheme);
    if(savedBackup(chain,account,scheme))throw Error('A key was already created for this account. Unlock it again.');
    localStorage.setItem(storageKey(chain,account,scheme),JSON.stringify(backup));
    return key;
  } catch(error){key?.destroy();throw error;}
  finally {seed.fill(0);}
}

async function passkeyBackup(chain:number,account:string,seed:Uint8Array,publicKey:string,scheme:QuantumScheme,
    preferDevice=false,websiteRpId?:string):Promise<PasskeyBackup> {
  if(!globalThis.PublicKeyCredential||!navigator.credentials||!crypto.subtle)
    throw Error('Open KeelQ in a browser that supports passkeys.');
  const salt=random(16),iv=random(12);
  const registered=await navigator.credentials.create({publicKey:{
    rp:{name:'KeelQ',...(websiteRpId?{id:websiteRpId}:{})},user:{id:buffer(random(32)),name:account,displayName:'KeelQ '+account.slice(0,8)},
    challenge:buffer(random(32)),pubKeyCredParams:[{type:'public-key',alg:-7},{type:'public-key',alg:-257}],
    authenticatorSelection:{residentKey:'required',userVerification:'required',
      ...(preferDevice?{authenticatorAttachment:'platform'}:{})},
    ...(preferDevice?{hints:['client-device']}:{}),attestation:'none',extensions:passkeyInput(salt),
  }}) as PublicKeyCredential|null;
  if(!registered)throw Error('Passkey setup was canceled.');
  const result=prf(registered);
  const credential=encode(new Uint8Array(registered.rawId));
  if(!result?.enabled&&!result?.results?.first)
    throw Error('This passkey provider does not support encrypted storage. Choose another provider or use recovery options.');
  const aes=await passkeyAes(result.results?.first??await authenticate(credential,salt,preferDevice,websiteRpId));
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv:buffer(iv),additionalData:buffer(aad(chain,account,scheme))},aes,buffer(seed));
  return {version:2,scheme,chain,account,publicKey,credential,platform:preferDevice,websiteRpId,
    salt:encode(salt),iv:encode(iv),ciphertext:encode(new Uint8Array(ciphertext))};
}
