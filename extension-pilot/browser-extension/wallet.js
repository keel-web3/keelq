(() => {
  const chainId=8453n;
  const collections=new Set(["0x82658f46e03794cc507a8f0d54dd313ab4c5a313", "0x87ec8abb1c2c56898e36aa6e1b650fb5ff707615"]);
  const gator={collection:'0x7e9275ca24025ed14a0953cb973d9d59a6a1322e',
    gate:'0x0c7e9a2dee7c264f4bf388d5c1a21834f4393c8a'};
  const collectionApproval='0xa22cb465', tokenApproval='0x095ea7b3';
  const purchaseMethods=new Set(['0xe7acab24','0x87201b41','0xed98a574','0x00000000','0xfb0f3ee1','0xb3a34c4c']);
  const openSeaConduit='0x1e0049783f008a0085193e00003d00cd54003c71';
  const delegationManager='0xdb9b1e94b5b69df7e401ddbede43491141047db3';
  const redeemedDelegation='0x40dadaa36c6c2e3d7317e24757451ffb2d603d875f0ad5e92c5dd156573b1873';
  const channel='keelq-market-browser-v1';
  const wallets=window[Symbol.for('keelq:injected-wallets')];
  const entries=new WeakMap();
  const approvalWallets=new Map();
  const pending=new Map();
  const lower=value=>typeof value==='string'?value.toLowerCase():'';
  const fail=(message,code=4100)=>Object.assign(Error(message),{code});
  const announce=detail=>window.dispatchEvent(new CustomEvent('eip6963:announceProvider',{detail}));
  function baseItem(collection,tokenId){
    collection=lower(collection);
    if(!/^0x[0-9a-f]{40}$/.test(collection)||!/^\d{1,78}$/.test(tokenId??''))return;
    const id=BigInt(tokenId);
    if(id<2n**256n)return {collection,tokenId:String(id)};
  }
  let listingContext;
  function currentItem(collection,account){
    const context=listingContext;
    if(context?.path===location.pathname&&context.expires>Date.now()&&
       (!collection||collection===context.collection)&&(!account||lower(account)===context.account))return context;
    const match=location.pathname.match(/^\/(?:item|assets)\/base\/(0x[0-9a-f]{40})\/(\d{1,78})(?:\/|$)/i);
    if(!match||collection&&collection!==lower(match[1]))return;
    return baseItem(match[1],match[2]);
  }
  function defer(){
    let resolve,reject;
    const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
    // The RPC request and wallet request arrive at separate times.
    void promise.catch(()=>{});
    return {promise,resolve,reject};
  }
  const buttonLabel=button=>(button.getAttribute('aria-label')||button.innerText).trim();
  let clickIntent, reviewClick, nativeApproval;
  window.addEventListener('click',event=>{
    if(!event.isTrusted)return;
    const button=event.target instanceof Element&&event.target.closest('button');
    const dialog=button?.closest('[role="dialog"],dialog[open]');
    const item=currentItem();
    if(dialog&&/^Review listing$/i.test(buttonLabel(button))){
      reviewClick={path:location.pathname,expires:Date.now()+30000};
      return;
    }
    if(!item||(!collections.has(item.collection)&&item.collection!==gator.collection)||!dialog||!/^Review listing$/m.test(dialog.innerText)||
       !/^(Confirm in wallet|Approve collection|Approve|Retry)$/i.test(buttonLabel(button)))return;
    for(let row=button.parentElement;row&&row!==dialog;row=row.parentElement){
      if(!/^Approve collection$/m.test(row.innerText))continue;
      if(!/^Create listing$/m.test(row.innerText))clickIntent={...item,dialog,path:location.pathname,expires:Date.now()+10000};
      break;
    }
  },true);
  const approvalData=collectionApproval+'0'.repeat(24)+openSeaConduit.slice(2)+'0'.repeat(63)+'1';
  function matchesApproval(tx,item){
    const data=lower(tx?.data??tx?.input);
    return lower(tx?.from)===item.account&&lower(tx?.to)===item.collection&&
      data===approvalData&&(!tx?.value||/^0x0+$/i.test(tx.value));
  }
  async function ownerWallet(item,preferredWallet){
    wallets.scan();
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    const candidates=await Promise.all([...approvalWallets].map(async([wallet,entry])=>{
      const [accounts,network]=await Promise.all([
        entry.call('eth_accounts').catch(()=>[]),entry.call('eth_chainId').catch(()=>null)]);
      if(lower(accounts?.[0])!==item.account)return;
      return {wallet,...entry,onBase:network==='0x2105'};
    }));
    const eligible=candidates.filter(Boolean);
    const preferred=preferredWallet??wallets.preferred();
    const connected=preferred?eligible.find(entry=>entry.wallet===preferred):(eligible.length===1?eligible[0]:null);
    if(!connected)throw fail(eligible.length?'Reconnect the wallet you want to use in OpenSea.':
      'Connect the wallet that owns this NFT in OpenSea, then confirm the approval.');
    if(connected.onBase)return connected;
    await connected.call('wallet_switchEthereumChain',[{chainId:'0x2105'}]).catch(error=>{
      if(error.code===4001)throw error;
      throw fail('Select Base in '+connected.label+' to approve this NFT.');
    });
    const network=await connected.call('eth_chainId').catch(()=>null);
    if(network!=='0x2105')throw fail('Select Base in '+connected.label+' to approve this NFT.');
    return connected;
  }
  function approvalError(dialog,error){
    if(error.code===4001||!dialog?.isConnected)return;
    let status=dialog.querySelector('[data-keelq-approval-status]');
    if(!status){
      status=document.createElement('p');
      status.dataset.keelqApprovalStatus='';
      status.setAttribute('role','alert');
      Object.assign(status.style,{color:'#ffabab',padding:'8px 16px',font:'500 14px/1.4 system-ui,sans-serif'});
      dialog.append(status);
    }
    status.textContent=error.message;
  }
  const fetchOriginal=window.fetch.bind(window);
  window.fetch=async function(request,options){
    const url=new URL(request instanceof Request?request.url:request,location.href);
    const timeline=url.origin===location.origin&&url.pathname==='/__api/viewer/graphql';
    const gasProxy=url.origin==='https://rpc-proxy.opensea.io'&&url.pathname==='/base';
    if(!timeline&&!gasProxy)return fetchOriginal(request,options);
    const body=options?.body??(request instanceof Request&&request.body?
      await request.clone().text().catch(()=>undefined):undefined);
    if(typeof body!=='string')return fetchOriginal(request,options);
    if(timeline){
      let payload;
      try{payload=JSON.parse(body);}catch{return fetchOriginal(request,options);}
      if(payload?.operationName==='ListingFlowTimelineQuery'){
        const {address,listings}=payload.variables??{};
        const selection=Array.isArray(listings)&&listings.length===1?listings[0]?.item:undefined;
        const item=selection?.chain==='base'&&baseItem(selection.contractAddress,selection.tokenId);
        listingContext=item&&/^0x[0-9a-f]{40}$/i.test(address)?{
          ...item,account:lower(address),path:location.pathname,expires:Date.now()+900000,
        }:undefined;
        clickIntent=undefined;
      }
      return fetchOriginal(request,options);
    }
    let rpc;
    try{rpc=JSON.parse(body);}catch{return fetchOriginal(request,options);}
    if(rpc?.method!=='eth_estimateGas')return fetchOriginal(request,options);
    const intent=approvalIntent(rpc.params?.[0]);
    if(!intent)return fetchOriginal(request,options);
    try{
      const gas=await estimateApproval(intent);
      return Response.json({jsonrpc:'2.0',id:rpc.id,result:gas});
    }catch(error){
      approvalError(intent.dialog,error);
      return Response.json({jsonrpc:'2.0',id:rpc.id,error:{code:error.code??-32000,message:error.message}});
    }
  };
  function approvalIntent(tx){
    if(nativeApproval?.path===location.pathname&&matchesApproval(tx,nativeApproval))return nativeApproval;
    let intent=clickIntent?.path===location.pathname&&clickIntent.dialog.isConnected?clickIntent:undefined;
    if(!intent&&reviewClick?.path===location.pathname&&reviewClick.expires>Date.now()){
      // OpenSea can estimate before mounting the approval dialog or returning its quote.
      const selected=currentItem();
      if(selected)intent={...selected,expires:reviewClick.expires,
        dialog:[...document.querySelectorAll('[role="dialog"],dialog[open]')].at(-1)};
    }
    if(!intent||intent.expires<Date.now()||
       (!collections.has(intent.collection)&&intent.collection!==gator.collection))return;
    const item={collection:intent.collection,tokenId:intent.tokenId,account:lower(tx?.from)};
    if(!/^0x[0-9a-f]{40}$/.test(item.account)||
       (intent.account&&intent.account!==item.account)||!matchesApproval(tx,item))return;
    return {...item,dialog:intent.dialog};
  }
  function estimateApproval(item,preferredWallet){
    if(nativeApproval&&nativeApproval.account===item.account&&nativeApproval.collection===item.collection&&
       nativeApproval.tokenId===item.tokenId)return nativeApproval.estimate.promise;
    clickIntent=undefined;
    reviewClick=undefined;
    const ready=defer(),release=defer();
    const result=defer();
    const flow={...item,path:location.pathname,result,estimate:defer()};
    const timer=setTimeout(()=>release.reject(fail('OpenSea did not request the approved transaction.')),235000);
    nativeApproval=flow;
    void (async()=>{
      try{
        const {wallet,authorize}=await ownerWallet(item,preferredWallet);
        flow.wallet=wallet;
        const hash=await authorize(item.account,{kind:'approval',collection:item.collection,tokenId:item.tokenId,
          operator:openSeaConduit,scope:item.collection===gator.collection?'token':'collection'},async (replacement,send)=>{
          ready.resolve(replacement);
          await release.promise;
          return send();
        });
        result.resolve(hash);
      }catch(error){ready.reject(error);result.reject(error);}
      finally{if(nativeApproval===flow)nativeApproval=undefined;clearTimeout(timer);}
    })();
    void (async()=>{try{
      const replacement=await ready.promise;
      const gas=await approvalWallets.get(flow.wallet).call('eth_estimateGas',[replacement]);
      if(!/^0x[0-9a-f]+$/i.test(gas)||BigInt(gas)===0n)throw fail('Base could not estimate the quantum approval.');
      flow.submit=release.resolve;
      flow.estimate.resolve(gas);
    }catch(error){
      release.reject(error);
      flow.estimate.reject(error);
    }})();
    return flow.estimate.promise;
  }
  function review(payload,execute,action='request') {
    const id=crypto.randomUUID();
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{pending.delete(id);reject(fail('KeelQ review expired.',4001));},240000);
      pending.set(id,{resolve,reject,timeout,execute});
      window.postMessage({channel,action,id,payload},location.origin);
    });
  }
  window.addEventListener('message',event=>{
    const {channel:topic,action,id,result,error}=event.data??{};
    if(event.source!==window||event.origin!==location.origin||topic!==channel||action!=='response')return;
    const request=pending.get(id);
    if(!request)return;
    pending.delete(id);
    clearTimeout(request.timeout);
    if(error)request.reject(fail(error.message,error.code));
    else request.resolve(result);
  });
  window.addEventListener('message',async event=>{
    const {channel:topic,action,id,request,method,params}=event.data??{};
    if(event.source!==window||event.origin!==location.origin||topic!==channel||action!=='walletStep')return;
    const job=pending.get(request);
    if(!job||!['personal_sign','eth_sendTransaction'].includes(method))return;
    let payload;
    try{
      const result=await job.execute(method,params);
      if(method==='eth_sendTransaction'&&params[0]?.data?.slice(0,10)!=='0xdbcac1ce'&&params[0]?.data?.slice(0,10)!=='0x351ff34a'){
        clearTimeout(job.timeout);
        job.timeout=setTimeout(()=>{pending.delete(request);job.reject(fail('Base confirmation timed out.',4001));},125000);
      }
      payload={result};
    }
    catch(error){payload={error:{message:error.message,code:error.code}};}
    window.postMessage({channel,action:'walletResult',id,payload},location.origin);
  });
  const seaport='0x0000000000000068f116a894984e2db1123eb395';
  const vaultSelector={'vault-approval':'0xb1fa66f4','vault-listing':'0x71c7f12e','vault-cancel':'0x297f4ec4'};
  const addressPattern=/^0x[0-9a-f]{40}$/i;
  const vaultStorage='keelq:opensea-vault:payer';
  let vaultInfo, vaultAdvertised=false, selectedVault, requestedVaultPayer;
  window.addEventListener('keelq:advertiseVault',event=>{
    if(addressPattern.test(event.detail?.payer))requestedVaultPayer=lower(event.detail.payer);
    vaultAdvertised=true;
    if(vaultInfo)announce(vaultInfo);
  });
  const vaultListeners=new Map();
  function vaultEmit(event,value){for(const listener of vaultListeners.get(event)??[])listener(value);}
  const vaultDiscovery=new Map();
  const linkedVaultKey=payer=>'keelq:opensea-vault:linked:'+lower(payer);
  let lastDetected;
  async function findPairedVault(payer){
    const address=lower(payer);
    const previous=vaultDiscovery.get(address);
    if(previous&&previous.expires>Date.now())return previous.result;
    const result=review({payer},undefined,'vaultPair').catch(()=>null);
    vaultDiscovery.set(address,{result,expires:Date.now()+15000});
    return result;
  }
  async function detectVault(){
    const connected=await wallets.connected();
    for(const {entry,account,chain} of connected){
      const call=approvalWallets.get(entry.provider)?.call;
      if(!call||chain!==8453)continue;
      const payer=account;
      const pair=await findPairedVault(payer);
      if(!pair||!sameVaultAddress(pair.owner,payer)||!addressPattern.test(pair.account))continue;
      const identity={payer:lower(payer),account:lower(pair.account)};
      if(localStorage.getItem(linkedVaultKey(payer))===identity.account){
        selectedVault={account:pair.account,payer,call};
        sessionStorage.setItem(vaultStorage,identity.payer);
      }
      if(lastDetected!==identity.payer+identity.account){
        lastDetected=identity.payer+identity.account;
        window.dispatchEvent(new CustomEvent('keelq:vaultDetected',{detail:identity}));
      }
      return;
    }
    if(lastDetected){
      lastDetected=undefined;
      window.dispatchEvent(new CustomEvent('keelq:vaultDetected',{detail:null}));
    }
  }
  const sameVaultAddress=(a,b)=>lower(a)===lower(b);
  window.addEventListener('keelq:detectVault',()=>void detectVault());
  window.addEventListener('keelq:refreshVault',event=>{
    const payer=lower(event.detail?.payer);
    if(addressPattern.test(payer))vaultDiscovery.delete(payer);
    void detectVault();
  });
  setInterval(()=>void detectVault(),3000);
  async function resolveVault(connect){
    const saved=requestedVaultPayer??sessionStorage.getItem(vaultStorage);
    if(!connect&&!saved)return;
    const options=await wallets.connected();
    const payer=saved??(options.length===1?options[0].account:undefined);
    if(!payer)return;
    let entry;
    try{entry=await wallets.resolve(payer);}catch{return;}
    const call=approvalWallets.get(entry.provider)?.call;
    if(call){
      if(selectedVault?.call===call&&lower(selectedVault.payer)===payer)return selectedVault;
      const pair=await findPairedVault(payer);
      if(!pair||!addressPattern.test(pair.account)||lower(pair.owner)!==lower(payer))return;
      selectedVault={account:pair.account,payer,call};
      sessionStorage.setItem(vaultStorage,lower(payer));
      return selectedVault;
    }
    selectedVault=undefined;
    sessionStorage.removeItem(vaultStorage);
  }
  async function vaultReview(pair,payload){
    const selected=await resolveVault(false);
    if(!selected||selected.call!==pair.call||lower(selected.payer)!==lower(pair.payer)||lower(selected.account)!==lower(pair.account))
      throw fail('Reconnect the wallet paired with this vault on Base.');
    return review({...payload,account:pair.account,payer:pair.payer},async(method,params)=>{
      const current=await resolveVault(false);
      const tx=params?.[0];
      if(!current||current.call!==pair.call||lower(current.account)!==lower(pair.account)||lower(current.payer)!==lower(pair.payer)||
         method!=='eth_sendTransaction'||lower(tx?.from)!==lower(pair.payer)||lower(tx?.to)!==lower(pair.account)||
         BigInt(tx?.value??0)!==0n||!vaultSelector[payload.kind]||!lower(tx?.data).startsWith(vaultSelector[payload.kind]))
        throw fail('KeelQ returned a transaction outside this vault review.');
      return current.call(method,params);
    });
  }
  const vaultProvider=Object.freeze({
    async request({method,params=[]}){
      if(method==='eth_chainId')return '0x2105';
      if(method==='net_version')return '8453';
      if(method==='wallet_getCapabilities')return {};
      if(method==='wallet_revokePermissions'){
        selectedVault=undefined;
        requestedVaultPayer=undefined;
        sessionStorage.removeItem(vaultStorage);
        vaultEmit('accountsChanged',[]);
        return null;
      }
      const connect=method==='eth_requestAccounts'||method==='wallet_requestPermissions';
      const pair=await resolveVault(connect);
      if(method==='eth_accounts')return pair?[pair.account]:[];
      if(method==='wallet_getPermissions')return pair?[{parentCapability:'eth_accounts'}]:[];
      if(!pair)throw fail('Connect the Ethereum wallet paired with a KeelQ vault on Base.');
      if(connect){vaultEmit('accountsChanged',[pair.account]);return method==='eth_requestAccounts'?[pair.account]:[{parentCapability:'eth_accounts'}];}
      if(method==='wallet_switchEthereumChain'&&BigInt(params[0]?.chainId??0)===chainId)return null;
      if(method==='personal_sign'&&lower(params[1])===lower(pair.account)){
        const result=await vaultReview(pair,{kind:'vault-login',raw:params[0]});
        return result.signature;
      }
      if(method==='eth_signTypedData_v4'&&lower(params[0])===lower(pair.account)){
        const typed=typeof params[1]==='string'?params[1]:JSON.stringify(params[1]);
        const result=await vaultReview(pair,{kind:'vault-listing',typed});
        return result.signature;
      }
      if(method==='eth_sendTransaction'){
        const tx=params[0], data=lower(tx?.data), collection=lower(tx?.to);
        if(lower(tx?.from)!==lower(pair.account)||BigInt(tx?.value??0)!==0n)
          throw fail('This transaction does not match the connected vault.');
        if(collection===seaport&&data.startsWith('0xfd9f1e10')){
          const result=await vaultReview(pair,{kind:'vault-cancel',data});
          return result.hash;
        }
        const selector=data.slice(0,10);
        if(!addressPattern.test(collection)||!/^0x[0-9a-f]{136}$/.test(data)||!/^0{24}$/.test(data.slice(10,34))||
           ![collectionApproval,tokenApproval].includes(selector))throw fail('Choose an OpenSea approval or cancellation for the vault.');
        const collectionWide=selector===collectionApproval;
        const operand=BigInt('0x'+data.slice(74));
        const operator='0x'+data.slice(34,74);
        const approved=collectionWide?operand===1n:BigInt(operator)!==0n;
        if((collectionWide&&operand>1n)||(operator!==openSeaConduit&&(collectionWide||approved)))
          throw fail('This approval targets a different marketplace operator.');
        const tokenId=collectionWide?currentItem(collection,pair.account)?.tokenId:operand.toString();
        if(!tokenId)throw fail('Open the NFT item page to authorize its collection approval.');
        const result=await vaultReview(pair,{kind:'vault-approval',collection,tokenId,operator:openSeaConduit,collectionWide,approved});
        return result.hash;
      }
      if(['eth_call','eth_getBalance','eth_getCode','eth_getTransactionReceipt','eth_getTransactionByHash','eth_blockNumber',
          'eth_getBlockByNumber','eth_estimateGas','eth_gasPrice','eth_feeHistory','eth_maxPriorityFeePerGas'].includes(method))
        return pair.call(method,params);
      throw fail('OpenSea requested an unsupported vault wallet method.',4200);
    },
    on(event,listener){
      if(!vaultListeners.has(event))vaultListeners.set(event,new Set());
      vaultListeners.get(event).add(listener);
      return this;
    },
    removeListener(event,listener){vaultListeners.get(event)?.delete(listener);return this;},
  });
  window.addEventListener('eip6963:requestProvider',()=>{if(vaultAdvertised&&vaultInfo)announce(vaultInfo);});
  window.addEventListener('eip6963:requestProvider',()=>{
    for(const wallet of approvalWallets.keys()){
      const fallback=entries.get(wallet);
      if(fallback)announce(fallback);
    }
  });
  wallets.observe(({provider:wallet,info,request:original,id})=>{
    const label=typeof info?.name==='string'?info.name.slice(0,48):'Browser wallet';
    const call=(method,params=[])=>original({method,params});
    const check=async account=>{
      const [chain,accounts]=await Promise.all([call('eth_chainId'),call('eth_accounts')]);
      if(BigInt(chain)!==chainId||!lower(account)||lower(accounts[0])!==lower(account))
        throw fail('Select the NFT owner on Base in your wallet.');
    };
    let inFlight=false;
    async function authorize(account,payload,dispatchApproval) {
      if(inFlight)throw fail('Finish the existing KeelQ review first.');
      const walletGator=payload.collection===gator.collection;
      const target=walletGator&&payload.kind==='listing'?gator.gate:payload.collection;
      const activation=walletGator?'0x351ff34a':'0xdbcac1ce';
      const authorized=walletGator?(payload.kind==='listing'?'0x75eb7ffd':'0x095ea7b3'):
        payload.kind==='listing'?'0x3f6d62f0':'0xb7d637ea';
      let submittedHash;
      inFlight=true;
      try {
        await check(account);
        if(walletGator){
          const actual=await call('eth_call',[{to:gator.collection,data:'0x098144d4'},'latest']);
          if(!/^0x[0-9a-f]{64}$/i.test(actual)||lower('0x'+actual.slice(-40))!==gator.gate)
            throw fail('The TokenGators quantum validator is inactive on Base.');
        }
        const evidence=await review({...payload,account},async (method,params)=>{
          await check(account);
          const source=method==='personal_sign'?params[1]:params[0]?.from;
          if(lower(source)!==lower(account))throw fail('The wallet account changed during review.');
          if(method==='personal_sign'&&!(typeof params[0]==='string'&&params[0].startsWith('KeelQ')))
            throw fail('KeelQ returned an unexpected review message.');
          if(method==='eth_sendTransaction'){
            const selector=lower(params[0]?.data).slice(0,10);
            if(lower(params[0]?.to)!==lower(target)||BigInt(params[0]?.value??0)!==0n||
              ![authorized,activation].includes(selector))throw fail('KeelQ returned an unexpected NFT transaction.');
            if(selector===authorized){
              submittedHash=dispatchApproval?await dispatchApproval(params[0],async()=>{
                await check(account);
                return call(method,params);
              }):await call(method,params);
              return submittedHash;
            }
          }
          return call(method,params);
        });
        await check(account);
        if(!/^0x[0-9a-f]{64}$/i.test(evidence?.hash)||lower(evidence.hash)!==lower(submittedHash))
          throw fail('KeelQ did not confirm the authorization submitted by this wallet.');
        const [receipt,mined]=await Promise.all([call('eth_getTransactionReceipt',[evidence.hash]),
          call('eth_getTransactionByHash',[evidence.hash])]);
        const to=lower(receipt?.to),input=lower(mined?.input??mined?.data);
        const walletTopic='0x'+lower(account).slice(2).padStart(64,'0');
        const direct=to===lower(target)&&input.startsWith(authorized);
        const delegated=to===delegationManager&&input.startsWith('0xcef6d209')&&receipt.logs?.some(log=>
          lower(log.address)===delegationManager&&lower(log.topics[0])===redeemedDelegation&&
          lower(log.topics[1])===walletTopic&&lower(log.topics[2])===walletTopic);
        if(!receipt||BigInt(receipt.status)!==1n||lower(receipt.from)!==lower(account)||!(direct||delegated))
          throw fail('The authorization receipt does not match this wallet and collection.');
        return evidence.hash;
      } finally {inFlight=false;}
    }
    const provider=Object.freeze({
      async request(request) {
        const {method,params=[]}=request;
        if(wallets.connectionRequest(method)){
          const result=await original(request);
          wallets.note(wallet);
          return result;
        }
        if(method==='eth_estimateGas'){
          const intent=approvalIntent(params[0]);
          if(intent)return estimateApproval(intent,wallet);
        }
        if(method==='eth_sendTransaction'){
          const flow=nativeApproval;
          if(flow?.path===location.pathname&&matchesApproval(params[0],flow)){
            await check(params[0].from);
            await flow.estimate.promise;
            if(flow.wallet!==wallet)throw fail('The wallet changed during the KeelQ approval. Reopen the listing review.');
            flow.submit();
            return flow.result.promise;
          }
          const tx=params[0],collection=lower(tx?.to), data=lower(tx?.data), selector=data.slice(0,10);
          if(collection===seaport&&purchaseMethods.has(selector)&&Array.isArray(params)&&params.length===1&&
            addressPattern.test(tx.from)&&await call('eth_chainId').then(network=>BigInt(network)===chainId)){
            await check(tx.from);
            const value='0x'+BigInt(tx.value??0).toString(16);
            const prepared=await review({payer:tx.from,data,value},undefined,'nftCheckout');
            if(prepared){
              // Only the static recipient word of fulfillAdvancedOrder can change.
              const offset=10+3*64;
              if(selector!=='0xe7acab24'||!addressPattern.test(prepared.account)||
                prepared.data!==data.slice(0,offset)+lower(prepared.account).slice(2).padStart(64,'0')+data.slice(offset+64))
                throw fail('KeelQ could not verify the exact NFT recipient change.');
              await check(tx.from);
              return original({...request,params:[{...tx,data:prepared.data}]});
            }
          }
          if((collections.has(collection)||collection===gator.collection)&&(selector===collectionApproval||selector===tokenApproval)){
            if(!/^0x[0-9a-f]{136}$/.test(data)||!/^0{24}$/.test(data.slice(10,34))||BigInt(tx.value??0)!==0n)
              throw fail('Invalid NFT approval request.');
            const operator='0x'+data.slice(34,74), operand=BigInt('0x'+data.slice(74));
            if(BigInt(operator)===0n||(selector===collectionApproval&&operand===0n))return original(request);
            if(selector===collectionApproval&&operand!==1n)throw fail('Invalid collection approval request.');
            const tokenId=selector===tokenApproval?String(operand):currentItem(collection,tx.from)?.tokenId;
            if(tokenId===undefined)throw fail('OpenSea has not identified the NFT for this approval.');
            return authorize(tx.from,{kind:'approval',collection,tokenId,operator,
              scope:selector===collectionApproval&&collection!==gator.collection?'collection':'token'});
          }
        }
        if(/^eth_signTypedData(?:_v[134])?$/.test(method)){
          let typed;
          try{typed=typeof params[1]==='string'?JSON.parse(params[1]):params[1];}catch{return original(request);}
          const offers=typed?.message?.offer;
          const item=Array.isArray(offers)&&offers.find(part=>collections.has(lower(part?.token))||lower(part?.token)===gator.collection);
          if(item){
            if(method!=='eth_signTypedData_v4'||typed.primaryType!=='OrderComponents'||offers.length!==1)
              throw fail('KeelQ accepts single-NFT Seaport listings.');
            const snapshot=JSON.stringify(typed);
            await authorize(params[0],{kind:'listing',collection:lower(item.token),tokenId:String(item.identifierOrCriteria),typed:snapshot});
            return call(method,[params[0],snapshot]);
          }
        }
        return original(request);
      },
      on(event,listener){wallet.on?.(event,listener);return this;},
      removeListener(event,listener){wallet.removeListener?.(event,listener);return this;},
    });
    const entry=Object.freeze({info:Object.freeze({...info,uuid:crypto.randomUUID(),name:'KeelQ + '+label,
      rdns:info?.rdns==='io.metamask'?'io.onkeel.metamask':'io.onkeel.wallet.'+id}),provider});
    entries.set(wallet,null);
    approvalWallets.set(wallet,{call,authorize,label});
    wallet.on?.('accountsChanged',accounts=>{
      if(selectedVault?.call===call&&lower(accounts?.[0])!==lower(selectedVault.payer)){
        selectedVault=undefined;
        sessionStorage.removeItem(vaultStorage);
        vaultEmit('accountsChanged',[]);
      }
    });
    if(!vaultInfo){
      vaultInfo=Object.freeze({info:Object.freeze({uuid:crypto.randomUUID(),name:'KeelQ Vault',
        icon:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAB1ElEQVR42nWSz2oTYRTF773fN0mEmcmkaQtJEEyaqNsqVsSHEH0A6SK48M/St9C9unIhgn2PooLaKkwDWhONDNWQCWkmmelMvj8uSmo6sXd7f4dzz+WgaTlwehBxOp0CgGEYWuvUlhbpOI6r1Qu1WjWOY0RMASyTzc3TSTItl4q3bj+6ePma9+vzcBhwzs90IGLx0aTZ3CS+pLTdbG7GRyERO0uAUkwyuWK93nAc03Gser2RPbcixGRewGfHkEgOK/V7QpfKJbt7kEVUlbJRrj1kcOC1X3Ajr7WaOSBJEZqF9craA9/bCsaJUlJrFQRJ33tTWbtvOlekCAHpxEEDaKLMz9YTEbv+YBKMpkpDfyBEvNf9+pSxzDEzc9AASFKGhZWNKMKPH94CckS+8+l9FIGzvCFFBIDzoTVRNhrvSxlduvq81xsoOdYq7PUGjfVnUkTh+BuxHGj9LzQAIrL9L4/t1bsKz9+8vqy1ft0pj/xtr/+KmJX+0vFZ3Cj8/vGyvXrDsu8QYuf7uz/dbTtfVEouCgAAlJKmtdRqtVzXJSLX3TOtwjydFgAAY3g4DHZ3dpEoGI3svJMSnOrSSRrf9zud9iQMGVto53/rLYQAAM75Yr3/Ao6y2UISCqGxAAAAAElFTkSuQmCC',
        rdns:'io.onkeel.vault'}),provider:vaultProvider});
      if(vaultAdvertised)announce(vaultInfo);
    }
    // The added connector remains available for providers that keep request read-only.
    // A writable provider also uses the inline review through its normal wallet picker entry.
    try{
      const descriptor=Object.getOwnPropertyDescriptor(wallet,'request');
      if(!descriptor||descriptor.configurable||descriptor.writable)
        Object.defineProperty(wallet,'request',{value:provider.request,enumerable:descriptor?.enumerable??false,
          writable:descriptor?.writable??true,configurable:descriptor?.configurable??true});
    }catch{}
    if(wallet.request!==provider.request&&info?.icon){
      entries.set(wallet,entry);
      announce(entry);
    }
  });
  window.dispatchEvent(new Event('eip6963:requestProvider'));
})();
