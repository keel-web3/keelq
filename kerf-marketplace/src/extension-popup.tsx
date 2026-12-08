import {render} from '@kerf-js/core/dom';
import {state} from '@kerf-js/core';
import {Button,Card,Checkbox,Heading,Select} from '@kerf-js/veneer';
import './extension-popup.css';
import {displayEth} from './extension-balance';

type Account={account:string;chain:number;walletId?:string;label?:string};
type Vaults={ethBalance?:string|null;nft:string|null;token:string|null;nftDefault:boolean;preferVault:boolean;unavailable:boolean;unified?:boolean;nativeSwap?:boolean;predicted?:string;previousVault?:string;upgradeAddress?:string};
type MigrationAsset={kind:'eth'}|{kind:'nft';collection:string;tokenId:string};
type Migration={source:string;destination:string;balance:string;complete:boolean;items:(Extract<MigrationAsset,{kind:'nft'}>&{title:string})[]};
type Status={site:string|null;siteChain?:number|null;tokenSurface:boolean;supported:boolean;requiresRefresh?:boolean;accounts:Account[]};
type Reply<T>={result?:T;error?:{message:string}};
const extension=(globalThis as unknown as {chrome:{runtime:{sendMessage(message:object):Promise<Reply<unknown>>}}}).chrome;
const info=state<Status|null>(null),selected=state(''),busy=state(false),message=state('');
const vaults=state<Vaults|null>(null), vaultError=state('');
const settingsOpen=state(false),migration=state<Migration|null>(null);
let vaultRead=0;
const selectionKey=(account:Account)=>account.walletId??account.account;
const selectedWallet=()=>info.value?.accounts.find(account=>selectionKey(account)===selected.value);
const current=()=>{const wallet=selectedWallet();return wallet?.chain===8453?wallet:undefined;};
const short=(account:string)=>account.slice(0,6)+'…'+account.slice(-4);
async function send<T>(action:string,payload?:object){
  const reply=await extension.runtime.sendMessage({action,payload}) as Reply<T>;
  if(reply.error)throw Error(reply.error.message);
  return reply.result as T;
}
async function run(action:()=>Promise<void>){
  if(busy.value)return;
  busy.value=true;
  message.value='';
  try{await action();}
  catch(error){message.value=(error as Error).message;}
  finally{busy.value=false;}
}
async function readStatus(){
  const next=await send<Status>('toolbar-status');
  const preferred=next.accounts.filter(account=>account.chain===8453);
  if(!next.accounts.some(account=>selectionKey(account)===selected.value))
    selected.value=next.accounts.length===1?selectionKey(next.accounts[0]):preferred.length===1?selectionKey(preferred[0]):'';
  info.value=next;
  void readVaults();
}
async function readVaults(){
  const request=++vaultRead;
  const wallet=current();
  vaults.value=null;
  migration.value=null;
  vaultError.value='';
  if(!wallet)return;
  try{
    const result=await send<Vaults>('toolbar-vaults',{account:wallet.account,walletId:wallet.walletId});
    if(request===vaultRead)vaults.value=result;
  }catch{
    if(request===vaultRead)vaultError.value='Vaults are unavailable. Refresh to try again.';
  }
}
function vaultAction(action:'toolbar-link-vault'|'toolbar-view-vault',kind?:'nft'|'token'){
  return run(async()=>{
    const target=current();
    if(!target)return;
    await send(action,{account:target.account,walletId:target.walletId,kind});
    window.close();
  });
}
async function saveVaultPreference(action:'toolbar-nft-default'|'toolbar-swap-source',enabled:boolean){
  const target=current();
  if(!target||busy.value)return;
  await run(async()=>{
    await send(action,{account:target.account,walletId:target.walletId,enabled});
    const state=vaults.value;
    if(state)vaults.value={...state,[action==='toolbar-nft-default'?'nftDefault':'preferVault']:enabled};
    message.value=action==='toolbar-swap-source'?
      (enabled?'Vault connected for swaps.':'Vault disconnected from swaps.'):'Vault preference saved.';
  });
}
async function setNftPreference(event:Event){
  const input=event.currentTarget as HTMLInputElement;
  await saveVaultPreference('toolbar-nft-default',input.checked);
  input.checked=vaults.value?.nftDefault===true;
}
function reviewVault(action:'toolbar-vault-setup'|'toolbar-vault-move',asset?:MigrationAsset){
  return run(async()=>{
    const target=current();
    if(!target)return;
    await send(action,{account:target.account,walletId:target.walletId,asset});
    window.close();
  });
}
function showMigration(){
  return run(async()=>{
    const target=current();
    if(!target)return;
    const result=await send<Migration>('toolbar-migration-inventory',{account:target.account,walletId:target.walletId});
    if(current()?.account===target.account)migration.value=result;
  });
}
function vaultPanel({site,tokenSurface}:Status){
  const addresses=vaults.value;
  if(vaultError.value)return <p role="status">{vaultError.value}</p>;
  if(!addresses)return <p role="status">Checking your Base vault…</p>;
  const tokenAvailable=(site==='Uniswap'||tokenSurface&&addresses.nativeSwap)&&Boolean(addresses.token);
  const address=tokenSurface?(tokenAvailable?addresses.token:null):addresses.nft;
  const vaultLabel=tokenSurface?'Token vault':'Quantum vault';
  return <>
    {address?<section class="toolbar-vault" aria-label={vaultLabel}>
      <strong>{vaultLabel}</strong>
      <p class="vault-address">{address}</p>
      {addresses.ethBalance!=null&&<p>Vault balance · {displayEth(addresses.ethBalance)} ETH</p>}
      <div class="toolbar-vault-actions">
        <Button size="sm" emphasis="soft" onClick={()=>void run(async()=>{
          await navigator.clipboard.writeText(address);
          message.value='Base vault address copied.';
        })}>Copy address</Button>
        <Button size="sm" emphasis="outline" onClick={()=>void vaultAction('toolbar-view-vault',tokenSurface?'token':'nft')}>View vault</Button>
      </div>
      {site==='OpenSea'&&!tokenSurface&&
        <Button full emphasis="soft" onClick={()=>void vaultAction('toolbar-link-vault')}>Link vault to OpenSea</Button>}
      {!tokenSurface&&site==='OpenSea'&&<Checkbox checked={addresses.nftDefault} disabled={busy.value}
        onChange={event=>void setNftPreference(event)}>Receive supported NFT purchases in my vault</Checkbox>}
    </section>:addresses.predicted?<section class="toolbar-vault" aria-label="Predicted Base vault">
      <strong>Your Base vault address</strong>
      <p class="vault-address">{addresses.predicted}</p>
      <p>You can receive assets here before setup. Finish setup to use them.</p>
      <Button size="sm" emphasis="soft" onClick={()=>void run(async()=>{
        await navigator.clipboard.writeText(addresses.predicted!);
        message.value='Base vault address copied.';
      })}>Copy address</Button>
    </section>:<p>{addresses.unavailable?'Vault verification is temporarily unavailable.':tokenSurface?'No compatible token vault for swaps on this site.':'No quantum vault found for this Base wallet.'}</p>}
    {addresses.nft&&!addresses.unified&&addresses.upgradeAddress&&tokenSurface&&
      <Button full tone="accent" onClick={()=>{settingsOpen.value=true;}}>Fix vault in Settings</Button>}
    {tokenAvailable&&<section class="toolbar-vault" aria-label="Token swap settings">
      <strong>Token swap settings</strong>
      <Button full tone="accent" emphasis={addresses.preferVault?'soft':'solid'} disabled={busy.value}
        onClick={()=>void saveVaultPreference('toolbar-swap-source',!addresses.preferVault)}>
        {addresses.preferVault?'Disconnect vault':'Connect vault'}
      </Button>
      <p>Supported swaps from the vault return proceeds to the vault.</p>
    </section>}
  </>;
}
function open(destination:'keelq'|'opensea'|'uniswap'){
  return run(async()=>{await send('toolbar-open',{destination});window.close();});
}
function keySettings(){
  return run(async()=>{
    const target=current();
    if(!target)return;
    await send('toolbar-keys',{account:target.account,walletId:target.walletId});
    window.close();
  });
}
function vaultSettings({site,tokenSurface}:Status){
  const addresses=vaults.value;
  const assets=migration.value;
  if(vaultError.value)return <p role="status">{vaultError.value}</p>;
  if(!addresses)return <p role="status">Checking your Base vault…</p>;
  const canUpgrade=Boolean(addresses.nft&&!addresses.unified&&addresses.upgradeAddress);
  const canMove=Boolean(addresses.unified&&addresses.previousVault&&addresses.previousVault!==addresses.nft);
  return <>
    <section class="toolbar-vault" aria-label="Vault settings">
      <Heading level={2}>Base vault</Heading>
      {addresses.nft&&<p class="vault-address">{addresses.nft}</p>}
      {addresses.ethBalance!=null&&<p>Vault balance · {displayEth(addresses.ethBalance)} ETH</p>}
      {canUpgrade&&<>
        <p>Your current vault supports NFTs. Upgrade to use token swaps and then move assets from the old address.</p>
        <Button full tone="accent" disabled={busy.value}
          onClick={()=>void reviewVault('toolbar-vault-setup')}>Upgrade vault</Button>
      </>}
      {!addresses.nft&&!addresses.unavailable&&<>
        {addresses.predicted&&<p class="vault-address">{addresses.predicted}</p>}
        <Button full tone="accent" disabled={busy.value}
          onClick={()=>void reviewVault('toolbar-vault-setup')}>Set up vault</Button>
      </>}
      {canMove&&<>
        <p>Old vault <span class="vault-address">{addresses.previousVault}</span></p>
        {!assets&&<Button full emphasis="soft" disabled={busy.value} onClick={()=>void showMigration()}>Move assets</Button>}
        {assets&&<>
          <p>Choose an asset to review. The new vault receives each confirmed transfer.</p>
          <Button size="sm" emphasis="outline" disabled={busy.value} onClick={()=>void showMigration()}>Refresh assets</Button>
          {BigInt(assets.balance)>0n&&<Button full emphasis="soft" disabled={busy.value}
            onClick={()=>void reviewVault('toolbar-vault-move',{kind:'eth'})}>Move {displayEth(assets.balance)} ETH</Button>}
          {assets.items.map(item=><Button key={item.collection+':'+item.tokenId} full emphasis="soft" disabled={busy.value}
            onClick={()=>void reviewVault('toolbar-vault-move',{kind:'nft',collection:item.collection,tokenId:item.tokenId})}>
            Move {item.title||'NFT #'+item.tokenId}
          </Button>)}
          {assets.items.length===0&&BigInt(assets.balance)===0n&&<p>{assets.complete?'No transferable assets found.':'Inventory is incomplete. Refresh to check again.'}</p>}
        </>}
      </>}
    </section>
    <section class="toolbar-vault" aria-label="Receiving preferences">
      <Heading level={2}>Receiving</Heading>
      {addresses.nft&&<Checkbox checked={addresses.nftDefault} disabled={busy.value}
        onChange={event=>void setNftPreference(event)}>Receive supported NFT purchases in my vault</Checkbox>}
      {!addresses.nft&&!addresses.token&&<p>Set up a Base vault to choose your receiving options.</p>}
    </section>
    <section class="toolbar-vault" aria-label="Marketplace settings">
      <Heading level={2}>Marketplace connections</Heading>
      {addresses.token&&<Button full emphasis="soft" disabled={busy.value}
        onClick={()=>void saveVaultPreference('toolbar-swap-source',!addresses.preferVault)}>
        {addresses.preferVault?'Disconnect vault from swaps':'Connect vault for swaps'}
      </Button>}
      {site==='OpenSea'&&addresses.nft&&<Button full emphasis="soft" disabled={busy.value}
        onClick={()=>void vaultAction('toolbar-link-vault')}>Link vault to OpenSea</Button>}
      {site!=='OpenSea'&&addresses.nft&&<p>Open the toolbar on OpenSea to link this vault to your profile.</p>}
      {!addresses.token&&site==='OpenSea'&&tokenSurface&&<p>Set up a swap-capable vault to connect it for swaps.</p>}
    </section>
    <section class="toolbar-vault" aria-label="Quantum key settings">
      <Heading level={2}>Quantum key</Heading>
      <Button full emphasis="soft" disabled={busy.value} onClick={()=>void keySettings()}>Manage quantum key</Button>
    </section>
  </>;
}
const networkNames:Record<number,string>={1:'Ethereum',8453:'Base',42161:'Arbitrum',10:'Optimism',137:'Polygon',130:'Unichain'};
function networkSettings(status:Status){
  const wallet=selectedWallet();
  const detected=status.siteChain;
  const options=[{value:'8453',label:'Base'},{value:'1',label:'Ethereum'}];
  if(wallet&&wallet.chain!==1&&wallet.chain!==8453)
    options.unshift({value:String(wallet.chain),label:networkNames[wallet.chain]??'Current network'});
  return <section class="toolbar-network" aria-label="Wallet network settings">
    {detected&&<p>{status.site} is using {networkNames[detected]??'chain '+detected}.</p>}
    {wallet&&<Select label="Wallet network" value={String(wallet.chain)} options={options}
      onValueChange={value=>{if(value===String(wallet.chain))return;void run(async()=>{
        await send('toolbar-switch-chain',{chain:Number(value),account:wallet.account,walletId:wallet.walletId});
        await readStatus();
        message.value='Wallet switched to '+networkNames[Number(value)]+'.';
      });}} />}
  </section>;
}
function walletPanel(status:Status|null){
  if(!status)return <p>Checking this tab…</p>;
  if(status.requiresRefresh)return <>
    <p>This tab needs a refresh to load the updated extension.</p>
    <Button full tone="accent" onClick={()=>void run(async()=>{
      await send('toolbar-reload');
      window.close();
    })}>Refresh {status.site}</Button>
  </>;
  if(!status.supported)return <p>Open Uniswap or OpenSea to use KeelQ in your wallet flow.</p>;
  if(!status.accounts.length)return <p>Connect your wallet on {status.site}, then reopen this panel.</p>;
  const options=status.accounts.map(account=>({value:selectionKey(account),
    label:(account.label?account.label+' · ':'')+short(account.account)}));
  return <>
    {options.length>1&&<Select label="Wallet" placeholder="Choose a wallet" value={selected.value}
      options={options}
      onValueChange={account=>{selected.value=account;void readVaults();}} />}
    {settingsOpen.value&&networkSettings(status)}
    {selectedWallet()&&!current()&&<>
      <p>Switch your wallet to Base to manage your quantum key here.</p>
      {!settingsOpen.value&&<Button full emphasis="soft" onClick={()=>{settingsOpen.value=true;}}>Network settings</Button>}
    </>}
    {current()&&<>
      {options.length===1&&<p>Base wallet {short(current()!.account)}</p>}
      {settingsOpen.value?vaultSettings(status):<>
        <Button full tone="accent" onClick={()=>void keySettings()}>Manage quantum key</Button>
        {vaultPanel(status)}
      </>}
    </>}
  </>;
}
function Popup(){
  return <main class="toolbar" aria-labelledby="toolbar-title">
    <header>
      <img src="icon-32.png" width="26" height="26" alt="" />
      <Heading level={1} id="toolbar-title">KeelQ</Heading>
      <div class="toolbar-header-actions">
        <Button size="sm" emphasis="ghost" onClick={()=>{settingsOpen.value=!settingsOpen.value;}}>
          {settingsOpen.value?'Back':'Settings'}
        </Button>
        <Button size="sm" emphasis="ghost" onClick={()=>void run(readStatus)}>Refresh</Button>
      </div>
    </header>
    <Card role="region" class="toolbar-context" aria-label="Current tab">
      <strong>{settingsOpen.value?'Settings':info.value?.supported?info.value.site:'Wallet and settings'}</strong>
      {walletPanel(info.value)}
    </Card>
    {!settingsOpen.value&&<nav aria-label="Open an app">
      <Button full emphasis="soft" onClick={()=>void open('keelq')}>Open KeelQ account</Button>
      <Button full emphasis="outline" onClick={()=>void open('opensea')}>OpenSea</Button>
      <Button full emphasis="outline" onClick={()=>void open('uniswap')}>Uniswap</Button>
    </nav>}
    <output role="status" aria-live="polite">{message.value}</output>
  </main>;
}
render(Popup,document.getElementById('root')!);
void run(readStatus);
