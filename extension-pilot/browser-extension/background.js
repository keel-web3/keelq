const market='https://opensea.io', uniswap='https://app.uniswap.org', apiOrigin='http://localhost:5179';
const active=new Map(), steps=new Map();
const settingsOpens=new Map();
const vaultOfferWorking=new Set(), vaultSetupWorking=new Set();
const setupKey=account=>preferenceKey('vault-setup:OpenSea',account);
const offerKey=tab=>'keelq:vault-offer:'+tab;
const getVaultOffer=async tab=>(await chrome.storage.session.get(offerKey(tab)))[offerKey(tab)];
const fail=(message,code=4100)=>Object.assign(Error(message),{code});
const uuid=/^[a-f0-9-]{36}$/i;
const reviewPage=chrome.runtime.getURL('review.html');
const popupPage=chrome.runtime.getURL('popup.html');
const hexHash=/^0x[0-9a-f]{64}$/i;
const walletAddress=/^0x[0-9a-f]{40}$/i;
const preferenceKey=(key,account)=>'keelq:'+key+':8453:'+account.toLowerCase();
const sourcePreference=account=>preferenceKey('swap:source-vault',account);
const nftPreference=account=>preferenceKey('nft:receive-wallet',account);
const enabledPreference=async key=>(await chrome.storage.local.get(key))[key]===true;
async function swapPreferences(account){
  return {account:account.toLowerCase(),source:await enabledPreference(sourcePreference(account))};
}
const vaultSummary=async payer=>{
  const result=await api('extension-vault-summary',{payer});
  const nft=walletAddress.test(result?.nft)?result.nft:null;
  const token=walletAddress.test(result?.token)?result.token:null;
  return {nft,token,unified:result?.unified===true&&Boolean(nft)&&nft.toLowerCase()===token?.toLowerCase(),
    nativeSwap:result?.nativeSwap===true,
    ethBalance:typeof result?.ethBalance==='string'&&/^\d{1,78}$/.test(result.ethBalance)?result.ethBalance:null,
    previousVault:walletAddress.test(result?.previousVault)?result.previousVault:null,
    upgradeAddress:walletAddress.test(result?.upgradeAddress)?result.upgradeAddress:null,
    predicted:!nft&&walletAddress.test(result?.predicted)?result.predicted:null,unavailable:result?.unavailable===true};
};
const sendToPage=(job,message)=>chrome.tabs.sendMessage(job.tab,message,{documentId:job.documentId});
async function walletKey(account){
  const query=new URLSearchParams({chain:'base',wallet:account});
  const response=await fetch(apiOrigin+'/api/wallet-key?'+query,{signal:AbortSignal.timeout(6000)});
  if(!response.ok)throw fail('KeelQ could not read the wallet’s key status.');
  return response.json();
}
function marketChain(site,url,hint){
  if(!url)return null;
  if(site==='Uniswap'&&Number.isSafeInteger(hint))return hint;
  const marketAsset=site==='OpenSea'?url.pathname.match(/^\/(?:item|assets|tokens)\/([^/]+)/)?.[1]:null;
  const slug=site==='OpenSea'?(marketAsset??url.searchParams.get('fromChain')??url.searchParams.get('chain')):
    site==='Uniswap'?url.searchParams.get('chain'):null;
  const chains={base:8453,ethereum:1,mainnet:1,arbitrum:42161,optimism:10,polygon:137,unichain:130};
  return Object.hasOwn(chains,slug)?chains[slug]:null;
}
async function toolbarStatus(){
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  const url=tab?.url?new URL(tab.url):null;
  const origin=url?.origin;
  const site=origin===market?'OpenSea':origin===uniswap?'Uniswap':origin===apiOrigin?'KeelQ':null;
  const base={tab:tab?.id,site,siteChain:marketChain(site,url),tokenSurface:site==='Uniswap'||site==='OpenSea'&&url.pathname==='/swap',supported:origin===market||origin===uniswap,accounts:[]};
  if(!base.supported||tab?.id===undefined)return base;
  try{
    const reply=await chrome.tabs.sendMessage(tab.id,{action:'settingsWallet',method:'accounts'},{frameId:0});
    if(!Array.isArray(reply?.result))return {...base,requiresRefresh:true};
    const accounts=reply.result.filter(item=>walletAddress.test(item?.account)&&Number.isSafeInteger(item.chain)).slice(0,8);
    return {...base,siteChain:marketChain(site,url,reply.siteChain),accounts};
  }catch{return {...base,requiresRefresh:true};}
}
async function toolbar(action,payload){
  if(action==='toolbar-open'){
    const destinations={keelq:apiOrigin+'/#connect-wallet',opensea:market,uniswap:uniswap+'/swap'};
    if(!Object.hasOwn(destinations,payload?.destination))throw fail('Choose a KeelQ destination.');
    await chrome.tabs.create({url:destinations[payload.destination]});
    return true;
  }
  const info=await toolbarStatus();
  if(action==='toolbar-status')return info;
  if(action==='toolbar-reload'&&info.supported&&info.requiresRefresh){
    await chrome.tabs.reload(info.tab);
    return true;
  }
  if(action==='toolbar-switch-chain'){
    const destination=payload?.chain;
    if(![1,8453].includes(destination)||!info.supported)throw fail('Choose Ethereum or Base.');
    const matches=info.accounts.filter(account=>account.account.toLowerCase()===payload?.account?.toLowerCase()&&account.walletId===payload?.walletId);
    if(matches.length!==1)throw fail('Choose a connected wallet first.');
    const [{result}={}]=await chrome.scripting.executeScript({
      target:{tabId:info.tab,frameIds:[0]},world:'MAIN',args:[matches[0],destination],
      func:async(checked,chain)=>{
        try{
          const wallets=window[Symbol.for('keelq:injected-wallets')];
          const [match]= (await wallets.connected()).filter(({entry,account})=>entry.id===checked.walletId&&account===checked.account.toLowerCase());
          if(!match)throw Error('The connected wallet changed.');
          if(!(await match.entry.request({method:'eth_accounts'}))?.some(account=>account.toLowerCase()===match.account))
            throw Error('The connected wallet changed.');
          await match.entry.request({method:'wallet_switchEthereumChain',params:[{chainId:'0x'+chain.toString(16)}]});
          if(Number(BigInt(await match.entry.request({method:'eth_chainId'})))!==chain)throw Error('The wallet did not switch networks.');
          return {ok:true};
        }catch(error){return {error:error.message,code:error.code};}
      },
    });
    if(!result?.ok)throw fail(result?.error??'The wallet could not switch networks.',result?.code);
    return true;
  }
  const selected=typeof payload?.account==='string'?payload.account.toLowerCase():null;
  const candidates=info.accounts.filter(item=>item.chain===8453&&item.account.toLowerCase()===selected&&
    (!payload?.walletId||item.walletId===payload.walletId));
  if(candidates.length!==1)throw fail('Choose the connected Base wallet you want to use.');
  const {account,walletId}=candidates[0];
  if(action==='toolbar-vaults'){
    const [vaults,nftInWallet,preferVault]=await Promise.all([
      vaultSummary(account),enabledPreference(nftPreference(account)),enabledPreference(sourcePreference(account)),
    ]);
    return {...vaults,nftDefault:!nftInWallet,preferVault};
  }
  if(['toolbar-nft-default','toolbar-swap-source'].includes(action)&&typeof payload.enabled==='boolean'){
    const key=action==='toolbar-nft-default'?nftPreference(account):sourcePreference(account);
    const stored=action==='toolbar-nft-default'?!payload.enabled:payload.enabled;
    await (stored?chrome.storage.local.set({[key]:true}):chrome.storage.local.remove(key));
    if(action!=='toolbar-nft-default'){
      await chrome.tabs.sendMessage(info.tab,{action:'swapSourceChanged',...await swapPreferences(account)},{frameId:0}).catch(()=>{});
    }
    return true;
  }
  if(action==='toolbar-link-vault'){
    if(info.site!=='OpenSea'||!(await vaultSummary(account)).nft)throw fail('Open OpenSea with the Base wallet paired to your NFT vault.');
    const reply=await chrome.tabs.sendMessage(info.tab,{action:'linkVault',account},{frameId:0});
    if(reply?.result!==true)throw fail('Refresh OpenSea to start native vault linking.');
    return true;
  }
  if(action==='toolbar-view-vault'){
    const kind=payload?.kind;
    if(!['nft','token'].includes(kind))throw fail('Choose a vault.');
    const address=(await vaultSummary(account))[kind];
    if(!address)throw fail('KeelQ could not verify this vault on Base.');
    await chrome.tabs.update(info.tab,{url:(kind==='nft'?market+'/':'https://basescan.org/address/')+address});
    return true;
  }
  if(action==='toolbar-migration-inventory')return api('extension-vault-migrate-inventory',{payer:account});
  if(['toolbar-keys','toolbar-vault-setup','toolbar-vault-move'].includes(action)){
    const id=crypto.randomUUID();
    let job={kind:'key-settings',account,walletId};
    if(action==='toolbar-vault-setup'){
      const vaults=await vaultSummary(account);
      if(vaults.unavailable||vaults.nft&&!vaults.upgradeAddress||vaults.unified)throw fail('This wallet already has a configured vault.');
      const source=vaults.nft&&vaults.previousVault&&vaults.upgradeAddress?vaults.previousVault:null;
      job={...job,kind:'setup-vault',source,surface:info.tokenSurface?'swap':'settings'};
    }else if(action==='toolbar-vault-move'){
      const asset=payload?.asset;
      if(!asset||asset.kind!=='eth'&&!(asset.kind==='nft'&&walletAddress.test(asset.collection)&&/^\d{1,78}$/.test(asset.tokenId)))
        throw fail('Choose an asset from your previous vault.');
      job={...job,kind:'vault-migrate',asset};
    }
    settingsOpens.set(info.tab,{id,account,job});
    try{
      const reply=await chrome.tabs.sendMessage(info.tab,{action:'beginKeySettings',id,account},{frameId:0});
      if(reply?.error||reply?.result!==true)throw fail(reply?.error?.message??'Refresh the page to open KeelQ settings.');
      return true;
    }finally{settingsOpens.delete(info.tab);}
  }
  throw fail('Unsupported KeelQ toolbar action.');
}
async function api(path,body){
  const response=await fetch(apiOrigin+'/api/'+path,{method:'POST',headers:{
    'Content-Type':'application/json','X-KeelQ-Extension':'1',
  },body:JSON.stringify(body),signal:AbortSignal.timeout(35000)}).catch(()=>{
    throw Object.assign(fail('KeelQ could not reach '+apiOrigin+'. Check that the service is running and try again.'),{retryable:true});
  });
  const result=await response.json();
  if(!response.ok)throw Object.assign(fail(result.error??'KeelQ could not verify the authorization.'),
    {httpStatus:response.status,retryable:response.status===425||response.status>=500});
  return result;
}
async function finish(job,error,result){
  if(active.get(job.tab)!==job)return;
  active.delete(job.tab);
  clearTimeout(job.timer);
  for(const [id,step] of steps)if(step.job===job){steps.delete(id);step.reject(fail('Review closed.',4001));}
  await sendToPage(job,{action:'hideReview',ticket:job.ticket}).catch(()=>{});
  if(error)job.reject(error);else job.resolve(result);
}
function walletStep(job,method,params){
  if(active.get(job.tab)!==job)throw fail('Review expired.');
  return new Promise((resolve,reject)=>{
    const id=crypto.randomUUID();
    steps.set(id,{job,resolve,reject});
    sendToPage(job,{action:'walletStep',id,request:job.request,ticket:job.ticket,method,params})
      .catch(error=>{steps.delete(id);reject(error);});
  });
}
const confirmationNotice=(job,state,message)=>sendToPage(job,{action:'confirmationNotice',ticket:job.ticket,
  state,kind:job.payload.kind,hash:job.hash,message}).catch(()=>{});
