(() => {
  if(window!==window.top||location.origin!=='https://opensea.io')return;
  const address=/^0x[0-9a-f]{40}$/;
  const linkedKey=payer=>'keelq:opensea-vault:linked:'+payer;
  const inventoryQueries=new Set(['ClassicProfileItems','ClassicProfileItemsCount','ClassicProfileCollectionsQuery']);
  let pair,flow,requested,lastCheck=0,manualWalletFilter=false,profilePath=location.pathname,ticking=false;
  const visible=node=>node?.isConnected&&node.getClientRects().length>0&&getComputedStyle(node).visibility!=='hidden';
  const text=node=>(node?.getAttribute('aria-label')||node?.innerText||'').trim().replace(/\s+/g,' ');
  const lastDialog=()=>[...document.querySelectorAll('[role="dialog"], dialog[open]')].filter(visible).at(-1);
  const walletLink=/^(?:Link|Add)(?: a)? Wallet$/i;
  const onLinkSettings=()=>location.pathname==='/settings/wallet-linking';
  function control(root,pattern){
    return [...(root?.querySelectorAll('button,a,[role="menuitem"],[role="button"]')??[])].find(node=>
      visible(node)&&!node.disabled&&node.getAttribute('aria-disabled')!=='true'&&pattern.test(text(node)));
  }
  function activate(node){
    node.focus({preventScroll:true});
    node.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'}));
    node.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,button:0,pointerType:'mouse'}));
    node.click();
  }
  function menuEntry(pattern){
    const direct=control(document.body,pattern);
    if(direct)return direct;
    for(const label of document.querySelectorAll('[role="menuitem"] span,[role="menuitem"] div,a span,button span')){
      if(!visible(label)||!pattern.test(text(label)))continue;
      const target=label.closest('button,a,[role="menuitem"]');
      if(visible(target)&&!target.disabled)return target;
    }
  }
  function markLinked(){
    if(!pair)return;
    localStorage.setItem(linkedKey(pair.payer),pair.account);
    document.documentElement.dataset.keelqVaultLink='linked';
    window.dispatchEvent(new CustomEvent('keelq:advertiseVault',{detail:{payer:pair.payer}}));
    window.dispatchEvent(new Event('keelq:detectVault'));
  }
  function complete(){
    if(!flow)return;
    const previous=flow;
    if(previous.dialog?.isConnected)control(previous.dialog,/^Close$/i)?.click();
    flow=undefined;
    if(location.pathname==='/settings/wallet-linking'&&previous.location.pathname!==location.pathname)
      location.replace(previous.location.href);
  }
  function updateLinkedAccounts(body,identity){
    if(!body||pair!==identity)return false;
    const addresses=body.data?.walletsByAccount?.items?.map(wallet=>wallet.address?.toLowerCase())??[];
    if(!addresses.includes(identity.payer))return false;
    if(flow)flow.nativeAccountConfirmed=true;
    if(addresses.includes(identity.account)){
      markLinked();
      if(flow)flow.stage='linked';
    }
    return true;
  }
  async function observeLink(operation,response,identity){
    if(!identity||!response.ok)return;
    const body=await response.clone().json().catch(()=>null);
    if(!body||pair!==identity)return;
    if(operation==='SettingsWalletLinkingQuery'){
      updateLinkedAccounts(body,identity);
    }else if(flow?.stage==='verifying'&&operation==='LinkedWalletPollQuery'){
      const data=body.data;
      if(data&&JSON.stringify(data).toLowerCase().includes(identity.account)&&
         /"isLinked":true|"status":"(?:LINKED|SUCCESS)"/i.test(JSON.stringify(data))){
        markLinked();
        flow.stage='linked';
      }
    }
  }
  function defaultInventoryVariables(operation,request,identity){
    if(!identity||manualWalletFilter||!inventoryQueries.has(operation)||
       localStorage.getItem(linkedKey(identity.payer))!==identity.account)return request;
    const addresses=request.variables?.profile?.addresses;
    if(!Array.isArray(addresses)||addresses.length!==1||addresses[0]?.toLowerCase()!==identity.payer)return request;
    return {...request,variables:{...request.variables,
      profile:{...request.variables.profile,addresses:[addresses[0],identity.account]}}};
  }
  const fetchOriginal=window.fetch.bind(window);
  async function checkLinkedAccounts(identity){
    lastCheck=Date.now();
    try{
      const response=await fetchOriginal('/__api/viewer/graphql',{
        method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({operationName:'SettingsWalletLinkingQuery',variables:{},
          query:'query SettingsWalletLinkingQuery { walletsByAccount { items { address } } }'}),
        signal:AbortSignal.timeout(8000),
      });
      return response.ok&&updateLinkedAccounts(await response.json(),identity);
    }catch{return false;}
  }
  window.fetch=async function(input,options){
    if(!pair||typeof options?.body!=='string'||(typeof input!=='string'&&!(input instanceof URL)))return fetchOriginal(input,options);
    const url=new URL(input,location.href);
    if(url.origin!==location.origin||url.pathname!=='/__api/viewer/graphql')return fetchOriginal(input,options);
    let request;
    try{request=JSON.parse(options.body);}catch{return fetchOriginal(input,options);}
    const operation=request?.operationName;
    const identity=pair;
    const combined=defaultInventoryVariables(operation,request,identity);
    const response=await fetchOriginal(input,combined===request?options:{...options,body:JSON.stringify(combined)});
    if(operation==='SettingsWalletLinkingQuery'||operation==='LinkedWalletPollQuery')void observeLink(operation,response,identity);
    if(combined!==request&&response.ok)document.documentElement.dataset.keelqInventoryWallets='2';
    return response;
  };
  window.addEventListener('click',event=>{
    if(!event.isTrusted||!(event.target instanceof Element))return;
    const filter=event.target.closest('button,[role="checkbox"],label');
    if(!filter)return;
    // A wallet choice the user makes in OpenSea takes priority over the combined default.
    for(let element=filter.parentElement,depth=0;element&&depth<5;element=element.parentElement,depth++){
      const title=element.querySelector('button, h2, h3');
      if(text(title)==='Wallets'){manualWalletFilter=!/^All$/i.test(text(filter));break;}
    }
  },true);
  window.addEventListener('keelq:vaultDetected',event=>{
    const value=event.detail;
    pair=value&&address.test(value.payer)&&address.test(value.account)?value:undefined;
    if(!pair||flow?.payer!==pair.payer)flow=undefined;
    lastCheck=0;
    manualWalletFilter=false;
    void tick();
  });
  window.addEventListener('message',event=>{
    const request=event.data;
    if(event.source!==window||event.origin!==location.origin||request?.channel!=='keelq-market-browser-v1'||
      request.action!=='linkVault'||typeof request.account!=='string'||!address.test(request.account.toLowerCase()))return;
    const payer=request.account.toLowerCase();
    if(pair?.payer===payer&&localStorage.getItem(linkedKey(payer))===pair.account){
      location.assign('/settings/wallet-linking');
      return;
    }
    requested=payer;
    window.dispatchEvent(new CustomEvent('keelq:refreshVault',{detail:{payer}}));
    lastCheck=0;
    void tick();
  });
  async function tick(){
    if(ticking||!pair||!document.body)return;
    ticking=true;
    try{
      if(profilePath!==location.pathname){
        manualWalletFilter=false;
        profilePath=location.pathname;
      }
      const linked=localStorage.getItem(linkedKey(pair.payer))===pair.account;
      if(flow?.stage==='linked'||(linked&&flow)){complete();return;}
      if(linked){
        if(document.documentElement.dataset.keelqVaultLink!=='linked')markLinked();
        return;
      }
      const dialog=lastDialog();
      if(!flow){
        if(Date.now()-lastCheck<5000||document.querySelector('iframe[title="KeelQ quantum review"]'))return;
        if(dialog){
          const heading=dialog.querySelector('h1,h2,h3,[role="heading"]');
          if(requested===pair.payer&&/^Switch Wallets with /i.test(text(heading)))control(dialog,/^Close$/i)?.click();
          return;
        }
        const direct=onLinkSettings()?control(document.body,walletLink):null;
        const profile=direct??control(document.body,/^Profile$/i);
        if(!profile)return;
        const identity=pair;
        const authenticated=await checkLinkedAccounts(identity);
        if(!authenticated||pair!==identity||localStorage.getItem(linkedKey(identity.payer))===identity.account)return;
        if(requested!==identity.payer)return;
        requested=undefined;
        flow={payer:identity.payer,location:new URL(location.href),stage:direct?'picker':'menu',deadline:Date.now()+25000,nativeAccountConfirmed:true};
        document.documentElement.dataset.keelqVaultLink='checking';
        window.dispatchEvent(new CustomEvent('keelq:advertiseVault',{detail:{payer:pair.payer}}));
        activate(profile);
        return;
      }
      if(flow.deadline<Date.now()){
        document.documentElement.dataset.keelqVaultLink='incomplete-'+flow.stage;
        if(flow.stage!=='verifying')complete();
        else flow=undefined;
        return;
      }
      if(flow.stage==='menu'){
        const link=menuEntry(walletLink);
        if(!link)return;
        flow.stage='picker';
        document.documentElement.dataset.keelqVaultLink='picker';
        activate(link);
      }else if(flow.stage==='picker'&&dialog&&flow.nativeAccountConfirmed){
        flow.dialog=dialog;
        const vault=control(dialog,/^KeelQ Vault(?: Installed| Connected)?$/i);
        if(vault){
          flow.stage='native-confirm';
          document.documentElement.dataset.keelqVaultLink='native-confirm';
          activate(vault);
        }else if(!flow.more){
          const more=control(dialog,/^More Wallet Options/i);
          if(more){flow.more=true;activate(more);}
        }
      }else if(flow.stage==='native-confirm'&&dialog){
        flow.dialog=dialog;
        const confirm=control(dialog,/^Link wallet to account$/i);
        if(!confirm)return;
        const visibility=dialog.querySelector('[role="switch"],input[type="checkbox"]');
        if(visibility?.getAttribute('aria-checked')==='true'||visibility?.checked)visibility.click();
        flow.stage='verifying';
        flow.deadline=Date.now()+230000;
        document.documentElement.dataset.keelqVaultLink='review';
        activate(confirm);
      }else if(flow.stage==='verifying'){
        const review=document.querySelector('iframe[title="KeelQ quantum review"]');
        if(review)flow.reviewOpened=true;
        if(flow.reviewOpened&&!review&&Date.now()-lastCheck>1800)await checkLinkedAccounts(pair);
        if(flow.reviewOpened&&!review&&dialog&&/^Close$/i.test(text(control(dialog,/^Close$/i)))&&
           /^Wallet linked$/im.test(dialog.innerText)){
          markLinked();
          complete();
        }
      }
    }finally{ticking=false;}
  }
  setInterval(()=>void tick(),300);
  window.dispatchEvent(new Event('keelq:detectVault'));
})();
