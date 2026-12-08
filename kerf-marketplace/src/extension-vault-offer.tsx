import {render} from '@kerf-js/core/dom';
import {state} from '@kerf-js/core';
import {Button,Card,Checkbox,Heading} from '@kerf-js/veneer';
import './extension-vault-offer.css';

type Offer={site:'OpenSea'|'Uniswap';vault:string|null;predicted?:string;surface:'holdings'|'settings'|'swap'|'page';inline:boolean;tokenVault?:string;unified?:boolean;nativeSwap?:boolean;preferVault?:boolean;receiveNft?:boolean};
type VaultHoldings={total:number;complete:boolean;items:{collection:string;tokenId:string;title:string}[]};
type Action='vault-offer-dismiss'|'vault-offer-import'|'vault-offer-setup'|'vault-source-on'|'vault-source-off'|'vault-nft-on'|'vault-nft-off';

export function mountVaultOffer(mount:HTMLElement,offer:Offer,send:(action:Action)=>Promise<void>,readHoldings:()=>Promise<VaultHoldings>){
  const pending=state(false),notice=state(''),linked=state(false);
  const receiveNft=state(offer.receiveNft===true),preferVault=state(offer.preferVault===true);
  const holdings=state<VaultHoldings|null>(null),holdingsError=state(false);
  const showHoldings=offer.surface==='holdings'&&offer.inline&&Boolean(offer.vault);
  const onSwap=offer.surface==='swap';
  const showSwap=onSwap&&(offer.site==='Uniswap'||offer.nativeSwap)&&Boolean(offer.tokenVault);
  const receiveAddress=(onSwap?(showSwap?offer.tokenVault:null):offer.vault)??offer.predicted;
  const hasActiveVault=Boolean(offer.vault||showSwap);
  const hasVaultPanel=Boolean(hasActiveVault||receiveAddress);
  async function savePreference(mode:'source'|'nft',enabled:boolean){
    if(pending.value)return;
    pending.value=true;
    notice.value='';
    try{
      await send(('vault-'+mode+(enabled?'-on':'-off')) as Action);
      const preference=mode==='nft'?receiveNft:preferVault;
      preference.value=enabled;
      notice.value=mode==='source'?(enabled?'Vault connected for swaps.':'Vault disconnected from swaps.'):
        enabled?'Vault preference enabled.':'Vault preference disabled.';
    }catch(error){notice.value=(error as Error).message;}
    finally{pending.value=false;}
  }
  async function setNftPreference(event:Event){
    const input=event.currentTarget as HTMLInputElement;
    if(event.isTrusted)await savePreference('nft',input.checked);
    input.checked=receiveNft.value;
  }
  let refreshing=false;
  async function refresh(){
    if(!showHoldings||refreshing)return;
    refreshing=true;
    try{holdings.value=await readHoldings();holdingsError.value=false;}
    catch{holdingsError.value=true;}
    finally{refreshing=false;}
  }
  const listener=new AbortController();
  async function choose(event:MouseEvent,action:Action){
    if(!event.isTrusted||pending.value)return;
    pending.value=true;
    notice.value='';
    try{await send(action);}
    catch(error){notice.value=(error as Error).message;}
    finally{pending.value=false;}
  }
  function bindClick(button:HTMLButtonElement|null,handler:(event:MouseEvent)=>void){
    button?.addEventListener('click',handler,{signal:listener.signal});
  }
  function bindButton(button:HTMLButtonElement|null,action:Action){
    bindClick(button,event=>void choose(event,action));
  }
  function Holdings(){
    return <section aria-label="Vault NFTs" class="vault-holdings">
      {holdings.value?.items.length?<ul>
        {holdings.value.items.map(item=><li key={item.collection+':'+item.tokenId}>
          <a href={'/item/base/'+encodeURIComponent(item.collection)+'/'+encodeURIComponent(item.tokenId)}>{item.title}</a>
        </li>)}
      </ul>:<p>{holdingsError.value?'Vault NFTs are temporarily unavailable.':
        !holdings.value?'Checking vault NFTs…':
        holdings.value.complete?'No NFTs in this vault yet.':'No verified vault NFTs found yet.'}</p>}
      <a href={'/'+offer.vault?.toLowerCase()}>View vault on OpenSea</a>
    </section>;
  }
  function OfferCard(){
    return <Card role="region" class="vault-offer" aria-labelledby="vault-offer-title">
      <p class="brand">KeelQ</p>
      <Heading level={1} id="vault-offer-title">{onSwap&&hasActiveVault?'Token vault':showHoldings?'Your quantum vault':offer.vault?'Import quantum vault?':'Set up a quantum vault'}</Heading>
      <p>{showHoldings?(linked.value?'Linked to OpenSea':'Paired on Base. Sign to link it to your OpenSea profile.'):
        !hasActiveVault?(offer.predicted?'You can receive assets at this Base address now. Set up the vault to use them.':'Create a Base vault with your connected wallet.'):onSwap?(showSwap?'Use your Base token vault for supported '+offer.site+' swaps.':'This Base vault supports NFTs only. Connect the wallet that owns a swap-capable vault.') :
        'Link your Base vault to your OpenSea profile.'}</p>
      {receiveAddress&&<div class="vault-address-row">
        <a class="address" href={'https://basescan.org/address/'+receiveAddress} aria-label="View vault on BaseScan">
          Base · {receiveAddress.slice(0,8)}…{receiveAddress.slice(-4)}
        </a>
        <Button size="sm" emphasis="soft" onClick={async (event:MouseEvent)=>{
          if(!event.isTrusted)return;
          try{await navigator.clipboard.writeText(receiveAddress);notice.value='Base vault address copied.';}
          catch{notice.value='Use the BaseScan link to copy the full vault address.';}
        }}>Copy address</Button>
      </div>}
      {offer.site==='OpenSea'&&!onSwap&&offer.vault&&offer.inline&&<section class="vault-swap-preferences" aria-label="NFT purchase settings">
        <Checkbox checked={receiveNft.value} disabled={pending.value}
          onChange={event=>void setNftPreference(event)}>Receive supported OpenSea NFT buys in this vault</Checkbox>
      </section>}
      {(!onSwap||!hasActiveVault)&&<div class="actions">
        {!offer.inline&&<Button disabled={pending.value} emphasis="ghost" ref={button=>bindButton(button,'vault-offer-dismiss')}>Not now</Button>}
        {!linked.value&&<Button disabled={pending.value} tone="accent" ref={button=>bindButton(button,offer.vault?'vault-offer-import':'vault-offer-setup')}>
          {!offer.vault?'Set up vault':offer.site==='OpenSea'?'Link vault':'Use vault'}
        </Button>}
      </div>}
      {showSwap&&<section class="vault-swap-preferences" aria-label="Token swap settings">
        <Button emphasis={preferVault.value?'soft':'solid'} tone="accent" disabled={pending.value}
          onClick={(event:MouseEvent)=>{if(event.isTrusted)void savePreference('source',!preferVault.value);}}>
          {preferVault.value?'Disconnect vault':'Connect vault'}
        </Button>
        <p>Supported swaps from the vault return proceeds to the vault.</p>
      </section>}
      {showHoldings&&<Holdings/>}
      <output aria-live="polite">{notice.value}</output>
    </Card>;
  }
  function HoldingsControl(){
    let panel:HTMLElement;
    function open(event:MouseEvent){
      if(!event.isTrusted||pending.value)return;
      if(!hasVaultPanel){void choose(event,'vault-offer-setup');return;}
      const bounds=(event.currentTarget as HTMLElement).getBoundingClientRect();
      panel.style.setProperty('--vault-top',Math.min(bounds.bottom+8,window.innerHeight-140)+'px');
      panel.style.setProperty('--vault-left',Math.max(12,Math.min(bounds.left,window.innerWidth-344))+'px');
      void refresh();
    }
    return <div class="keelq-holdings-control">
      <button type="button" disabled={pending.value}
        aria-haspopup={hasVaultPanel?'dialog':undefined} aria-controls={hasVaultPanel?'keelq-holdings-popover':undefined}
        popovertarget={hasVaultPanel?'keelq-holdings-popover':undefined}
        ref={button=>bindClick(button,open)}>{showSwap&&preferVault.value?'Vault connected':hasActiveVault?'Quantum vault':offer.predicted?'Vault address':'Set up vault'}</button>
      {hasVaultPanel&&<section id="keelq-holdings-popover" popover="auto" role="dialog" aria-label="KeelQ quantum vault"
        ref={element=>{if(element)panel=element;}}>
        <OfferCard/>
      </section>}
      {!offer.vault&&<output aria-live="polite">{notice.value}</output>}
    </div>;
  }
  const dispose=render(offer.inline?HoldingsControl:OfferCard,mount);
  return {refresh,setLinked:(value:boolean)=>{linked.value=value;},dispose:()=>{listener.abort();dispose();}};
}