async function trackConfirmation(job,vault){
  const native=job.payload.kind==='native-swap';
  const swap=job.payload.kind==='swap'||native;
  clearTimeout(job.timer);
  const deadline=Date.now()+90000;
  await confirmationNotice(job,'pending');
  while(active.get(job.tab)===job&&Date.now()<deadline){
    try{
      const reply=vault||swap?await api(native?'extension-native-swap-confirm':swap?'extension-swap-confirm':'extension-vault-confirm',
        {id:job.review.draft.intent.id,hash:job.hash}):await api('extension-confirm',{hash:job.hash,request:job.payload});
      if(!vault&&!swap&&reply.verified!==true)throw fail('Base did not confirm the exact authorization.');
      await confirmationNotice(job,'confirmed',swap&&reply.recipient==='vault'?'Received in your quantum vault.':undefined);
      await finish(job,null,vault||swap?reply:{hash:job.hash});
      return;
    }catch(error){
      if(!error.retryable){
        await confirmationNotice(job,'failed',error.message);
        if(swap)await finish(job,null,{hash:job.hash,verification:'failed'});
        else await finish(job,error);
        return;
      }
      await new Promise(resolve=>setTimeout(resolve,1200));
    }
  }
  if(active.get(job.tab)!==job)return;
  const message='Still awaiting Base confirmation. Check the transaction before submitting again.';
  await confirmationNotice(job,'delayed',message);
  if(swap)await finish(job,null,{hash:job.hash,verification:'delayed'});
  else await finish(job,fail(message));
}
async function sendMigration(job,transaction){
  if(transaction.from?.toLowerCase()!==job.payload.account||transaction.value!=='0x0'||
    !walletAddress.test(transaction.to)||!/^0x(?:392ddcba|db9b33fb)[0-9a-f]+$/i.test(transaction.data))
    throw fail('KeelQ could not verify the asset transfer.');
  const [result]=await chrome.scripting.executeScript({
    target:{tabId:job.tab,documentIds:[job.documentId]},world:'MAIN',
    args:[job.payload.account,job.payload.walletId,transaction],
    func:async(account,walletId,transaction)=>{
      try{
        const wallets=window[Symbol.for('keelq:injected-wallets')];
        const wallet=await wallets.resolve(account,walletId);
        return {hash:await wallet.request({method:'eth_sendTransaction',params:[transaction]})};
      }catch(error){return {error:error.message,code:error.code};}
    },
  });
  if(!result?.result?.hash)throw fail(result?.result?.error??'The wallet did not submit the transfer.',result?.result?.code);
  return result.result.hash;
}
async function submitAuthorization(job,transaction,vault=false){
  if(job.hash)return {hash:job.hash};
  if(job.sending)throw fail('Your wallet is already confirming this authorization.');
  job.sending=true;
  try{
    const hash=await (job.payload.kind==='vault-migrate'?sendMigration(job,transaction):walletStep(job,'eth_sendTransaction',[transaction]));
    if(!hexHash.test(hash))throw fail('The wallet did not return a transaction hash.');
    job.hash=hash;
    void trackConfirmation(job,vault);
    return {hash};
  }finally{job.sending=false;}
}
async function signIntent(job,intent,proof){
  if(!intent||!/^0x[0-9a-f]{4840}$/i.test(proof))throw fail('A lattice signature is required for this pilot.');
  const walletProof=await walletStep(job,'personal_sign',[intent.message,job.payload.account]);
  return api('authorize',{id:intent.id,walletProof,proof});
}
const swapOfferActions=new Map([
  ['vault-source-on',['source',true]],['vault-source-off',['source',false]],
  ['vault-nft-on',['nft',true]],['vault-nft-off',['nft',false]],
]);
async function vaultOfferView(offer){
  const {id,site,vault,surface,account}=offer;
  return {id,site,vault,surface,predicted:offer.predicted,receiveNft:Boolean(vault)&&!await enabledPreference(nftPreference(account)),...((site==='Uniswap'||offer.nativeSwap&&surface==='swap')&&offer.legacyTokenVault?{
    tokenVault:offer.legacyTokenVault,
    unified:offer.unified===true,nativeSwap:offer.nativeSwap===true,
    preferVault:await enabledPreference(sourcePreference(account)),
  }:{})};
}
async function vaultOfferAction(message,sender){
  const offer=await getVaultOffer(sender.tab.id);
  if(!offer||offer.id!==message.id||offer.documentId!==sender.documentId)throw fail('This vault invitation expired.');
  const preference=swapOfferActions.get(message.action);
  if((!preference&&!['vault-offer-import','vault-offer-dismiss','vault-offer-setup'].includes(message.action))||vaultOfferWorking.has(offer.id))
    throw fail('This vault invitation expired.');
  vaultOfferWorking.add(offer.id);
  try{
    if(preference||message.action==='vault-offer-import'||message.action==='vault-offer-setup'){
      const reply=await sendToPage(offer,{action:'settingsWallet',method:'accounts'});
      const accounts=Array.isArray(reply?.result)?reply.result.filter(entry=>entry.chain===8453):[];
      const matches=accounts.filter(wallet=>wallet.account?.toLowerCase()===offer.account&&
        (!offer.walletId||wallet.walletId===offer.walletId));
      if(matches.length!==1)throw fail('The connected Base wallet changed.');
      if(preference){
        const [mode,enabled]=preference;
        if(mode==='nft'){
          if(!offer.vault)throw fail('Pair your Base vault first.');
          const key=nftPreference(offer.account);
          await (enabled?chrome.storage.local.remove(key):chrome.storage.local.set({[key]:true}));
          return true;
        }
        if((offer.site!=='Uniswap'&&!offer.nativeSwap)||!offer.legacyTokenVault)throw fail('This wallet has no verified token swap destination.');
        const key=sourcePreference(offer.account);
        await (enabled?chrome.storage.local.set({[key]:true}):chrome.storage.local.remove(key));
        await sendToPage(offer,{action:'swapSourceChanged',...await swapPreferences(offer.account)}).catch(()=>{});
        return true;
      }
      if(message.action==='vault-offer-setup'){
        if(offer.vault)throw fail('This wallet already has a vault.');
        if(active.has(offer.tab))throw fail('Finish the current KeelQ review first.');
        const job={tab:offer.tab,documentId:offer.documentId,ticket:crypto.randomUUID(),
          payload:{kind:'setup-vault',site:offer.site,surface:offer.surface,account:offer.account,walletId:offer.walletId},resolve:()=>{},reject:()=>{}};
        active.set(job.tab,job);
        job.timer=setTimeout(()=>void finish(job,fail('Vault setup expired.',4001)),235000);
        try{await sendToPage(job,{action:'showReview',ticket:job.ticket});}
        catch(error){await finish(job,error);throw error;}
      }else if(!offer.vault)throw fail('No verified Base vault is paired with this wallet.');
      else if(offer.site==='OpenSea'&&offer.surface!=='swap'){
        const link=await sendToPage(offer,{action:'linkVault',account:offer.account});
        if(link?.result!==true)throw fail('OpenSea could not start wallet linking.');
      }else if(offer.site==='Uniswap'){
        await chrome.storage.local.set({[sourcePreference(offer.account)]:true});
        await sendToPage(offer,{action:'swapSourceChanged',...await swapPreferences(offer.account)}).catch(()=>{});
      }else throw fail('OpenSea token swaps use their own routes.');
    }
    if(message.action==='vault-offer-dismiss'||offer.site==='Uniswap')
      await chrome.storage.local.set({[offer.dismissKey]:true});
    if(!(offer.surface==='holdings'&&offer.vault&&message.action==='vault-offer-import')){
      await chrome.storage.session.remove(offerKey(offer.tab));
      await sendToPage(offer,{action:'hideVaultOffer',id:offer.id}).catch(()=>{});
    }
    return true;
  }finally{vaultOfferWorking.delete(offer.id);}
}
async function handle(message,sender){
  if(sender.id!==chrome.runtime.id)throw fail('Invalid KeelQ request.');
  if(sender.url===popupPage)return toolbar(message.action,message.payload);
  if(!sender.tab)throw fail('Invalid KeelQ request.');
  const {action,id,payload}=message,tab=sender.tab.id,url=new URL(sender.url);
  if([market,uniswap].includes(url.origin)&&sender.frameId===0){
    if(!sender.documentId||sender.documentLifecycle!=='active')throw fail('The marketplace page is no longer active.',4001);
    if(swapOfferActions.has(action)||action==='vault-offer-import'||action==='vault-offer-dismiss'||action==='vault-offer-setup')return vaultOfferAction(message,sender);
    if(action==='vault-swap-assets'){
      const offer=await getVaultOffer(tab);
      if(url.origin!==market||url.pathname!=='/swap'||offer?.documentId!==sender.documentId||offer.id!==id||
        offer.surface!=='swap'||!offer.unified||!offer.nativeSwap||!await enabledPreference(sourcePreference(offer.account)))return null;
      const connected=await sendToPage(offer,{action:'settingsWallet',method:'accounts'});
      if(!connected?.result?.some(wallet=>wallet.chain===8453&&wallet.account?.toLowerCase()===offer.account&&
        (!offer.walletId||wallet.walletId===offer.walletId)))return null;
      const params=url.searchParams;
      const tokens=[...new Set(['0x'+'0'.repeat(40),'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
        params.get('fromChain')==='base'?params.get('fromAddress'):null,
        params.get('toChain')==='base'?params.get('toAddress'):null,payload?.search]
        .filter(token=>typeof token==='string'&&walletAddress.test(token)).map(token=>token.toLowerCase()))];
      const results=await Promise.allSettled(tokens.filter(token=>token!=='0x4200000000000000000000000000000000000006')
        .map(token=>api('extension-native-swap-balance',{account:offer.account,token})));
      return {vault:offer.legacyTokenVault,previousVault:offer.previousVault,owner:offer.account,
        assets:results.flatMap(result=>result.status==='fulfilled'&&result.value?[result.value]:[])};
    }
    if(action==='vault-holdings'){
      const offer=await getVaultOffer(tab);
      if(url.origin!==market||offer?.documentId!==sender.documentId||offer.id!==id||
        offer.surface!=='holdings'||!offer.vault)throw fail('Vault holdings are unavailable.');
      const holdings=await api('extension-vault-holdings',{payer:offer.account});
      if(holdings.account?.toLowerCase()!==offer.vault.toLowerCase())throw fail('The vault pairing changed.');
      return holdings;
    }
    if(action==='vault-offer-check'){
      const account=typeof payload?.account==='string'?payload.account.toLowerCase():'';
      if(!walletAddress.test(account))return null;
      const site=url.origin===market?'OpenSea':'Uniswap';
      const onSettings=site==='OpenSea'&&url.pathname==='/settings/wallet-linking';
      const onHoldings=site==='OpenSea'&&payload?.surface==='holdings'&&/^\/[^/]+\/holdings(?:\/|$)/.test(url.pathname);
      const onSwap=payload?.surface==='swap'&&url.pathname==='/swap';
      if((site==='Uniswap'||url.pathname==='/swap')&&!onSwap)return null;
      const surface=onHoldings?'holdings':onSettings?'settings':onSwap?'swap':'page';
      const walletId=uuid.test(payload?.walletId)?payload.walletId:undefined;
      if(active.has(tab)&&!onHoldings)return null;
      const previous=await getVaultOffer(tab);
      if(previous?.account===account&&previous.walletId===walletId&&previous.documentId===sender.documentId&&previous.surface===surface)
        return vaultOfferView(previous);
      const summary=await vaultSummary(account);
      const vault=summary.nft;
      if(!vault&&active.has(tab))return null;
      if(!vault&&(!(onSettings||onHoldings||onSwap)||summary.unavailable))return null;
      const dismissKey=preferenceKey((vault?'import:':'setup:')+site,account);
      if(!onHoldings&&!onSwap&&await enabledPreference(dismissKey))return null;
      const offer={tab,documentId:sender.documentId,site,account,walletId,vault,predicted:summary.predicted,legacyTokenVault:summary.token,previousVault:summary.previousVault,unified:summary.unified===true,nativeSwap:summary.nativeSwap===true,dismissKey,surface,id:crypto.randomUUID()};
      await chrome.storage.session.set({[offerKey(tab)]:offer});
      return vaultOfferView(offer);
    }
    const previous=active.get(tab);
    if(previous&&previous.documentId!==sender.documentId)
      void finish(previous,fail('The OpenSea page was refreshed.',4001));
    if(action==='key-settings'){
      const pending=settingsOpens.get(tab);
      if(!pending||pending.id!==id||pending.account!==payload?.account)throw fail('Open settings from the KeelQ toolbar.');
      settingsOpens.delete(tab);
      if(active.has(tab))throw fail('Finish the current KeelQ review first.');
      const job={tab,documentId:sender.documentId,payload:{...pending.job,site:url.origin===market?'OpenSea':'Uniswap'},ticket:crypto.randomUUID(),
        resolve:()=>{},reject:()=>{}};
      active.set(tab,job);
      job.timer=setTimeout(()=>void finish(job,fail('KeelQ key settings expired.',4001)),235000);
      try{await sendToPage(job,{action:'showReview',ticket:job.ticket});}
      catch(error){await finish(job,error);throw error;}
      return true;
    }
    if(action==='swapPreferences'&&url.pathname==='/swap'&&walletAddress.test(payload?.account))
      return swapPreferences(payload.account);
    if(action==='nativeSwapBalance'&&url.pathname==='/swap'){
      if(!walletAddress.test(payload?.account)||!walletAddress.test(payload?.token)||
        !await enabledPreference(sourcePreference(payload.account)))return null;
      return api('extension-native-swap-balance',{account:payload.account,token:payload.token});
    }
    if(action==='nativeSwapSource'&&url.pathname==='/swap'){
      if(!walletAddress.test(payload?.account)||!await enabledPreference(sourcePreference(payload.account)))return null;
      return api('extension-native-swap-source',{...payload,site:url.origin===market?'OpenSea':'Uniswap'});
    }
    if(action==='swapSource'&&url.origin===uniswap){
      if(!walletAddress.test(payload?.account))throw fail('Connect a Base wallet.');
      const preferVault=await enabledPreference(sourcePreference(payload.account));
      return api('extension-swap-source',{...payload,preferVault});
    }
    if(action==='nftCheckout'&&url.origin===market){
      const payer=payload?.payer;
      if(!walletAddress.test(payer)||await enabledPreference(nftPreference(payer)))return null;
      const page={tab,documentId:sender.documentId};
      try{
        const vault=await api('extension-vault-pair',{payer});
        if(!vault||!walletAddress.test(vault.account))return null;
        const item=url.pathname.match(/^\/(?:item|assets)\/base\/(0x[0-9a-f]{40})\/(\d{1,78})(?:\/|$)/i);
        if(!item||!payload?.data?.startsWith('0xe7acab24'))
          throw fail('This OpenSea checkout cannot deliver to your NFT vault. Turn off the NFT receive preference in KeelQ to buy to your wallet.');
        const prepared=await api('extension-vault-checkout',{payer,collection:item[1],tokenId:item[2],data:payload.data,value:payload.value});
        if(prepared?.account?.toLowerCase()!==vault.account.toLowerCase())throw fail('The verified NFT vault changed. Review the purchase again.');
        await sendToPage(page,{action:'nftDestination',account:prepared.account});
        return prepared;
      }catch(error){
        await sendToPage(page,{action:'nftDestination',error:error.message}).catch(()=>{});
        throw error;
      }
    }
    if(action==='vaultPair'&&url.origin===market)return api('extension-vault-pair',payload);
    if(action==='listingStatus'&&url.origin===market){
      const item=url.pathname.match(/^\/(?:item|assets)\/base\/(0x[0-9a-f]{40})\/(\d{1,78})(?:\/|$)/i);
      if(!item)return {status:'unsupported'};
      const query=new URLSearchParams({collection:item[1],tokenId:item[2]});
      const response=await fetch(apiOrigin+'/api/extension-open-sea-status?'+query,{signal:AbortSignal.timeout(12000)});
      return response.ok?response.json():{status:'unknown'};
    }
    if(action==='walletResult'){
      const step=steps.get(id);
      if(!step||step.job.tab!==tab||step.job.documentId!==sender.documentId)throw fail('Unknown wallet review.');
      steps.delete(id);
      if(payload?.error)step.reject(fail(payload.error.message,payload.error.code));
      else step.resolve(payload?.result);
      return true;
    }
    const kinds=url.origin===uniswap?['swap']:['approval','listing','vault-login','vault-approval','vault-listing','vault-cancel'];
    if(payload?.kind==='native-swap'&&url.pathname==='/swap'&&walletAddress.test(payload.account)&&
      await enabledPreference(sourcePreference(payload.account))){
      kinds.push('native-swap');
      payload.site=url.origin===market?'OpenSea':'Uniswap';
    }
    if(action!=='request'||!uuid.test(id)||!payload||!kinds.includes(payload.kind)||
      JSON.stringify(payload).length>12500)throw fail('Invalid KeelQ authorization request.');
    if(active.has(tab))throw fail('Finish the current KeelQ review first.');
    return new Promise((resolve,reject)=>{
      const job={tab,documentId:sender.documentId,request:id,payload,ticket:crypto.randomUUID(),resolve,reject};
      job.timer=setTimeout(()=>void finish(job,fail('KeelQ review expired.',4001)),235000);
      active.set(tab,job);
      sendToPage(job,{action:'showReview',ticket:job.ticket,request:id})
        .catch(error=>void finish(job,error));
    });
  }
  const job=active.get(tab);
  if(sender.frameId===0||sender.url?.split('#')[0]!==reviewPage||job?.ticket!==id)
    throw fail('This review expired or belongs to a different frame.');
  if(action==='cancel'){
    if(job.sending&&job.payload.kind==='setup-vault')throw fail('Vault setup is in progress.');
    if(job.hash)throw fail('This transaction has already been submitted.');
    await finish(job,fail('KeelQ review canceled.',4001));
    return true;
  }
  const vault=job.payload.kind.startsWith('vault-');
  const swap=job.payload.kind==='swap';
  const nativeSwap=job.payload.kind==='native-swap';
  const settings=job.payload.kind==='key-settings';
  const setup=job.payload.kind==='setup-vault';
  if(action==='load'){
    if(setup){
      const {account}=job.payload;
      const summary=await vaultSummary(account);
      const source=job.payload.source;
      const existing=source&&!summary.unified?null:summary.nft;
      const predicted=source?summary.upgradeAddress:summary.predicted;
      const key=setupKey(account);
      const pending=(await chrome.storage.local.get(key))[key];
      const info=source?await api('extension-vault-pair',{payer:account}):await walletKey(account);
      const walletStatus=source?{phase:'registered',publicKeyHash:info?.publicKeyHash}:info.phase==='unavailable'?{...info,phase:'available'}:info;
      job.review={walletKey:walletStatus,keyScheme:source?info?.scheme:undefined,asset:{title:'Base quantum vault',protection:'Quantum setup available'},
        lines:[...(source?['Current NFT vault '+source,'Asset transfers are reviewed separately after setup.']:[]),
          ...(predicted?['Swap-capable vault address '+predicted]:[]),'Your wallet will show the Base network fee.'],
        title:source?'Upgrade your Base vault':'Set up your Base vault',pendingVault:pending?.tx,existingVault:existing,predictedVault:predicted};
    }else if(settings){
      const status=await walletKey(job.payload.account);
      job.review={walletKey:status,asset:{title:'Base quantum key',protection:'Quantum setup available'},lines:[],title:'Quantum key settings'};
    }else if(nativeSwap){
      job.review=await api('extension-native-swap-request',job.payload);
    }else if(swap){
      const {source:preferVault}=await swapPreferences(job.payload.account);
      const review=await api('extension-swap-request',{...job.payload,preferVault});
      if(preferVault&&job.payload.mode!=='vault')throw fail('This swap would spend from your wallet. Check the balance in your Base vault or disconnect it for swaps.');
      job.review=review;
    }else if(job.payload.kind==='vault-migrate'){
      job.review=await api('extension-vault-migrate-request',{payer:job.payload.account,asset:job.payload.asset});
    }else job.review=await api(vault?'extension-vault-request':'extension-request',job.payload);
    return {request:job.payload,...job.review,defaultToVault:swap&&job.payload.mode==='vault',websiteRpId:new URL(apiOrigin).hostname,websiteOrigin:apiOrigin};
  }
  if(!job.review)throw fail('Review the listing or approval first.');
  if((settings||setup)&&action==='keyStatus')return walletKey(job.payload.account);
  if(setup&&action==='vaultChallenge')return api('extension-vault-challenge',{owner:job.payload.account,publicKey:payload?.publicKey,source:job.payload.source});
  if(setup&&['vaultSetup','vaultSetupResume'].includes(action)){
    const {site,account}=job.payload;
    const key=setupKey(account);
    if(job.sending||vaultSetupWorking.has(key))throw fail('Vault setup is already in progress.');
    job.sending=true;
    vaultSetupWorking.add(key);
    try{
      let pending=(await chrome.storage.local.get(key))[key];
      const linked=await vaultSummary(account);
      let address=job.payload.source&&!linked.unified?null:linked.nft;
      if(!address&&!pending){
        if(action!=='vaultSetup')throw fail('Unlock your key to create the vault.');
        const {walletTransaction,feeQuote}=await api('extension-vault-setup',{owner:account,publicKey:payload?.publicKey,proof:payload?.proof,source:job.payload.source});
        const connected=await sendToPage(job,{action:'settingsWallet',method:'accounts'});
        const wallet=connected?.result?.find(wallet=>wallet.chain===8453&&wallet.account?.toLowerCase()===account&&(!job.payload.walletId||wallet.walletId===job.payload.walletId));
        if(!wallet)throw fail('Reconnect the same Base wallet to create your vault.');
        if(!feeQuote||![feeQuote.balanceWei,feeQuote.rpcMaxWei,feeQuote.metaMaskMaxWei].every(value=>/^\d{1,30}$/.test(value)))
          throw fail('KeelQ could not verify the Base fee quote. Try again.');
        const maximum=wallet.wallet==='MetaMask'?feeQuote.metaMaskMaxWei:feeQuote.rpcMaxWei;
        if(BigInt(feeQuote.balanceWei)<BigInt(maximum))
          return {feeBlocked:true,wallet:wallet.wallet,balanceWei:feeQuote.balanceWei,maximumWei:maximum};
        const answer=await sendToPage(job,{action:'settingsWallet',method:'deployVault',account,walletId:job.payload.walletId,transaction:walletTransaction});
        if(!hexHash.test(answer?.result))throw fail(answer?.error?.message??'The wallet did not submit the vault deployment.');
        pending={tx:answer.result,publicKey:payload.publicKey};
        await chrome.storage.local.set({[key]:pending});
      }
      if(!address){
        for(let attempt=0;attempt<14;attempt++){
          try{
            const result=await api('extension-vault-setup-confirm',{...pending,owner:account});
            if(!walletAddress.test(result?.account))throw fail('The vault pairing could not be verified.');
            address=result.account;
            break;
          }catch(error){
            if(error.httpStatus===400){await chrome.storage.local.remove(key);throw error;}
            if(!error.retryable)throw error;
            await new Promise(resolve=>setTimeout(resolve,1400));
          }
        }
        if(!address)return {pending:true,tx:pending.tx};
      }
      await chrome.storage.local.remove(key);
      await chrome.storage.session.remove(offerKey(tab));
      await finish(job,null,address);
      await sendToPage(job,{action:'vaultSetupComplete',account,address,upgrade:Boolean(job.payload.source),linkOnOpenSea:!job.payload.source&&site==='OpenSea'&&job.payload.surface!=='swap'}).catch(()=>{});
      return {account:address};
    }finally{job.sending=false;vaultSetupWorking.delete(key);}
  }
  if(nativeSwap){
    if(action!=='authorize')throw fail('Unsupported native swap review action.');
    if(job.hash)return {hash:job.hash};
    const {walletTransaction}=await api('extension-native-swap-authorize',{id:job.review.draft.intent.id,
      proof:payload?.proof,fundingProof:payload?.fundingProof});
    return submitAuthorization(job,walletTransaction);
  }
  if(swap){
    if(action!=='authorize')throw fail('Unsupported swap review action.');
    if(job.hash)return {hash:job.hash};
    const {walletTransaction}=await api('extension-swap-authorize',{id:job.review.draft.intent.id,proof:payload?.proof,
      recipient:payload?.recipient});
    return submitAuthorization(job,walletTransaction);
  }
  if(vault){
    const id=job.review.draft.intent.id;
    if(action==='authorize'){
      if(job.hash)return {hash:job.hash};
      const result=await api('extension-vault-authorize',{id,proof:payload?.proof});
      if(job.payload.kind==='vault-login'){
        await finish(job,null,{signature:result.signature});
        return true;
      }
      return submitAuthorization(job,result.walletTransaction,true);
    }
    throw fail('Unsupported vault review action.');
  }
  if(action==='registration'){
    job.registration=await api('wallet-key-register',{chain:'base',owner:job.payload.account,publicKey:payload.publicKey,keyMethod:payload.keyMethod});
    return job.registration;
  }
  if(action==='confirmRegistration'){
    const registration=job.registration;
    if(!registration?.message)throw fail('Prepare registration first.');
    let walletProof;
    if(settings||setup){
      const answer=await sendToPage(job,{action:'settingsWallet',method:'registration',account:job.payload.account,walletId:job.payload.walletId,message:registration.message});
      if(!answer?.result)throw fail(answer?.error?.message??'Confirm key setup in your wallet.');
      walletProof=answer.result;
    }else walletProof=await walletStep(job,'personal_sign',[registration.message,job.payload.account]);
    return api('key-confirm',{id:registration.id,walletProof,proof:payload.proof});
  }
  if(settings||setup)throw fail('This action belongs in a marketplace review.');
  if(action==='enrollment'){
    job.enrollment=await api('enroll',{asset:job.review.asset.id,owner:job.payload.account});
    return job.enrollment;
  }
  if(action==='activate'){
    const {walletTransaction}=await signIntent(job,job.enrollment?.intent,payload.proof);
    const hash=await walletStep(job,'eth_sendTransaction',[walletTransaction]);
    for(let attempt=0;attempt<35;attempt++){
      const result=await api('enroll',{asset:job.review.asset.id,owner:job.payload.account});
      if(result.enrolled)return {hash};
      await new Promise(resolve=>setTimeout(resolve,1200));
    }
    throw fail('Enrollment is awaiting Base confirmation.');
  }
  if(action==='refresh'){
    job.review=await api('extension-request',job.payload);
    return job.review.draft;
  }
  if(action==='authorize'){
    if(job.hash)return {hash:job.hash};
    const {draft,asset,gatorPilot,ordinaryApproval,directAuthorization}=job.review;
    let walletTransaction;
    if((gatorPilot||ordinaryApproval)&&job.payload.kind==='approval')walletTransaction=draft.walletTransaction;
    else if(asset.kind==='ERC-721Q'||directAuthorization===true){
      if(!/^0x[0-9a-f]{4840}$/i.test(payload?.proof))throw fail('A lattice signature is required for this pilot.');
      ({walletTransaction}=await api('extension-authorize',{id:draft.intent.id,proof:payload.proof}));
    }else ({walletTransaction}=await signIntent(job,draft.intent,payload.proof));
    return submitAuthorization(job,walletTransaction);
  }
  throw fail('Unsupported KeelQ action.');
}
chrome.tabs.onRemoved.addListener(tab=>{
  const job=active.get(tab);
  if(job)void finish(job,fail('OpenSea tab closed.',4001));
});
chrome.runtime.onMessage.addListener((request,sender,respond)=>{
  handle(request,sender).then(result=>respond({result}),error=>respond({error:{code:error.code??-32603,message:error.message}}));
  return true;
});

chrome.tabs.onRemoved.addListener(tab=>void chrome.storage.session.remove(offerKey(tab)).catch(()=>{}));
