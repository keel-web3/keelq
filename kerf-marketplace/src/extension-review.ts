import {render} from '@kerf-js/core/dom';
import {ExtensionReviewShell,SavedPasskeys} from './extension-review-shell';
import {exchangePasskey,matchesPasskeyRecord} from './passkey-sync';
import {backupIdentity,hasWalletBackup,keyFromRecoveryCode,latticeScheme,portableRecoveryCode,removeSavedBackup,removeSavedPasskey,
  removeWalletBackup,savedBackup,savedKeyMode,savedPasskeyIds,unlockKey,unlockSavedPasskey,unlockWalletBackup,usePasskey,
  usePortablePasskey,unlockWebsitePasskey,sharedPasskeyRecord,matchingSavedPasskey,QuantumKeyMismatch,
  type QuantumScheme,type BrowserQuantumKey} from './quantum';
import {walletQuantumKey,walletWrappingKey} from './wallet-key';

type Intent={digest:string};
type Draft={intent:Intent&{fundingDigest?:string}};
type SwapRecipient='wallet'|'vault';
type Review={
  request:{kind:'approval'|'listing'|'vault-login'|'vault-approval'|'vault-listing'|'vault-cancel'|'vault-migrate'|'swap'|'native-swap'|'key-settings'|'setup-vault';site?:'OpenSea'|'Uniswap';account:string;collection?:string;tokenId?:string};
  asset:{protection:string;kind?:string;title?:string}; lines:string[]; gatorPilot?:boolean; ordinaryApproval?:boolean; directAuthorization?:boolean;
  walletKey:{phase:string;publicKeyHash?:string;keyMethod?:'browser-backup'|'wallet-signature-v1'};
  keyAccount?:string;keyScheme?:QuantumScheme;draft:Draft;title?:string;websiteRpId:string;websiteOrigin:string;
  swapRecipients?:{wallet:{address:string;digest:string};vault?:{address:string;digest:string}};
  defaultToVault?:boolean;
  pendingVault?:string;existingVault?:string;predictedVault?:string;
};
type ExtensionRuntime={runtime:{sendMessage(message:object):Promise<{result:unknown;error?:{message:string}}>}};
const chromeApi=(globalThis as unknown as {chrome:ExtensionRuntime}).chrome;
const find=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const ticket=location.hash.slice(1);
render(ExtensionReviewShell,find('root'));
const chain=8453;
const form=find<HTMLFormElement>('key'),cancel=find<HTMLButtonElement>('cancel');
const passkey=find<HTMLButtonElement>('passkey'),submit=find<HTMLButtonElement>('authorize');
const filePasskey=find<HTMLButtonElement>('file-passkey'),wallet=find<HTMLButtonElement>('confirm-wallet');
const recovery=find<HTMLDetailsElement>('recovery');
const secret=find<HTMLInputElement>('secret'),importFile=find<HTMLInputElement>('backup');
const remember=find<HTMLInputElement>('remember'),remove=find<HTMLButtonElement>('removeKey');
const protect=find<HTMLInputElement>('protect');
const protectWallet=find<HTMLInputElement>('protect-wallet'),recoveryWallet=find<HTMLButtonElement>('recovery-wallet');
const addRecoveryWallet=find<HTMLButtonElement>('add-recovery-wallet');
const addPasskey=find<HTMLButtonElement>('add-passkey'),removeWallet=find<HTMLButtonElement>('remove-wallet');
const otherPasskey=find<HTMLButtonElement>('other-passkey');
const websitePasskey=find<HTMLButtonElement>('website-passkey');
const swapWallet=find<HTMLInputElement>('swap-wallet'),swapVault=find<HTMLInputElement>('swap-vault');
const createRecoveryKit=find<HTMLButtonElement>('create-recovery-kit');
const recoveryDownload=find<HTMLAnchorElement>('download-recovery-kit');
const status=(message:string)=>{find('status').textContent=message;};
let review:Review;
let sharedLookup:Promise<{record?:string}>|undefined;
let submitted=false;
let canCreate=false;
let fileMode:'passkey'|'password'|undefined;
let busy=false;
let checkingFile=false;
let fileRead=0;
let removal:undefined|{kind:'passkey';credential:string}|{kind:'wallet'|'backup'};
async function send<T>(action:string,payload?:object):Promise<T>{
  const response=await chromeApi.runtime.sendMessage({action,id:ticket,payload});
  if(response.error)throw Error(response.error.message);
  return response.result as T;
}
function sign(key:BrowserQuantumKey,intent:Intent){
  return {proof:key.sign(intent.digest)};
}
const keyOwner=()=>review.keyAccount??review.request.account;
const scheme=()=>review.keyScheme??latticeScheme;
const vault=()=>review.request.kind.startsWith('vault-');
const keySettings=()=>review.request.kind==='key-settings';
const vaultSetup=()=>review.request.kind==='setup-vault';
const swapRecipient=():SwapRecipient=>review.swapRecipients?.vault&&swapVault.checked?'vault':'wallet';
const ordinaryApproval=()=>Boolean((review.gatorPilot||review.ordinaryApproval)&&review.request.kind==='approval');
function showImportOptions(){
  const mode=savedKeyMode(chain,keyOwner(),scheme());
  const selected=Boolean(importFile.files?.length);
  find('backup-name').textContent=importFile.files?.[0]?.name??'No file selected';
  find('rememberLabel').hidden=!fileMode||Boolean(mode);
  const recoveryCode=!selected&&!mode&&/^keelq-v1-[a-f0-9]{48}$/i.test(secret.value.trim());
  find('secretLabel').hidden=selected&&fileMode!=='password';
  find('protectLabel').hidden=!(fileMode==='password'||(!selected&&mode==='password'));
  find('walletProtectLabel').hidden=find('protectLabel').hidden;
  filePasskey.hidden=fileMode!=='passkey';
  websitePasskey.hidden=fileMode!=='passkey'||!review.websiteRpId;
  submit.hidden=!((mode==='password'&&!selected)||fileMode==='password'||recoveryCode);
  submit.disabled=busy||checkingFile;
  filePasskey.disabled=busy||checkingFile;
  websitePasskey.disabled=busy||checkingFile;
}
async function selectFile(){
  const seq=++fileRead;
  const file=importFile.files?.[0];
  checkingFile=Boolean(file);
  fileMode=undefined;
  remember.checked=false;
  protect.checked=false;
  protectWallet.checked=false;
  secret.value='';
  status('');
  showImportOptions();
  if(!file)return;
  try{
    if(file.size>6000)throw Error();
    const identity=backupIdentity(await file.text());
    if(seq!==fileRead)return;
    if(identity.chainId!==chain||identity.owner.toLowerCase()!==keyOwner().toLowerCase()||identity.scheme!==scheme())
      throw Error('Choose a recovery file for this wallet and network.');
    fileMode=identity.mode;
  }catch(error){
    if(seq!==fileRead)return;
    status((error as Error).message||'Choose a KeelQ recovery file.');
  }finally{
    if(seq===fileRead){checkingFile=false;showImportOptions();}
  }
}
function showKeyOptions(){
  const {asset,walletKey}=review;
  const mode=savedKeyMode(chain,keyOwner(),scheme());
  canCreate=!mode&&!walletKey.publicKeyHash&&walletKey.phase==='available'&&asset.protection==='Quantum setup available';
  find('keyTitle').textContent=canCreate?'Set up quantum signing':'Unlock quantum signing';
  find('passkey-actions').hidden=false;
  find('wallet-next').hidden=review.request.kind==='vault-login'||(keySettings()&&walletKey.phase==='registered');
  find('passkey-text').textContent=canCreate?'Create passkey':'Use passkey';
  recoveryWallet.textContent=canCreate?'Set up with recovery wallet':'Use recovery wallet';
  addRecoveryWallet.hidden=!walletKey.publicKeyHash||mode!=='passkey'||hasWalletBackup(chain,keyOwner(),scheme())||
    walletKey.keyMethod==='wallet-signature-v1';
  find('new-recovery').hidden=!canCreate;
  const hasWallet=hasWalletBackup(chain,keyOwner(),scheme());
  const ids=savedPasskeyIds(chain,keyOwner(),scheme());
  find('stored').hidden=!mode&&!hasWallet;
  const stored=savedBackup(chain,keyOwner(),scheme());
  find('storageNote').textContent=stored&&JSON.parse(stored).version===3
    ?'KeelQ asks for your passkey every time. This browser remembers which passkey to use.'
    :mode==='passkey'?'This extension keeps an encrypted copy. KeelQ asks for your passkey every time.'
    :mode==='password'?'This extension keeps an encrypted copy. KeelQ asks for your recovery code or password every time.'
    :'A recovery wallet can unlock the encrypted copy saved here.';
  find('confirmRemoval').hidden=true;
  removal=undefined;
  remove.hidden=!mode||ids.length>0;
  removeWallet.hidden=!hasWallet;
  addPasskey.hidden=(!keySettings()&&mode!=='passkey')||!walletKey.publicKeyHash;
  find('key-settings-recovery').hidden=!keySettings()||!walletKey.publicKeyHash||mode==='password';
  const list=find('stored-passkeys');
  list.replaceChildren();
  list.hidden=ids.length===0;
  if(ids.length)render(()=>SavedPasskeys({ids,
    onUse:credential=>void authorize('passkey',{credential}),
    onRemove:credential=>confirmRemoval({kind:'passkey',credential}),
  }),list);
  recovery.open=mode==='password';
  showImportOptions();
}
const itemLine=(line:string)=>{const entry=document.createElement('li');entry.textContent=line;return entry;};
function renderSummary(){
  const {request,asset,lines}=review;
  const owner=request.account;
  const brief=owner.slice(0,6)+'…'+owner.slice(-4);
  find('asset-name').textContent=asset.title??(request.tokenId===undefined?'Vault':'NFT #'+request.tokenId);
  find('owner').textContent='Base · '+brief;
  const scope=lines.filter(line=>line.startsWith('Scope:')||line.startsWith('Receive at least ')||
    request.kind==='vault-migrate'&&/^(From|To|Collection|Token):/.test(line));
  const payments=lines.filter(line=>line.startsWith('Pay ')).map(line=>
    line.replace(/0x[0-9a-f]{40}/gi,address=>address.slice(0,6)+'…'+address.slice(-4)));
  find('scope').replaceChildren(...[...scope,...payments].map(itemLine));
  const identities=document.createDocumentFragment();
  const recipient=review.swapRecipients?.[swapRecipient()];
  for(const [label,value] of [['Wallet',owner],['Collection',request.collection],['Receive address',recipient?.address]]){
    if(!value)continue;
    const term=document.createElement('dt'),description=document.createElement('dd');
    term.textContent=label;description.textContent=value;
    identities.append(term,description);
  }
  find('identities').replaceChildren(identities);
  find('terms').replaceChildren(...lines.filter(line=>!scope.includes(line)).map(itemLine));
  find('summary').hidden=false;
}
async function load(){
  review=await send<Review>('load');
  const {request}=review;
  if(!ordinaryApproval()&&!matchesPasskeyRecord(savedBackup(chain,keyOwner(),scheme()),review.walletKey.publicKeyHash)){
    sharedLookup=exchangePasskey(review.websiteOrigin,keyOwner(),scheme(),undefined,review.walletKey.publicKeyHash).catch(()=>({}));
    void sharedLookup.then(shared=>{
      if(shared.record&&!busy)find('passkey-text').textContent='Use your KeelQ passkey';
    });
  }
  const titles={'setup-vault':'Set up your Base vault','key-settings':'Quantum key settings',swap:'Authorize Uniswap swap','native-swap':'Authorize native ETH swap','vault-login':'Sign in to OpenSea with your vault','vault-approval':'Review vault approval',
    'vault-listing':'Approve this OpenSea vault listing','vault-migrate':'Move assets from the previous vault','vault-cancel':'Cancel this OpenSea vault listing',
    listing:'Approve this OpenSea listing',approval:'Approve OpenSea as operator'};
  find('title').textContent=review.title??titles[request.kind];
  if(review.swapRecipients?.vault){
    swapVault.checked=review.defaultToVault===true;
    swapWallet.checked=!swapVault.checked;
    swapWallet.onchange=swapVault.onchange=renderSummary;
    find('swap-destination').hidden=false;
  }
  renderSummary();
  status('');
  if(vaultSetup()&&(review.pendingVault||review.existingVault)){
    showVaultConfirmation();
    return;
  }
  if(vaultSetup()&&review.walletKey.phase==='unavailable'){
    status('This Base wallet is outside the funded token-vault pilot.');
    return;
  }
  if(keySettings()&&review.walletKey.phase==='unavailable'&&!savedBackup(chain,keyOwner(),scheme())){
    status('New key registration is available for Base pilot wallets.');
    return;
  }
  if(ordinaryApproval()){
    find('keyTitle').hidden=true;
    find('passkey-actions').hidden=true;
    find('wallet-next').hidden=true;
    recovery.hidden=true;
    find('wallet-actions').hidden=false;
    status('A separate quantum seal is required when you list.');
  }else showKeyOptions();
  form.hidden=false;
}
function shareNewPasskey(){
  const raw=sharedPasskeyRecord(chain,keyOwner(),scheme(),review.websiteRpId);
  if(raw)void exchangePasskey(review.websiteOrigin,keyOwner(),scheme(),raw).catch(()=>{});
}
async function useReviewPasskey(owner:string,credential?:string,preferDevice=true){
  const expected=review.walletKey.publicKeyHash;
  if(credential)return unlockSavedPasskey(chain,owner,credential,expected,scheme(),review.websiteRpId);
  const local=savedBackup(chain,owner,scheme());
  const matchingLocal=matchesPasskeyRecord(local,expected);
  if(!matchingLocal){
    const extra=expected&&matchingSavedPasskey(chain,owner,scheme(),expected);
    if(extra)return unlockSavedPasskey(chain,owner,extra,expected,scheme(),review.websiteRpId);
    const shared=await sharedLookup;
    if(shared?.record)return unlockWebsitePasskey(shared.record,chain,owner,scheme(),review.websiteRpId,expected);
  }
  const key=await usePortablePasskey(chain,owner,canCreate,expected,scheme(),preferDevice,review.websiteRpId,
    Boolean(expected&&!matchingLocal));
  if(canCreate)shareNewPasskey();
  return key;
}
function showVaultConfirmation(){
  find('keyTitle').hidden=true;
  find('passkey-actions').hidden=true;
  find('wallet-next').hidden=true;
  recovery.hidden=true;
  find('wallet-actions').hidden=false;
  wallet.textContent=review.existingVault?'Continue with existing vault':'Check Base confirmation';
  status(review.existingVault?'KeelQ found a vault already paired with this wallet.':'Vault transaction submitted. Waiting for Base to confirm.');
  form.hidden=false;
}
function displayBaseEth(wei:string,roundUp=false){
  const unit=10n**18n, precision=10n**10n;
  const amount=BigInt(wei)+(roundUp?precision-1n:0n);
  return (amount/unit).toString()+'.'+((amount%unit)/precision).toString().padStart(8,'0').replace(/0+$/,'').padEnd(1,'0');
}
async function finishVaultSetup(action:'vaultSetup'|'vaultSetupResume',payload?:object){
  status(action==='vaultSetup'?'Checking Base ETH and the deployment fee…':'Checking Base confirmation…');
  const result=await send<{pending?:boolean;tx?:string;feeBlocked?:boolean;wallet?:string;balanceWei?:string;maximumWei?:string}>(action,payload);
  if(result.feeBlocked&&result.balanceWei&&result.maximumWei){
    const shortfall=(BigInt(result.maximumWei)-BigInt(result.balanceWei)).toString();
    status('This wallet has '+displayBaseEth(result.balanceWei)+' ETH on Base. The estimated fee cap'+
      (result.wallet==='MetaMask'?' for MetaMask':'')+' is '+displayBaseEth(result.maximumWei,true)+
      ' ETH. Add about '+displayBaseEth(shortfall,true)+' Base ETH and try again.');
    return;
  }
  if(result.pending){
    review.pendingVault=result.tx;
    showVaultConfirmation();
  }
}
async function authorize(method:'passkey'|'password'|'file-passkey'|'wallet'|'recovery-wallet'|'website-passkey',
    options:{addWallet?:boolean;addPasskey?:boolean;exportKit?:boolean;credential?:string;otherDevice?:boolean}={}){
  if(busy||checkingFile)return;
  busy=true;
  const controls=[submit,passkey,filePasskey,websitePasskey,wallet,recoveryWallet,addRecoveryWallet,addPasskey,remove,removeWallet,otherPasskey,
    find<HTMLButtonElement>('choose-backup'),find<HTMLButtonElement>('generate-key'),createRecoveryKit,swapWallet,swapVault];
  for(const button of controls)button.disabled=true;
  find('confirmRemoval').hidden=true;
  removal=undefined;
  let key:BrowserQuantumKey|undefined;
  try {
    if(submitted)return;
    const {walletKey}=review,owner=keyOwner();
    if(ordinaryApproval()){
      status('Confirm the token approval in your wallet.');
      await send('authorize');
      submitted=true;
      return;
    }
    const imported=method==='file-passkey'||method==='website-passkey'||method==='password'?await importFile.files?.[0]?.text():undefined;
    const password=secret.value;secret.value='';
    find('generated-key').textContent='';
    find('generated-note').hidden=true;
    const passwordBackup=fileMode==='password'||savedKeyMode(chain,owner,scheme())==='password';
    const attachPasskey=method==='password'&&protect.checked&&passwordBackup;
    const attachWallet=method==='password'&&protectWallet.checked&&passwordBackup&&Boolean(walletKey.publicKeyHash);
    const access={expectedPublicKeyHash:walletKey.publicKeyHash,rememberBackup:remember.checked,retainForRecovery:attachPasskey||attachWallet,
      websiteRpId:method==='website-passkey'?review.websiteRpId:undefined};
    status('Unlocking your quantum key…');
    if(method==='recovery-wallet')key=await useRecoveryWallet();
    else if(method==='passkey')key=await useReviewPasskey(owner,options.credential,!options.otherDevice);
    else if(method==='file-passkey'||method==='website-passkey'){
      if(!imported)throw Error('Choose your encrypted passkey backup first.');
      key=await usePasskey(chain,owner,false,imported,access,scheme());
    }
    else if(!imported&&!savedBackup(chain,owner,scheme()))
      key=await keyFromRecoveryCode(password.trim(),chain,owner,walletKey.publicKeyHash,scheme());
    else key=await unlockKey(chain,owner,password,imported,access,scheme());
    if(attachPasskey&&key.protectWithNewPasskey){
      status('Set up the passkey in your browser.');
      await key.protectWithNewPasskey(false,true,review.websiteRpId);
      shareNewPasskey();
    }
    if(attachWallet||options.addWallet){
      await useRecoveryWallet(key);
      addRecoveryWallet.hidden=true;
    }
    if(options.addPasskey){
      if(!key.protectWithNewPasskey)throw Error('Unlock an existing passkey before adding another.');
      status('Create the additional passkey in your browser.');
      await key.protectWithNewPasskey(true,true,review.websiteRpId);
      shareNewPasskey();
      showKeyOptions();
      status('Passkey added. Your existing recovery methods still work.');
      return;
    }
    if(vaultSetup()){
      const challenge=review.predictedVault?await send<Intent&{account:string}>('vaultChallenge',{publicKey:key.publicKey}):null;
      if(challenge&&challenge.account.toLowerCase()!==review.predictedVault?.toLowerCase())
        throw Error('The predicted Base vault address changed.');
      await finishVaultSetup('vaultSetup',{publicKey:key.publicKey,...(challenge?sign(key,challenge):{})});
      return;
    }
    if(keySettings()){
      if(options.exportKit){
        if(!key.recoveryKit)throw Error('Use a passkey that unlocks your registered key to create its recovery kit.');
        const kit=await key.recoveryKit();
        if(recoveryDownload.href.startsWith('blob:'))URL.revokeObjectURL(recoveryDownload.href);
        recoveryDownload.href=URL.createObjectURL(new Blob([kit.backup],{type:'application/json'}));
        find('recovery-kit-code').textContent=kit.code;
        find('recovery-kit').hidden=false;
        status('Recovery kit ready.');
        return;
      }
      if(review.walletKey.phase==='available'){
        const registration=await send<{digest?:string}>('registration',{publicKey:key.publicKey,
          keyMethod:method==='recovery-wallet'?'wallet-signature-v1':undefined});
        if(registration.digest){
          status('Confirm key registration in your wallet.');
          await send('confirmRegistration',sign(key,{digest:registration.digest}));
        }
        review.walletKey=await send<Review['walletKey']>('keyStatus');
        showKeyOptions();
        status('Quantum key registered for this Base wallet.');
      }else status('Your registered quantum key is ready.');
      return;
    }
    if(review.request.kind==='native-swap'){
      const intent=review.draft.intent;
      if(!intent.fundingDigest)throw Error('The vault funding authorization is missing.');
      status('Confirm the swap in your wallet.');
      await send('authorize',{proof:key.sign(intent.digest),fundingProof:key.sign(intent.fundingDigest)});
      submitted=true;
      return;
    }
    if(vault()||review.request.kind==='swap'){
      const message=review.request.kind==='vault-login'?'Signing the OpenSea request…':
        review.request.kind==='swap'?'Confirm the swap in your wallet.':'Confirm the vault transaction in your wallet.';
      status(message);
      const recipient=swapRecipient();
      const approval=review.swapRecipients?.[recipient]??review.draft.intent;
      await send('authorize',{...sign(key,approval),...(review.request.kind==='swap'?
        {recipient}:{})});
      if(review.request.kind==='vault-login')return;
      submitted=true;
      return;
    }
    let enrollment=review.gatorPilot?{}:await send<{registrationRequired?:boolean;intent?:Intent}>('enrollment');
    if(enrollment.registrationRequired){
      if(imported&&!remember.checked&&!savedBackup(chain,owner,scheme()))
        throw Error('Save this recovery file in the extension before registering a new key.');
      const registration=await send<{digest?:string}>('registration',{publicKey:key.publicKey,
        keyMethod:method==='recovery-wallet'?'wallet-signature-v1':undefined});
      if(registration.digest)await send('confirmRegistration',sign(key,{digest:registration.digest}));
      enrollment=await send('enrollment');
    }
    if(enrollment.registrationRequired)throw Error('Base key registration has yet to confirm.');
    if(enrollment.intent){
      status('Confirm quantum key activation in your wallet.');
      await send('activate',sign(key,enrollment.intent));
    }
    const draft=await send<Draft>('refresh');
    status(review.asset.kind==='ERC-721Q'||review.directAuthorization
      ?'Quantum signature ready. Confirm the Base transaction in your wallet.'
      :'Quantum signature ready. Continue in your wallet.');
    await send('authorize',sign(key,draft.intent));
    submitted=true;
  }catch(error){
    if(method==='passkey'&&error instanceof QuantumKeyMismatch){
      status('That passkey unlocks a different KeelQ key. Choose the passkey or recovery method originally set up for this wallet.');
    }else if(method==='passkey'&&(error as Error).name==='NotAllowedError'){
      recovery.open=true;
      status(options.otherDevice?'The passkey request ended. Use your KeelQ passkey or a recovery key or file.':
        'Chrome did not unlock a KeelQ passkey on this device. Use your recovery file to set one up, or choose another device.');
    }else status((error as Error).message);
  }
  finally{
    key?.destroy();
    busy=false;
    for(const button of controls)button.disabled=false;
    if(!submitted&&!ordinaryApproval()&&savedBackup(chain,keyOwner(),scheme())&&find('stored').hidden){
      const message=find('status').textContent??'';
      showKeyOptions();
      status(message);
    }
  }
}
function confirmRemoval(target:Exclude<typeof removal,undefined>){
  if(busy)return;
  removal=target;
  find('removal-note').textContent=target.kind==='passkey'
    ?'Remove this passkey from KeelQ on this browser? To delete the credential itself, use your passkey manager.'
    :target.kind==='wallet'?'Remove the encrypted recovery wallet copy from this browser? Keep another way to recover the key.'
    :'Keep a recovery kit so you can unlock this key again.';
  find('confirmRemoval').hidden=false;
  find('forgetKey').focus();
}
async function useRecoveryWallet(existing?:BrowserQuantumKey){
  const owner=keyOwner(),expected=review.walletKey.publicKeyHash;
  const {openRecoveryWallet}=await import('./extension-recovery-wallet');
  status('Connect your separate recovery wallet in MetaMask.');
  const session=await openRecoveryWallet(owner,chain);
  try{
    status('Confirm the private recovery message in MetaMask.');
    const signature=await session.sign();
    if(existing||hasWalletBackup(chain,owner,scheme())){
      const wrappingKey=await walletWrappingKey(chain,owner,session.account,signature);
      if(!existing)return unlockWalletBackup(chain,owner,wrappingKey,expected,scheme());
      if(!existing.protectWithWallet)throw Error('Unlock the original recovery file first.');
      status('Confirm once more to check that this wallet can recover your key.');
      const repeated=await session.sign();
      const first=await walletQuantumKey(chain,owner,session.account,signature);
      try{
        const second=await walletQuantumKey(chain,owner,session.account,repeated);
        try{if(first.publicKey!==second.publicKey)throw Error('This wallet cannot reproduce the recovery signature.');}
        finally{second.destroy();}
      }finally{first.destroy();}
      await existing.protectWithWallet(wrappingKey);
      return existing;
    }
    if(scheme()!==latticeScheme)throw Error('Set up this vault’s recovery wallet with its original recovery file.');
    const derived=await walletQuantumKey(chain,owner,session.account,signature,expected);
    try{
      if(!expected){
        status('Confirm once more to check that this wallet can recover your key.');
        const check=await walletQuantumKey(chain,owner,session.account,await session.sign());
        try{if(check.publicKey!==derived.publicKey)throw Error('This wallet cannot reproduce the recovery signature.');}
        finally{check.destroy();}
      }
      return derived;
    }catch(error){derived.destroy();throw error;}
  }finally{void session.close().catch(()=>{});}
}
cancel.onclick=()=>void send('cancel').catch(error=>status(error.message));
void load().then(()=>{
  const withPassword=()=>{if(!submit.hidden)void authorize('password');};
  form.onsubmit=event=>{event.preventDefault();withPassword();};
  passkey.onclick=()=>{
    if(savedKeyMode(chain,keyOwner(),scheme())!=='password'){
      void authorize('passkey');
      return;
    }
    recovery.open=true;
    status('Unlock your saved key to set up a passkey.');
    secret.focus();
  };
  filePasskey.onclick=()=>void authorize('file-passkey');
  websitePasskey.onclick=()=>void authorize('website-passkey');
  otherPasskey.onclick=()=>void authorize('passkey',{otherDevice:true});
  addRecoveryWallet.onclick=()=>void authorize('passkey',{addWallet:true});
  addPasskey.onclick=()=>void authorize('passkey',{addPasskey:true});
  createRecoveryKit.onclick=()=>void authorize('passkey',{exportKit:true});
  recoveryWallet.onclick=()=>{
    if(canCreate||review.walletKey.keyMethod==='wallet-signature-v1'||hasWalletBackup(chain,keyOwner(),scheme())){
      void authorize('recovery-wallet');
      return;
    }
    recovery.open=true;
    status('Import the original recovery file and select wallet recovery to add it to this key.');
    find('choose-backup').focus();
  };
  wallet.onclick=()=>{
    if(vaultSetup()&&(review.pendingVault||review.existingVault)){
      wallet.disabled=true;
      void finishVaultSetup('vaultSetupResume').catch(error=>status(error.message)).finally(()=>{wallet.disabled=false;});
      return;
    }
    void authorize('wallet');
  };
  find('generate-key').onclick=()=>{
    if(!canCreate||busy)return;
    const code=portableRecoveryCode();
    importFile.value='';
    fileMode=undefined;
    secret.value=code;
    find('generated-key').textContent=code;
    find('generated-note').hidden=false;
    showImportOptions();
  };
  find('choose-backup').onclick=()=>importFile.click();
  importFile.onchange=()=>void selectFile();
  secret.oninput=showImportOptions;
  remove.onclick=()=>confirmRemoval({kind:'backup'});
  removeWallet.onclick=()=>confirmRemoval({kind:'wallet'});
  find('keepKey').onclick=()=>{removal=undefined;find('confirmRemoval').hidden=true;};
  find('forgetKey').onclick=()=>{
    if(busy||!removal)return;
    const target=removal.kind;
    if(removal.kind==='passkey')removeSavedPasskey(chain,keyOwner(),removal.credential,scheme());
    else if(removal.kind==='wallet')removeWalletBackup(chain,keyOwner(),scheme());
    else removeSavedBackup(chain,keyOwner(),scheme());
    importFile.value='';
    fileMode=undefined;
    secret.value='';
    remember.checked=false;
    protect.checked=false;
    protectWallet.checked=false;
    showKeyOptions();
    status(target==='passkey'?'Passkey removed from KeelQ on this browser.':
      target==='wallet'?'Recovery wallet copy removed from this browser.':'Encrypted copy removed from this extension.');
  };
}).catch(error=>status(error.message));
