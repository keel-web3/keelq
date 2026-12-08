(() => {
  if(window!==window.top||!['https://opensea.io','https://app.uniswap.org'].includes(location.origin))return;
  const channel='keelq-market-browser-v1';
  const settingsChannel='keelq-settings-wallet-v1';
  const settingsRequests=new Map();
  let frame,ticket,vaultHost,vaultOfferId,vaultOfferCleanup,vaultChecking=false,vaultAccount,vaultPath,vaultCheckedAt=0;
  let swapWalletAccount;
  let pickerEnabled=false,tokenPicker;
  let refreshHoldings,updateVaultLinked;
  let toast,toastTimer,vaultNotice;
  function confirmation(message){
    if(!/^0x[0-9a-f]{64}$/i.test(message.hash))return;
    if(message.state==='pending'){
      if(message.ticket!==ticket)return;
      hide();
      clearTimeout(toastTimer);
      toast?.host.remove();
      const host=document.createElement('div');
      const root=host.attachShadow({mode:'open'});
      const sheet=new CSSStyleSheet();
      sheet.replaceSync(`
        :host { all: initial; position: fixed; z-index: 2147483646; bottom: max(20px, env(safe-area-inset-bottom));
          right: max(20px, env(safe-area-inset-right)); max-width: calc(100vw - 40px); }
        article { box-sizing: border-box; width: min(344px, calc(100vw - 40px)); display: grid;
          grid-template-columns: 58px 1fr; align-items: center; gap: 12px; padding: 12px; border: 1px solid #343d60;
          border-radius: 12px; color: #f3f6ff; background: #151b2b; box-shadow: 0 8px 25px #0007;
          font: 400 13px/1.4 system-ui,sans-serif; animation: enter .2s ease-out both; }
        img { display: block; width: 56px; height: 56px; image-rendering: pixelated; border: 1px solid #404a6d; border-radius: 8px }
        p { margin: 0 0 2px; } strong { display: block; font-size: 14px; }
        span { color: #bec8e1; } a { color: #aabfff; display: inline-block; margin-top: 4px; text-underline-offset: 2px }
        a:focus-visible { outline: 2px solid #aabfff; outline-offset: 2px }
        button { place-self: start end; color: inherit; background: transparent; border: 0; cursor: pointer; font: inherit; }
        @keyframes enter { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: none } }
        @media (prefers-reduced-motion: reduce) { article { animation: none; } }
      `);
      root.adoptedStyleSheets=[sheet];
      const card=document.createElement('article');
      card.setAttribute('role','status');
      card.setAttribute('aria-label','KeelQ transaction');
      const picture=document.createElement('picture');
      const still=document.createElement('source');
      still.media='(prefers-reduced-motion: reduce)';
      still.srcset=chrome.runtime.getURL('toaster-still.gif');
      const art=document.createElement('img');
      art.alt='';
      picture.append(still,art);
      const copy=document.createElement('div');
      const summary=document.createElement('p');
      const title=document.createElement('strong');
      const text=document.createElement('span');
      const explorer=document.createElement('a');
      explorer.href='https://basescan.org/tx/'+message.hash;
      explorer.target='_blank';
      explorer.rel='noopener noreferrer';
      explorer.textContent='View on BaseScan';
      summary.append(title,text);
      copy.append(summary,explorer);
      const dismiss=document.createElement('button');
      dismiss.type='button';
      dismiss.textContent='×';
      dismiss.setAttribute('aria-label','Dismiss transaction notification');
      dismiss.addEventListener('click',()=>dismissToast(message.ticket));
      copy.append(dismiss);
      card.append(picture,copy);
      root.append(card);
      document.documentElement.append(host);
      toast={ticket:message.ticket,host,art,title,text};
    }
    if(toast?.ticket!==message.ticket)return;
    const {state,kind}=message,approval=kind.endsWith('approval');
    const action=approval?'Approval':(kind==='swap'||kind==='native-swap')?'Swap':kind==='vault-cancel'?'Cancellation':kind==='vault-migrate'?'Vault transfer':'Listing seal';
    toast.art.src=chrome.runtime.getURL('toaster-'+(state==='pending'?'wait':state==='confirmed'?'done':'still')+'.gif');
    toast.title.textContent=state==='pending'?'Waiting for Base':state==='delayed'?'Still waiting for Base':
      state==='confirmed'?action+' confirmed':action+' could not be verified';
    toast.text.textContent=state==='pending'?action+' submitted.':message.message??'';
    if(state!=='pending')toastTimer=setTimeout(()=>dismissToast(message.ticket),state==='confirmed'?8500:15000);
  }
  function dismissToast(expected){
    if(toast?.ticket!==expected)return;
    clearTimeout(toastTimer);
    toast.host.remove();
    toast=undefined;
  }
  function hide() {
    frame?.remove();
    frame=undefined;
    ticket=undefined;
  }
  function hideVaultOffer(){
    vaultOfferCleanup?.();
    vaultOfferCleanup=undefined;
    refreshHoldings=undefined;
    updateVaultLinked=undefined;
    vaultHost?.remove();
    vaultHost=undefined;
    vaultOfferId=undefined;
    pickerEnabled=false;
    hideTokenPicker();
  }
  function restorePickerGroup(picker){
    const group=picker?.group;
    if(!group)return;
    group.list.remove();
    if(group.title.textContent===group.display)group.title.textContent=group.original;
    for(const [node,display] of group.hidden)node.style.display=display;
    group.details.open=group.wasOpen;
    if(group.wallet&&group.wallet.isConnected)group.wallet.open=group.walletWasOpen;
    picker.group=undefined;
  }
  function hideTokenPicker(){
    restorePickerGroup(tokenPicker);
    tokenPicker=undefined;
  }
  const pickerSearch='input[placeholder="Search by name, chain or address"]';
  function openSeaTokenDialog(){
    if(!pickerEnabled||frame||location.origin!=='https://opensea.io'||location.pathname!=='/swap')return;
    const input=[...document.querySelectorAll(pickerSearch)].find(element=>element.getClientRects().length);
    const dialog=input?.closest('[role="dialog"]');
    const base=dialog?.querySelector('button[role="switch"][value="base"]');
    const selected=base?.parentElement.querySelector('button[role="switch"][aria-checked="true"]');
    if(!base||selected&&selected!==base&&selected.textContent.trim()!=='All')return;
    return {dialog,input,base};
  }
  async function selectVaultToken(picker,token){
    const {dialog,input,base}=picker;
    if(!dialog.isConnected||!pickerEnabled)throw Error('Open the token picker again to choose a vault token.');
    const native=/^0x0{40}$/.test(token.asset);
    const symbol=native?'Ethereum':token.symbol;
    const query=native?'Ethereum':token.asset;
    if(base.getAttribute('aria-checked')!=='true')base.click();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,query);
    input.dispatchEvent(new Event('input',{bubbles:true}));
    for(let attempt=0;attempt<24;attempt++){
      await new Promise(resolve=>setTimeout(resolve,125));
      if(!dialog.isConnected||input.value!==query||!pickerEnabled)return;
      if(base.getAttribute('aria-checked')!=='true')continue;
      const rows=[...dialog.querySelectorAll('button [data-id="ItemTitle"]')].filter(element=>
        element.textContent.trim().toLowerCase()===symbol.toLowerCase()&&element.getClientRects().length&&
        !element.closest('[data-keelq-vault-wallet-list]'));
      if(rows.length===1){
        rows[0].closest('button').click();
        return;
      }
    }
    throw Error('Choose the Base token from OpenSea’s search results.');
  }
  const pickerTitle='summary [data-id="ItemTitle"]';
  const pickerRow='button[data-id="Item"]';
  const nativeToken='0x'+'0'.repeat(40);
  function nativeGroup(dialog,address){
    if(!/^0x[0-9a-f]{40}$/i.test(address??''))return;
    const short=address.slice(0,6)+'...'+address.slice(-4);
    const title=[...dialog.querySelectorAll(pickerTitle)].find(label=>
      [address.toLowerCase(),short.toLowerCase()].includes(label.textContent.trim().toLowerCase().replace('…','...')));
    const details=title?.closest('details');
    if(details)return {title,details};
  }
  function nativeBalance({amount,decimals,symbol}){
    if(!decimals)return amount+' '+symbol;
    const padded=amount.padStart(decimals+1,'0');
    const fraction=padded.slice(-decimals).replace(/0+$/,'');
    return padded.slice(0,-decimals)+(fraction?'.'+fraction:'')+' '+symbol;
  }
  function paintPickerGroup(picker){
    const {snapshot,dialog}=picker;
    if(!snapshot)return;
    if(picker.group&&!picker.group.details.isConnected)restorePickerGroup(picker);
    if(!picker.group){
      const wallet=nativeGroup(dialog,snapshot.owner);
      const group=nativeGroup(dialog,snapshot.vault)??nativeGroup(dialog,snapshot.previousVault)??wallet;
      const list=wallet?.details.querySelector('ul')??dialog.querySelector('ul:has('+pickerRow+')');
      const row=list?.querySelector(pickerRow);
      if(!group||!row)return;
      const projected=list.cloneNode(false);
      projected.setAttribute('data-keelq-vault-wallet-list','');
      const hidden=new Map();
      const display='KeelQ vault '+snapshot.vault.slice(0,6)+'…'+snapshot.vault.slice(-4);
      picker.group={...group,list:projected,template:row.cloneNode(true),hidden,display,
        original:group.title.textContent,wasOpen:group.details.open,wallet:wallet?.details===group.details?null:wallet?.details,
        walletWasOpen:wallet?.details.open};
      group.title.textContent=display;
      group.details.append(projected);
      group.details.open=true;
      if(picker.group.wallet)picker.group.wallet.open=false;
    }
    const group=picker.group;
    for(const child of group.details.children){
      if(child.tagName==='SUMMARY'||child===group.list||group.hidden.has(child))continue;
      group.hidden.set(child,child.style.display);
      child.style.display='none';
    }
    const terms=picker.input.value.trim().toLowerCase();
    const tokens=snapshot.assets.filter(token=>/^0x[0-9a-f]{40}$/i.test(token.asset)&&/^\d{1,78}$/.test(token.amount)&&
      BigInt(token.amount)>0n&&Number.isInteger(token.decimals)&&token.decimals>=0&&token.decimals<=18&&
      [token.asset,token.symbol,token.asset===nativeToken?'Ethereum':'','Base'].some(text=>text.toLowerCase().includes(terms)));
    const revision=JSON.stringify(tokens);
    if(revision===group.revision)return;
    group.revision=revision;
    group.list.replaceChildren(...tokens.map(token=>{
      const native=token.asset===nativeToken;
      const row=group.template.cloneNode(true);
      const name=row.querySelector('[data-id="ItemContent"] [data-id="ItemTitle"]');
      const balance=row.querySelector('[data-id="ItemDescription"]');
      if(!name||!balance)return document.createTextNode('');
      name.textContent=native?'Ethereum':token.symbol;
      if(!native)row.querySelector('[data-id="ItemAvatar"] img')?.remove();
      balance.parentElement.querySelector('[data-id="ItemTitle"]')?.remove();
      balance.textContent=nativeBalance(token);
      row.removeAttribute('aria-label');
      row.addEventListener('click',event=>{
        if(!event.isTrusted||picker.selecting)return;
        picker.selecting=true;
        restorePickerGroup(picker);
        const wallet=nativeGroup(dialog,snapshot.owner);
        if(wallet)wallet.details.open=true;
        void selectVaultToken(picker,token).catch(()=>picker.input.focus()).finally(()=>{picker.selecting=false;});
      });
      return row;
    }));
  }
  async function syncTokenPicker(){
    const current=openSeaTokenDialog();
    if(!current||!vaultOfferId){hideTokenPicker();return;}
    if(tokenPicker?.dialog!==current.dialog){
      hideTokenPicker();
      tokenPicker={...current};
    }
    const state=tokenPicker;
    if(state.selecting)return;
    const query=current.input.value.trim().toLowerCase();
    const token=/^0x[0-9a-f]{40}$/.test(query)?query:'';
    if((state.token!==token||Date.now()>=state.expires)&&!state.loading){
      state.token=token;
      state.expires=Date.now()+15000;
      state.loading=true;
      try{
        const reply=await chrome.runtime.sendMessage({action:'vault-swap-assets',id:vaultOfferId,payload:{search:token}});
        if(state!==tokenPicker)return;
        state.snapshot=reply?.result;
        if(!state.snapshot){restorePickerGroup(state);return;}
      }finally{state.loading=false;}
    }
    paintPickerGroup(state);
  }
  function readConnectedWallet(){
    const id=crypto.randomUUID();
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{settingsRequests.delete(id);resolve(null);},3500);
      settingsRequests.set(id,{timer,respond:resolve});
      window.postMessage({channel:settingsChannel,action:'walletRequest',id,method:'accounts'},location.origin);
    });
  }
  function holdingsControl(){
    if(location.origin!=='https://opensea.io'||!/^\/[^/]+\/holdings(?:\/|$)/.test(location.pathname)||
      !document.querySelector('a[href="/settings/profile"]'))return;
    const filters=[...document.querySelectorAll('button')].find(button=>
      (button.getAttribute('aria-label')||button.getAttribute('title')||button.textContent).trim()==='Filters'&&
      button.getClientRects().length);
    for(let child=filters,depth=0;child?.parentElement&&depth<5;child=child.parentElement,depth++){
      const links=new Set([...child.parentElement.querySelectorAll('a[href*="/holdings"]')].map(link=>link.textContent.trim()));
      if(links.has('Items')&&links.has('Tokens'))return child;
    }
    if(filters)return filters;
    return [...document.querySelectorAll('a[href*="/holdings"]')].find(link=>
      link.textContent.trim()==='Holdings'&&link.getClientRects().length);
  }
  function swapControl(){
    if(location.pathname!=='/swap')return;
    if(location.origin==='https://opensea.io'){
      return [...document.querySelectorAll('main button[aria-label="Swap settings"]')].find(button=>button.getClientRects().length);
    }
    if(location.origin!=='https://app.uniswap.org')return;
    // Mount alongside the swap tabs, outside the ARIA tablist.
    return [...document.querySelectorAll('[role="tablist"]')].find(group=>{
      const names=new Set([...group.querySelectorAll('[role="tab"]')].map(tab=>tab.textContent.trim()));
      return group.getClientRects().length&&names.has('Swap')&&names.has('Limit')&&names.has('Buy');
    });
  }
  async function checkVaultOffer(){
    if(vaultChecking||!document.body||frame&&!holdingsControl())return;
    vaultChecking=true;
    try{
      const holdings=holdingsControl();
      const control=holdings??swapControl();
      const surface=holdings?'holdings':control?'swap':'page';
      const key=location.pathname+'#'+surface;
      const reply=await readConnectedWallet();
      const accounts=Array.isArray(reply?.result)?reply.result.filter(entry=>entry.chain===8453):[];
      const wallet=accounts.length===1?accounts[0]:undefined;
      const account=wallet?.account;
      const walletKey=wallet?.walletId??account;
      if(location.pathname==='/swap'&&account!==swapWalletAccount){
        swapWalletAccount=account;
        try{
          const reply=account?await chrome.runtime.sendMessage({action:'swapPreferences',payload:{account}}):null;
          window.postMessage({channel,action:'swapSourceChanged',...(reply?.result??{})},location.origin);
        }catch{swapWalletAccount=undefined;}
      }
      const linked=location.origin==='https://opensea.io'&&account&&
        localStorage.getItem('keelq:opensea-vault:linked:'+account);
      if(!account||linked&&!control){hideVaultOffer();vaultAccount=undefined;return;}
      if(vaultAccount===walletKey&&vaultPath===key&&vaultHost?.isConnected&&(!control||vaultHost.previousElementSibling===control)){
        updateVaultLinked?.(linked);
        if(Date.now()-vaultCheckedAt>=20000){vaultCheckedAt=Date.now();void refreshHoldings?.();}
        return;
      }
      if(vaultAccount===walletKey&&vaultPath===key&&!vaultHost&&Date.now()-vaultCheckedAt<20000)return;
      hideVaultOffer();
      vaultAccount=walletKey;
      vaultPath=key;
      vaultCheckedAt=Date.now();
      const result=await chrome.runtime.sendMessage({action:'vault-offer-check',payload:{account,surface,walletId:wallet.walletId}});
      const offer=result?.result;
      if(frame&&!control||!/^[a-f0-9-]{36}$/i.test(offer?.id))return;
      const {mountVaultOffer}=await import(chrome.runtime.getURL('vault-offer.js'));
      if(frame&&!control)return;
      vaultOfferId=offer.id;
      pickerEnabled=offer.site==='OpenSea'&&offer.surface==='swap'&&offer.unified===true&&offer.preferVault===true;
      vaultHost=document.createElement('aside');
      vaultHost.id='keelq-vault-offer';
      const shadow=vaultHost.attachShadow({mode:'open'});
      const css=document.createElement('link');
      css.rel='stylesheet';
      css.href=chrome.runtime.getURL('vault-offer.css');
      const mount=document.createElement('div');
      shadow.append(css,mount);
      if(control?.isConnected){
        vaultHost.dataset.inline=surface;
        control.insertAdjacentElement('afterend',vaultHost);
      }else document.documentElement.append(vaultHost);
      const vaultPanel=mountVaultOffer(mount,{...offer,inline:Boolean(control?.isConnected)},async action=>{
        const result=await chrome.runtime.sendMessage({action,id:offer.id});
        if(result?.error)throw Error(result.error.message);
      },async()=>{
        const result=await chrome.runtime.sendMessage({action:'vault-holdings',id:offer.id});
        if(result?.error)throw Error(result.error.message);
        return result?.result;
      });
      vaultOfferCleanup=vaultPanel.dispose;
      updateVaultLinked=address=>vaultPanel.setLinked(Boolean(offer.vault&&address?.toLowerCase()===offer.vault.toLowerCase()));
      updateVaultLinked(linked);
      if(surface==='holdings'&&control?.isConnected&&offer.vault){
        refreshHoldings=vaultPanel.refresh;
        void refreshHoldings();
      }
    }catch{ /* A disconnected tab or wallet can be retried on the next check. */ }
    finally{vaultChecking=false;}
  }
  setInterval(()=>void checkVaultOffer(),2200);
  if(location.origin==='https://opensea.io')setInterval(()=>void syncTokenPicker().catch(()=>{}),250);
  chrome.runtime.onMessage.addListener((message,sender,respond)=>{
    if(sender.id!==chrome.runtime.id)return;
    if(message.action==='hideVaultOffer'&&message.id===vaultOfferId){hideVaultOffer();return;}
    if(message.action==='vaultSetupComplete'){
      hideVaultOffer();
      vaultCheckedAt=0;
      void checkVaultOffer();
      if(message.linkOnOpenSea){
        window.postMessage({channel,action:'linkVault',account:message.account},location.origin);
      }
      const output=document.createElement('aside');
      output.setAttribute('role','status');
      Object.assign(output.style,{position:'fixed',right:'20px',bottom:'20px',zIndex:'2147483646',
        padding:'12px 16px',borderRadius:'10px',color:'#fff',background:'#151b2b',font:'500 14px/1.45 system-ui,sans-serif'});
      output.textContent=message.upgrade?'Vault upgraded. Open KeelQ Settings to move assets from your previous vault.':message.linkOnOpenSea?'Base vault paired. Next, confirm ownership for OpenSea.':'Base quantum vault paired.';
      document.documentElement.append(output);
      setTimeout(()=>output.remove(),9000);
      return;
    }
    if(message.action==='settingsWallet'){
      const id=crypto.randomUUID();
      const timer=setTimeout(()=>{
        settingsRequests.delete(id);
        respond({error:{message:'The wallet did not respond.'}});
      },message.method==='accounts'?3500:110000);
      settingsRequests.set(id,{timer,respond});
      window.postMessage({channel:settingsChannel,action:'walletRequest',id,method:message.method,
        account:message.account,walletId:message.walletId,message:message.message,transaction:message.transaction},location.origin);
      return true;
    }
    if(message.action==='swapSourceChanged'){
      if(location.origin==='https://opensea.io'&&message.account?.toLowerCase()===swapWalletAccount?.toLowerCase()){
        pickerEnabled=message.source===true;
        void syncTokenPicker().catch(()=>{});
      }
      window.postMessage({channel,action:'swapSourceChanged',account:message.account,
        source:message.source===true},location.origin);
      return;
    }
    if(message.action==='linkVault'&&location.origin==='https://opensea.io'){
      window.postMessage({channel,action:'linkVault',account:message.account},location.origin);
      respond({result:true});
      return;
    }
    if(message.action==='nftDestination'&&(message.error||/^0x[0-9a-f]{40}$/i.test(message.account))){
      vaultNotice?.remove();
      const output=document.createElement('aside');
      vaultNotice=output;
      output.setAttribute('role','status');
      Object.assign(output.style,{position:'fixed',right:'20px',bottom:'20px',zIndex:'2147483646',padding:'12px 16px',
        maxWidth:'min(380px, calc(100vw - 40px))',borderRadius:'10px',color:'#fff',background:'#151b2b',
        font:'500 14px/1.45 system-ui,sans-serif',overflowWrap:'anywhere'});
      output.textContent=message.error?'KeelQ · '+message.error:
        'KeelQ · This NFT will go to your Base vault '+message.account+'. Confirm the purchase in your wallet.';
      document.documentElement.append(output);
      setTimeout(()=>output.remove(),45000);
      return;
    }
    if(message.action==='beginKeySettings'){
      chrome.runtime.sendMessage({action:'key-settings',id:message.id,payload:{account:message.account}})
        .then(respond,()=>respond({error:{message:'The KeelQ extension disconnected.'}}));
      return true;
    }
    if(message.action==='showReview'){
      if(!refreshHoldings)hideVaultOffer();
      hide();
      ticket=message.ticket;
      frame=document.createElement('iframe');
      frame.title='KeelQ quantum review';
      frame.src=chrome.runtime.getURL('review.html')+'#'+ticket;
      frame.allow='publickey-credentials-get; publickey-credentials-create';
      Object.assign(frame.style,{position:'fixed',inset:'0',height:'100%',width:'100%',zIndex:'2147483647',border:'0'});
      document.documentElement.append(frame);
    }else if(message.action==='confirmationNotice')confirmation(message);
    else if(message.action==='hideReview'&&message.ticket===ticket){
      hide();
      vaultCheckedAt=0;
      void checkVaultOffer();
    }
    else if(message.action==='walletStep'&&message.ticket===ticket)
      window.postMessage({channel,...message},location.origin);
  });
  let path='',checkedAt=0,notice;
  async function checkListing(){
    if(!document.documentElement)return;
    const current=location.pathname;
    if(current===path&&Date.now()-checkedAt<20000)return;
    if(path!==current){notice?.remove();notice=undefined;delete document.documentElement.dataset.keelqListingStatus;}
    path=current;
    checkedAt=Date.now();
    if(!/^\/(?:item|assets)\/base\/0x[0-9a-f]{40}\/\d+(?:\/|$)/i.test(current)){
      notice?.remove();notice=undefined;return;
    }
    const reply=await chrome.runtime.sendMessage({action:'listingStatus'}).catch(()=>null);
    if(current!==location.pathname)return;
    const result=reply?.result;
    document.documentElement.dataset.keelqListingStatus=result?.status??'unknown';
    const notes=[];
    if(result?.missingSeal)notes.push(result.missingSeal===result.active?
      'The active OpenSea listing has no quantum seal and cannot settle.':
      result.missingSeal+' active OpenSea listing(s) have no quantum seal and cannot settle.');
    if(result?.missingApproval)notes.push('A sealed listing is missing the required token approval.');
    if(!notes.length){notice?.remove();notice=undefined;return;}
    if(!notice){
      notice=document.createElement('aside');
      notice.setAttribute('role','status');
      notice.setAttribute('aria-label','KeelQ listing check');
      Object.assign(notice.style,{position:'fixed',bottom:'18px',left:'18px',zIndex:'2147483646',maxWidth:'min(420px, calc(100vw - 36px))',
        border:'1px solid #382b03',borderRadius:'10px',padding:'12px 15px',background:'#fff3ce',color:'#2c2305',
        font:'600 14px/1.45 system-ui,sans-serif',boxShadow:'0 7px 23px #0004'});
      document.documentElement.append(notice);
    }
    const label='KeelQ · '+notes.join(' ');
    if(notice.textContent!==label)notice.textContent=label;
  }
  if(location.origin==='https://opensea.io'){
    void checkListing();
    setInterval(()=>void checkListing(),2000);
  }
  window.addEventListener('message',async event=>{
    const {channel:topic,action,id,payload}=event.data??{};
    if(event.source===window&&event.origin===location.origin&&topic===settingsChannel&&action==='walletAnswer'){
      const request=settingsRequests.get(id);
      if(request){
        settingsRequests.delete(id);
        clearTimeout(request.timer);
        request.respond(payload);
      }
      return;
    }
    if(event.source!==window||event.origin!==location.origin||topic!==channel||typeof id!=='string'||
      !['request','walletResult','vaultPair','swapSource','nativeSwapSource','nativeSwapBalance','nftCheckout'].includes(action))return;
    let response;
    try{response=await chrome.runtime.sendMessage({action,id,payload});}
    catch{response={error:{code:4900,message:'KeelQ extension disconnected.'}};}
    if(action!=='walletResult')window.postMessage({channel,action:'response',id,...response},location.origin);
  });
})();
