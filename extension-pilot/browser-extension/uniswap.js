(() => {
  if(window!==window.top||location.origin!=='https://app.uniswap.org')return;
  const channel='keelq-market-browser-v1';
  const unifiedFactory='__KEELQ_UNIFIED_VAULT_FACTORY__';
  const factory='__KEELQ_ERC20_FACTORY__';
  const quoteHosts=new Set(['trade-api.gateway.uniswap.org','api.uniswap.org','rpc.uniswap.org',
    'trading-api-labs.interface.gateway.uniswap.org','interface.gateway.uniswap.org']);
  const lower=value=>typeof value==='string'?value.toLowerCase():'';
  const address=value=>/^0x[0-9a-f]{40}$/.test(lower(value));
  if(!address(factory))return;
  const uint=value=>typeof value==='string'&&/^\d{1,78}$/.test(value)&&BigInt(value)>0n&&BigInt(value)<2n**256n;
  const accountWord=value=>value.slice(2).padStart(64,'0');
  const wallets=window[Symbol.for('keelq:injected-wallets')], pending=new Map();
  const buttonSelector='button[data-testid="review-swap"],button[data-testid="swap-button"],button[data-testid="confirm-swap-button"]';
  const siteChainKey=Symbol.for('keelq:uniswap-site-chain');
  let candidate,temporaryButton,swapBusy=false,sequence=0,epoch=0,latestStarted=0,latestReceived=0,activePair,sourceLookup,lastQuote;
  let preferredVaultAccount;

  wallets.observe(({provider,request})=>{
    try{
      const descriptor=Object.getOwnPropertyDescriptor(provider,'request');
      if(descriptor&&!descriptor.configurable&&!descriptor.writable)return;
      Object.defineProperty(provider,'request',{...descriptor,value:async query=>{
        const result=await request(query);
        if(wallets.connectionRequest(query.method))wallets.note(provider);
        return result;
      }});
    }catch{ /* Immutable providers can still be selected by their connected account. */ }
  });
  const connectedWallet=async account=>(await wallets.resolve(account)).provider;
  async function registeredTarget(wallet,account,trade,mode,unified){
    if(unified&&!address(unifiedFactory))throw Error('The deterministic Base vault is unavailable in this extension build.');
    const data=unified?'0x27a4e1ab'+accountWord(account):mode==='wallet'?'0x9ed55403'+accountWord(account)+accountWord(trade.tokenIn):
      '0x0709df45'+accountWord(account);
    const result=lower(await wallet.request({method:'eth_call',params:[{to:unified?unifiedFactory:factory,data},'latest']}));
    if(!/^0x0{24}[0-9a-f]{40}$/.test(result))throw Error('The Base wallet could not verify the KeelQ account.');
    return '0x'+result.slice(-40);
  }
  function relay(action,payload,wallet){
    const id=crypto.randomUUID();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(Error('The KeelQ request expired.'));},wallet?240000:12000);
      pending.set(id,{resolve,reject,timer,wallet,payload});
      window.postMessage({channel,action,id,payload},location.origin);
    });
  }
  // The review frame can only request this exact, zero-value swap from the
  // previously resolved quantum account. Approval and permit calls stay out of this flow.
  function reviewedRecipient(tx,job){
    const {account,target,trade}=job.payload;
    const data=lower(tx?.data);
    if(lower(tx?.from)!==account||lower(tx?.to)!==target||!/^0x090d879e[0-9a-f]+$/.test(data)||
      data.length<10+8*64||!['0x0','0x00','0'].includes(tx.value??'0x0'))return;
    const words=data.slice(10).match(/.{64}/g);
    const matches=words[0]===accountWord(trade.tokenIn)&&words[1]===accountWord(trade.tokenOut)&&/^0{24}[0-9a-f]{40}$/.test(words[2])&&
      BigInt('0x'+words[3])===BigInt(trade.fee)&&BigInt('0x'+words[4])===BigInt(trade.amountIn)&&
      BigInt('0x'+words[5])===BigInt(trade.minAmountOut)&&BigInt('0x'+words[7])===256n;
    if(matches)return '0x'+words[2].slice(24);
  }
  window.addEventListener('message',async event=>{
    const {channel:topic,action,id,request,method,params,result,error}=event.data??{};
    if(event.source!==window||event.origin!==location.origin||topic!==channel)return;
    if(action==='swapSourceChanged'){
      const next=event.data.source===true?lower(event.data.account):undefined;
      if(next===preferredVaultAccount)return;
      const previous=preferredVaultAccount;
      preferredVaultAccount=next;
      if(!lastQuote||lastQuote.epoch!==epoch||lastQuote.route!==location.href||
        ![previous,next].includes(lastQuote.account)||Date.now()>=lastQuote.expires)return;
      const {input,response}=lastQuote;
      epoch++;
      clearCandidate();
      sourceLookup=undefined;
      const revision=++sequence;
      latestStarted=revision;
      void readQuote(input,response,revision,epoch).catch(()=>{});
    }else if(action==='response'){
      const job=pending.get(id);
      if(!job)return;
      pending.delete(id);clearTimeout(job.timer);
      if(error)job.reject(Error(error.message));else job.resolve(result);
    }else if(action==='walletStep'){
      const job=pending.get(request);
      if(!job?.wallet||method!=='eth_sendTransaction')return;
      let payload;
      try{
        const recipient=reviewedRecipient(params?.[0],job);
        if(job.submitting||!recipient)
          throw Error('The wallet or swap terms changed after review.');
        job.submitting=true;
        if((await connectedWallet(job.payload.account))!==job.wallet)
          throw Error('The connected wallet changed after review.');
        const {account,trade,mode,target,unified,unifiedRecipient}=job.payload;
        if(await registeredTarget(job.wallet,account,trade,mode,unified)!==target)
          throw Error('The Base transaction target does not match the registered quantum account.');
        if(recipient!==account&&(recipient==='0x'+'0'.repeat(40)||
          recipient!==await registeredTarget(job.wallet,account,trade,'vault',unifiedRecipient)))
          throw Error('The swap recipient is neither your wallet nor its registered vault.');
        payload={result:await job.wallet.request({method,params})};
      }catch(error){payload={error:{message:error.message,code:error.code}};}
      window.postMessage({channel,action:'walletResult',id,payload},location.origin);
    }
  });

  function normalize(input,response){
    const q=response?.quote;
    if(input?.type!=='EXACT_INPUT'||input.tokenInChainId!==8453||input.tokenOutChainId!==8453||
      response?.routing!=='CLASSIC'||!address(input.swapper)||!address(input.tokenIn)||!address(input.tokenOut)||
      lower(input.tokenIn)===lower(input.tokenOut)||!uint(input.amount)||!q)return;
    const account=lower(input.swapper),tokenIn=lower(input.tokenIn),tokenOut=lower(input.tokenOut);
    if(input.recipient&&lower(input.recipient)!==account)return;
    if(q.swapper&&lower(q.swapper)!==account)return;
    if(lower(q.input?.token)!==tokenIn||q.input.amount!==input.amount||lower(q.output?.token)!==tokenOut)return;
    const routes=q.route, pool=routes?.[0]?.[0];
    if(!Array.isArray(routes)||routes.length!==1||routes[0].length!==1||pool?.type!=='v3-pool'||
      !address(pool.address)||lower(pool.tokenIn?.address)!==tokenIn||lower(pool.tokenOut?.address)!==tokenOut)return;
    const output=Array.isArray(q.aggregatedOutputs)&&q.aggregatedOutputs.length?q.aggregatedOutputs[0]:q.output;
    if(q.aggregatedOutputs?.length>1||Number(q.portionBips??0)!==0||
      (output.recipient&&lower(output.recipient)!==account)||lower(output.token)!==tokenOut)return;
    const minAmountOut=output.minAmount??output.minimumAmount??q.output.minimumAmount;
    if(!uint(minAmountOut)||!uint(q.output.amount)||BigInt(minAmountOut)>BigInt(q.output.amount))return;
    const fee=Number(pool.fee);
    if(![100,500,3000,10000].includes(fee))return;
    return {account,trade:{tokenIn,tokenOut,pool:lower(pool.address),amountIn:input.amount,minAmountOut,fee}};
  }
  function clearCandidate(){
    candidate=undefined;
    if(document.documentElement)delete document.documentElement.dataset.keelqSwapSource;
    document.querySelector('#keelq-swap-status[data-keelq-vault-balance]')?.remove();
    if(temporaryButton){
      const {button,label,ariaLabel,ariaDisabled}=temporaryButton;
      if(button.isConnected&&button.textContent.trim()===label){
        button.disabled=true;
        if(ariaDisabled===null)button.removeAttribute('aria-disabled');
        else button.setAttribute('aria-disabled',ariaDisabled);
      }
      if(ariaLabel===null)button.removeAttribute('aria-label');
      else button.setAttribute('aria-label',ariaLabel);
      delete button.dataset.keelqVault;
      temporaryButton=undefined;
    }
  }
  const quoteKey=input=>[input?.type,input?.swapper,input?.tokenIn,input?.tokenOut,input?.amount,
    input?.tokenInChainId,input?.tokenOutChainId,input?.recipient,input?.slippageTolerance,input?.autoSlippage,
    input?.protocols?.join(',')].join('|').toLowerCase();
  async function readQuote(input,response,revision,revisionEpoch){
    if(revisionEpoch!==epoch||activePair!==quoteKey(input)||revision<latestReceived||swapBusy)return;
    latestReceived=revision;
    const parsed=normalize(input,response);
    if(!parsed){lastQuote=undefined;wallets.setVenueAccount(undefined);clearCandidate();return;}
    wallets.setVenueAccount(parsed.account);
    lastQuote={input,response,account:parsed.account,epoch:revisionEpoch,route:location.href,expires:Date.now()+30000};
    const key=[parsed.account,parsed.trade.tokenIn,parsed.trade.amountIn].join('|');
    if(sourceLookup?.key!==key||sourceLookup.expires<Date.now()){
      const result=relay('swapSource',{account:parsed.account,tokenIn:parsed.trade.tokenIn,amountIn:parsed.trade.amountIn});
      sourceLookup={key,result,expires:Date.now()+6000};
    }
    const source=await sourceLookup.result;
    if(revisionEpoch!==epoch||revision!==latestReceived||activePair!==quoteKey(input)||swapBusy)return;
    if(!source||!address(source.account)||!['wallet','vault'].includes(source.mode)){clearCandidate();return;}
    candidate={...parsed,mode:source.mode,unified:source.unified===true,unifiedRecipient:source.unifiedRecipient===true,target:lower(source.account),expires:Date.now()+30000,route:location.href};
    document.documentElement.dataset.keelqSwapSource=source.mode;
    exposeVaultBalance();
  }
  const originalFetch=window.fetch.bind(window);
  window.fetch=function(request,options){
    let url,body;
    try{
      url=new URL(request instanceof Request?request.url:String(request),location.href);
      const apiQuote=quoteHosts.has(url.hostname)&&/^\/(?:v[0-9]+\/)?quote\/?$/.test(url.pathname);
      const webQuote=url.origin===location.origin&&/^\/entry-gateway\/(?:prod\/)?(?:v[0-9]+\/)?quote\/?$/.test(url.pathname);
      if(url.protocol!=='https:'||!(apiQuote||webQuote))
        return originalFetch(request,options);
      body=typeof options?.body==='string'?Promise.resolve(options.body):
        request instanceof Request?request.clone().text():null;
    }catch{return originalFetch(request,options);}
    const revision=++sequence,revisionEpoch=epoch;
    const output=originalFetch(request,options);
    if(body){
      const requestBody=body.then(raw=>{
        const input=JSON.parse(raw);
        if(revisionEpoch===epoch&&revision>=latestStarted){
          latestStarted=revision;
          if(Number.isSafeInteger(input?.tokenInChainId))
            window[siteChainKey]={chain:input.tokenInChainId,url:location.href,until:Date.now()+45000};
          window[Symbol.for('keelq:uniswap-native-quote')]?.(input);
          const key=quoteKey(input);
          if(activePair!==key){clearCandidate();activePair=key;}
        }
        return input;
      });
      void Promise.all([requestBody,output.then(r=>r.ok?r.clone().json():null)])
        .then(([input,result])=>readQuote(input,result,revision,revisionEpoch)).catch(()=>{});
    }
    return output;
  };

  function notice(message,vaultBalance=false) {
    let output=document.getElementById('keelq-swap-status');
    if(!output){
      output=document.createElement('aside');
      output.id='keelq-swap-status';output.setAttribute('role','status');
      Object.assign(output.style,{position:'fixed',right:'20px',bottom:'20px',zIndex:'2147483646',padding:'12px 16px',
        maxWidth:'min(360px, calc(100vw - 40px))',borderRadius:'10px',color:'#fff',background:'#151b2b',
        boxShadow:'0 8px 24px #0005',font:'500 14px/1.45 system-ui,sans-serif'});
      document.documentElement.append(output);
    }
    output.toggleAttribute('data-keelq-vault-balance',vaultBalance);
    output.textContent=message;
  }
  function exposeVaultBalance(){
    if(!candidate||candidate.expires<Date.now()||candidate.route!==location.href){clearCandidate();return;}
    if(candidate.mode!=='vault')return;
    const button=document.querySelector(buttonSelector);
    if(button?.disabled&&/^insufficient(?: .+)? balance$/i.test(button.textContent.trim())){
      temporaryButton={button,label:button.textContent.trim(),ariaLabel:button.getAttribute('aria-label'),
        ariaDisabled:button.getAttribute('aria-disabled')};
      button.disabled=false;
      button.setAttribute('aria-disabled','false');
      button.setAttribute('aria-label','Swap from KeelQ vault');
      button.dataset.keelqVault='true';
      notice('KeelQ found enough tokens in your vault. Select the swap button to review.',true);
    }
  }
  function watch(){
    new MutationObserver(exposeVaultBalance).observe(document.documentElement,{childList:true,subtree:true});
  }
  if(document.documentElement)watch();else document.addEventListener('DOMContentLoaded',watch,{once:true});
  addEventListener('input',event=>{
    if(event.composedPath().some(node=>node?.id==='keelq-vault-offer'))return;
    epoch++;
    delete window[siteChainKey];
    lastQuote=undefined;
    clearCandidate();
  },true);
  function quoteForButton(button){
    const quote=candidate;
    if(!button?.matches(buttonSelector)||!quote||quote.expires<Date.now()||quote.route!==location.href||
      (!/^(?:review|(?:(?:confirm|review) )?swap)$/i.test(button.textContent.trim())&&temporaryButton?.button!==button))return;
    return quote;
  }
  Object.defineProperty(window,Symbol.for('keelq:uniswap-quantum-quote'),{value:quoteForButton});
  addEventListener('click',async event=>{
    const button=event.target instanceof Element&&event.target.closest(buttonSelector);
    const quote=quoteForButton(button);
    if(!event.isTrusted||!quote)return;
    event.preventDefault();event.stopImmediatePropagation();
    if(swapBusy)return;
    swapBusy=true;
    document.getElementById('keelq-swap-status')?.remove();
    epoch++;clearCandidate();
    try{
      const wallet=await connectedWallet(quote.account);
      if(await registeredTarget(wallet,quote.account,quote.trade,quote.mode,quote.unified)!==quote.target)
        throw Error('The swap source does not match the registered quantum account.');
      await relay('request',{kind:'swap',account:quote.account,trade:quote.trade,mode:quote.mode,target:quote.target,unified:quote.unified,unifiedRecipient:quote.unifiedRecipient},wallet);
    }catch(error){notice(error.message);}
    finally{swapBusy=false;}
  },true);
})();
