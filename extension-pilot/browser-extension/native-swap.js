(() => {
  if(window!==window.top)return;
  const market=location.origin==='https://opensea.io';
  if(!market&&location.origin!=='https://app.uniswap.org')return;
  const site=market?'OpenSea':'Uniswap';
  const factory='__KEELQ_NATIVE_SWAP_FACTORY__';
  const channel='keelq-market-browser-v1';
  const walletRegistry=window[Symbol.for('keelq:injected-wallets')];
  const zero='0x'+'0'.repeat(40);
  const baseUsdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
  const address=value=>typeof value==='string'&&/^0x[a-f0-9]{40}$/i.test(value);
  if(!address(factory)||!walletRegistry)return;

  const pending=new Map();
  const swapButton=market?'button[data-swap-cta]':
    'button[data-testid="review-swap"],button[data-testid="swap-button"],button[data-testid="confirm-swap-button"]';
  const walletBalanceLabel=/^(?:insufficient(?: .+)? (?:balance|funds)|not enough [a-z0-9._-]+)$/i;
  const swapLabel=/^(?:review|(?:(?:review|confirm) )?swap)$/i;
  const matchingQuote=Symbol.for('keelq:uniswap-quantum-quote');
  const word=value=>value.toLowerCase().slice(2).padStart(64,'0');
  let source,observed,uniswapQuote,revision=0,busy=false,checking=false,enabledButton,vaultConnected=false;
  let walletWarning;
  let vaultOwner, balanceRequest, balanceLabel;
  let openSeaBalance;
  let uniswapPicker;
  const amountButtons=new Map();
  let reviewStyles=[];
  let coveredSellPanel;
  const inputSelector='input[data-testid="amount-input-in"]';
  const fractionSelector=market?'button[role="switch"]':'button[data-testid="set-max-input"]';

  if(!market){
    const colors=new CSSStyleSheet();
    colors.replaceSync(`
      [data-keelq-sell-covered] ${inputSelector} { color: var(--neutral1, CanvasText) !important; }
      [data-keelq-sell-covered] [data-keelq-vault-balance] {
        color: var(--stext-neutral2, var(--neutral2, CanvasText)) !important;
      }
    `);
    document.adoptedStyleSheets=[...document.adoptedStyleSheets,colors];
  }

  function uniswapControl(side){
    const control=document.querySelector('[data-testid="choose-'+side+'-token"]');
    const network=control?.querySelector('[data-testid^="network-logo-"]')?.getAttribute('data-testid');
    const symbol=control?.querySelector('[data-testid="choose-'+side+'-token-label"]')?.textContent.trim();
    const logo=control?.querySelector('[data-testid="token-logo"] > img')?.getAttribute('src');
    return {network,symbol,logo};
  }

  function knownUniswapAsset({network,symbol,logo}){
    if(network!=='network-logo-8453'||!logo)return;
    let image;
    try{image=new URL(logo,location.origin);}catch{return;}
    if(symbol==='ETH'&&image.origin==='https://cdn.app.uniswap.org'&&/^\/assets\/eth-logo-[\w-]+\.png$/.test(image.pathname))
      return zero;
    if(symbol==='USDC'&&image.origin==='https://coin-images.coingecko.com'&&image.pathname==='/coins/images/6319/large/USDC.png')
      return baseUsdc;
  }

  const uniswapControlsKey=()=>JSON.stringify([uniswapControl('input'),uniswapControl('output')]);
  function selectedUniswapAsset(side){
    const selection=uniswapControl(side);
    if(selection.network!=='network-logo-8453')return;
    return knownUniswapAsset(selection)??(uniswapQuote?.controls===uniswapControlsKey()?
      (side==='input'?uniswapQuote.tokenIn:uniswapQuote.tokenOut):undefined);
  }

  function balanceInput(){
    if(location.pathname!=='/swap'||!vaultOwner)return;
    const query=new URLSearchParams(location.search);
    if(market){
      const token=query.get('fromAddress')?.toLowerCase(),output=query.get('toAddress')?.toLowerCase();
      if(query.get('fromChain')!=='base'||query.get('toChain')!=='base'||!address(token)||!address(output)||
        (token===zero)===(output===zero))return;
      const panel=document.querySelector(swapButton)?.closest('form');
      const input=panel?.querySelector('input[placeholder="0"]');
      if(input)return {input,panel,token,key:vaultOwner+':'+token};
      return;
    }
    const input=document.querySelector(inputSelector);
    const panel=input?.closest('[role="button"]');
    if(!panel)return;
    const token=selectedUniswapAsset('input');
    if(!address(token))return;
    return {input,panel,token,key:vaultOwner+':'+token};
  }

  function formatUnits(amount,decimals){
    const value=String(amount).padStart(decimals+1,'0');
    if(!decimals)return value;
    const fraction=value.slice(-decimals).replace(/0+$/,'');
    return value.slice(0,-decimals)+(fraction?'.'+fraction:'');
  }

  function rawUnits(amount,decimals){
    if(!amount||!/^\d{0,18}(\.\d{1,18})?$/.test(amount))return;
    const [units,part='']=amount.split('.');
    if(part.length<=decimals)return BigInt((units||'0')+part.padEnd(decimals,'0'));
  }

  function paintSellCoverage(selected,balance){
    const units=balance&&rawUnits(selected.input.value,balance.decimals);
    const panel=units>0n&&units<=BigInt(balance.amount)?selected.panel:undefined;
    if(coveredSellPanel===panel)return;
    coveredSellPanel?.removeAttribute('data-keelq-sell-covered');
    coveredSellPanel=panel;
    panel?.setAttribute('data-keelq-sell-covered','');
  }

  function restoreBalance(){
    paintSellCoverage();
    if(balanceLabel){
      balanceLabel.span.removeAttribute('data-keelq-vault-balance');
      if(balanceLabel.node.data===balanceLabel.value)balanceLabel.node.data=balanceLabel.original;
      if(!balanceLabel.whole&&balanceLabel.span.title==='Vault balance')balanceLabel.span.title=balanceLabel.title;
    }
    balanceLabel=undefined;
    restoreOpenSeaBalance();
    restoreAmountButtons();
  }

  function restoreOpenSeaBalance(){
    if(!openSeaBalance)return;
    const {amount,widget,text,display,original,label}=openSeaBalance;
    text.remove();
    widget.style.display=display;
    if(amount.getAttribute('aria-label')===label)amount.setAttribute('aria-label',original);
    openSeaBalance=undefined;
  }

  function renderOpenSeaBalance(panel,balance){
    const amounts=[...panel.querySelectorAll('button span[aria-label]>number-flow-react')].filter(widget=>{
      const amount=widget.parentElement;
      return /^\d+(?:\.\d+)?$/.test(amount.getAttribute('aria-label'))&&
        amount.parentElement.textContent.trim().endsWith(balance.symbol);
    });
    if(amounts.length!==1){restoreOpenSeaBalance();return;}
    const [widget]=amounts,amount=widget.parentElement,value=formatUnits(balance.amount,balance.decimals);
    if(openSeaBalance?.widget!==widget){
      restoreOpenSeaBalance();
      openSeaBalance={widget,amount,button:widget.closest('button'),text:document.createTextNode(''),
        display:widget.style.display,original:amount.getAttribute('aria-label')};
      amount.append(openSeaBalance.text);
    }
    if(amount.getAttribute('aria-label')!==openSeaBalance.label)
      openSeaBalance.original=amount.getAttribute('aria-label');
    openSeaBalance.text.data=value;
    openSeaBalance.label=value;
    widget.style.display='none';
    amount.setAttribute('aria-label',value);
  }

  function restoreAmountButtons(){
    for(const [button,previous] of amountButtons){
      if(button.getAttribute('aria-disabled')==='false'){
        if(previous.aria===null)button.removeAttribute('aria-disabled');
        else button.setAttribute('aria-disabled',previous.aria);
        if(previous.disabled)button.disabled=true;
      }
    }
    amountButtons.clear();
  }

  function renderBalance(selected,balance){
    if(balanceLabel&&!selected.panel.contains(balanceLabel.node))restoreBalance();
    paintSellCoverage(selected,balance);
    if(balanceLabel&&balanceLabel.node.data!==balanceLabel.value){
      balanceLabel.span.removeAttribute('data-keelq-vault-balance');
      balanceLabel=undefined;
    }
    if(!balanceLabel){
      const labels=[...selected.panel.querySelectorAll('span')].filter(span=>
        span.firstChild?.nodeType===Node.TEXT_NODE&&[...span.childNodes].every(node=>node.nodeType===Node.TEXT_NODE)&&
        /^[-–—\d]/.test(span.textContent.trim())&&span.textContent.trim().endsWith(' '+balance.symbol));
      if(labels.length!==1)return;
      const span=labels[0],node=span.firstChild;
      balanceLabel={node,original:node.data,whole:span.childNodes.length===1,span,title:span.title};
      span.setAttribute('data-keelq-vault-balance','');
    }
    const value=formatUnits(balance.amount,balance.decimals);
    balanceLabel.value=balanceLabel.whole?value+' '+balance.symbol+' · Vault':value;
    if(balanceLabel.node.data!==balanceLabel.value)balanceLabel.node.data=balanceLabel.value;
    if(!balanceLabel.whole)balanceLabel.span.title='Vault balance';
    if(BigInt(balance.amount)>0n){
      for(const button of selected.panel.querySelectorAll('button[data-testid="set-max-input"]')){
        if(button.disabled||button.getAttribute('aria-disabled')==='true'){
          if(!amountButtons.has(button))amountButtons.set(button,{disabled:button.disabled,aria:button.getAttribute('aria-disabled')});
          button.disabled=false;
          button.setAttribute('aria-disabled','false');
        }
      }
    }else restoreAmountButtons();
  }

  async function checkBalance(){
    const selected=balanceInput();
    if(!selected){restoreBalance();balanceRequest=undefined;return;}
    if(balanceRequest?.key!==selected.key){restoreBalance();balanceRequest=undefined;}
    if(!balanceRequest||Date.now()>=balanceRequest.expires){
      const request={key:selected.key,expires:Date.now()+15000,balance:balanceRequest?.balance};
      balanceRequest=request;
      try{
        const result=await relay('nativeSwapBalance',{account:vaultOwner,token:selected.token});
        if(balanceRequest!==request)return;
        request.balance=result?.asset?.toLowerCase()===selected.token&&/^\d{1,78}$/.test(result.amount)&&
          Number.isInteger(result.decimals)&&result.decimals>=0&&result.decimals<=18&&
          /^[\p{L}\p{N}._-]{1,16}$/u.test(result.symbol)?result:undefined;
      }catch{if(balanceRequest===request)request.balance=undefined;}
    }
    const current=balanceInput();
    if(current?.key!==balanceRequest?.key||!balanceRequest?.balance){restoreBalance();return;}
    if(market)renderOpenSeaBalance(current.panel,balanceRequest.balance);
    else renderBalance(current,balanceRequest.balance);
  }

  function restorePickerRow(entry){
    if(entry.number.data===entry.value)entry.number.data=entry.original;
    if(entry.fiat.style.display==='none')entry.fiat.style.display=entry.display;
  }

  function paintUniswapPicker(picker,header){
    const sections=[...picker.dialog.querySelectorAll('[data-testid^="section-header-"],[data-testid^="token-option-"]')];
    const start=sections.indexOf(header)+1;
    const rows=new Set();
    for(let index=start;index<sections.length;index++){
      const option=sections[index],id=option.getAttribute('data-testid');
      if(id.startsWith('section-header-'))break;
      const symbol=id==='token-option-8453-ETH'?'ETH':id==='token-option-8453-USDC'?'USDC':null;
      const balance=picker.balances?.get(symbol);
      if(!balance||!option.querySelector('[data-testid="network-logo-8453"]'))continue;
      if(symbol==='USDC'&&!/0x8335(?:\.\.\.|…)2913/i.test(option.textContent))continue;
      const fields=[...option.querySelectorAll('span')].filter(span=>
        span.childNodes.length===1&&span.firstChild.nodeType===Node.TEXT_NODE);
      const number=fields.findLast(span=>/^(?:<\s*)?[\d,.]+$/.test(span.textContent.trim()))?.firstChild;
      const fiat=fields.findLast(span=>/^<?\$/.test(span.textContent.trim()));
      if(!number||!fiat)continue;
      rows.add(option);
      let entry=picker.rows.get(option);
      if(!entry||entry.number!==number||entry.fiat!==fiat){
        if(entry)restorePickerRow(entry);
        entry={number,fiat,original:number.data,display:fiat.style.display};
        picker.rows.set(option,entry);
      }else if(number.data!==entry.value)entry.original=number.data;
      entry.value=formatUnits(balance.amount,balance.decimals);
      if(number.data!==entry.value)number.data=entry.value;
      if(fiat.style.display!=='none')fiat.style.display='none';
    }
    for(const [row,entry] of picker.rows){
      if(!rows.has(row)){restorePickerRow(entry);picker.rows.delete(row);}
    }
  }

  async function checkUniswapPicker(){
    if(market)return;
    const header=document.querySelector('[data-testid="section-header-yourTokens"]');
    const dialog=header?.closest('[role="dialog"]');
    if(!dialog||!header.getClientRects().length||!vaultOwner||location.pathname!=='/swap'){
      if(uniswapPicker)for(const entry of uniswapPicker.rows.values())restorePickerRow(entry);
      uniswapPicker=undefined;
      return;
    }
    if(uniswapPicker?.dialog!==dialog||uniswapPicker.owner!==vaultOwner){
      if(uniswapPicker)for(const entry of uniswapPicker.rows.values())restorePickerRow(entry);
      uniswapPicker={dialog,owner:vaultOwner,rows:new Map(),expires:0};
    }
    const picker=uniswapPicker;
    if(Date.now()>=picker.expires){
      picker.expires=Date.now()+12000;
      const data=await Promise.allSettled([zero,baseUsdc].map(token=>
        relay('nativeSwapBalance',{account:picker.owner,token})));
      if(uniswapPicker!==picker)return;
      picker.balances=new Map(data.flatMap((result,index)=>{
        const balance=result.status==='fulfilled'?result.value:null;
        const asset=index===0?zero:baseUsdc,symbol=index===0?'ETH':'USDC';
        return balance?.asset?.toLowerCase()===asset&&balance.symbol===symbol&&/^\d{1,78}$/.test(balance.amount)&&
          Number.isInteger(balance.decimals)&&balance.decimals>=0&&balance.decimals<=18?[[symbol,balance]]:[];
      }));
    }
    if(header.isConnected)paintUniswapPicker(picker,header);
  }

  function fields(button){
    if(location.pathname!=='/swap'||!button?.isConnected)return;
    const query=new URLSearchParams(location.search);
    const editable=market?button.closest('form')?.querySelector('input[placeholder="0"]'):
      document.querySelector('input[data-testid="amount-input-in"]');
    const amount=editable?.value;
    if(!amount||!/^\d{0,18}(\.\d{1,18})?$/.test(amount)||Number(amount)<=0)return;
    if(!market){
      const sell=balanceInput(),buy=selectedUniswapAsset('output');
      const balance=sell?.key===balanceRequest?.key?balanceRequest?.balance:null;
      if(balance&&address(buy)&&(sell.token===zero)!==(buy===zero)){
        const ethIn=sell.token===zero;
        const units=rawUnits(amount,balance.decimals);
        if(units===undefined)return;
        const rawAmount=units.toString();
        return {site,ethIn,token:ethIn?buy:sell.token,amount,rawAmount,swapper:vaultOwner};
      }
      if(!uniswapQuote||uniswapQuote.controls!==uniswapControlsKey()||uniswapQuote.url!==location.href||uniswapQuote.amountText!==amount||
        uniswapQuote.until<Date.now())return;
      return {site,ethIn:uniswapQuote.ethIn,token:uniswapQuote.token,amount,rawAmount:uniswapQuote.rawAmount,swapper:uniswapQuote.swapper};
    }
    if(query.get('fromChain')!=='base'||query.get('toChain')!=='base')return;
    const input=query.get('fromAddress')?.toLowerCase(),output=query.get('toAddress')?.toLowerCase();
    if(!address(input)||!address(output)||(input===zero)===(output===zero))return;
    const ethIn=input===zero;
    return {site,ethIn,token:ethIn?output:input,amount};
  }

  if(!market)Object.defineProperty(window,Symbol.for('keelq:uniswap-native-quote'),{value:input=>{
    const normalize=value=>value?.toUpperCase()==='NATIVE'||/^0xe{40}$/i.test(value)?zero:value?.toLowerCase();
    const tokenIn=normalize(input?.tokenIn),tokenOut=normalize(input?.tokenOut);
    const amountText=document.querySelector('input[data-testid="amount-input-in"]')?.value;
    if(input?.type!=='EXACT_INPUT'||input.tokenInChainId!==8453||input.tokenOutChainId!==8453||
      !address(tokenIn)||!address(tokenOut)||(tokenIn===zero)===(tokenOut===zero)||
      !address(input.swapper)||!/^\d{1,78}$/.test(input.amount)||!amountText){
      uniswapQuote=undefined;
      return;
    }
    const ethIn=tokenIn===zero;
    const shownIn=knownUniswapAsset(uniswapControl('input')),shownOut=knownUniswapAsset(uniswapControl('output'));
    if((shownIn&&shownIn!==tokenIn)||(shownOut&&shownOut!==tokenOut))return;
    uniswapQuote={ethIn,token:ethIn?tokenOut:tokenIn,tokenIn,tokenOut,controls:uniswapControlsKey(),swapper:input.swapper.toLowerCase(),rawAmount:input.amount,
      amountText,url:location.href,until:Date.now()+30000};
    void check();
  }});

  function relay(action,payload,job){
    const id=crypto.randomUUID();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(Error('KeelQ review expired.'));},job?240000:14000);
      pending.set(id,{resolve,reject,timer,job});
      window.postMessage({channel,action,id,payload},location.origin);
    });
  }

  async function wallet(){
    const connected=(await walletRegistry.connected()).filter(item=>item.chain===8453);
    if(connected.length!==1)return;
    const [{entry,account}]=connected;
    return {entry,account};
  }

  function restoreReviewStyle({element,name,previous,value}){
    if(element.style.getPropertyValue(name)===value)element.style.setProperty(name,previous);
  }

  function paintUniswapReview(button){
    const styles=[
      [button,'background-color','var(--accent1)'],
      [button,'cursor','pointer'],
      [button.querySelector('span')??button,'color','#fff'],
    ];
    const previous=reviewStyles;
    reviewStyles=styles.map(([element,name,value])=>{
      const entry=previous.find(style=>style.element===element&&style.name===name);
      const current=element.style.getPropertyValue(name);
      if(current!==value)element.style.setProperty(name,value);
      return {element,name,value,previous:current===value&&entry?entry.previous:current};
    });
    for(const entry of previous)
      if(!reviewStyles.some(style=>style.element===entry.element&&style.name===entry.name))restoreReviewStyle(entry);
  }

  function restore(){
    for(const entry of reviewStyles)restoreReviewStyle(entry);
    reviewStyles=[];
    if(walletWarning){
      const {element,visibility}=walletWarning;
      if(element.style.visibility==='hidden')element.style.visibility=visibility;
      walletWarning=undefined;
    }
    if(!enabledButton)return;
    const {button,aria,pointer,opacity,disabled,label,tabIndex}=enabledButton;
    if(button.dataset.keelqNativeSwap==='true'){
      button.disabled=disabled;
      if(aria===null)button.removeAttribute('aria-disabled');
      else button.setAttribute('aria-disabled',aria);
      button.style.pointerEvents=pointer;
      button.style.opacity=opacity;
      if(tabIndex===null)button.removeAttribute('tabindex');
      else button.setAttribute('tabindex',tabIndex);
      if(label&&label.node.data==='Review')label.node.data=label.original;
      delete button.dataset.keelqNativeSwap;
    }
    enabledButton=undefined;
  }

  function reset(){
    revision++;
    observed=undefined;
    source=undefined;
    restore();
  }

  function reveal(button){
    const labelText=button.textContent.trim();
    if(!swapLabel.test(labelText)&&!walletBalanceLabel.test(labelText))return;
    if(enabledButton&&enabledButton.button!==button)restore();
    const form=market?button.closest('form'):balanceInput()?.panel;
    const warning=[...(form?.querySelectorAll('span,p')??[])].find(element=>
      element.childElementCount===0&&walletBalanceLabel.test(element.textContent.trim()));
    const walletGate=button.disabled||button.getAttribute('aria-disabled')==='true'||Boolean(warning);
    if(!walletGate&&!enabledButton)return;
    if(!enabledButton)enabledButton={button,disabled:button.disabled,aria:button.getAttribute('aria-disabled'),
      pointer:button.style.pointerEvents,opacity:button.style.opacity,tabIndex:button.getAttribute('tabindex')};
    if(warning&&walletWarning?.element!==warning){
      if(walletWarning)walletWarning.element.style.visibility=walletWarning.visibility;
      walletWarning={element:warning,visibility:warning.style.visibility};
    }
    if(warning&&warning.style.visibility!=='hidden')warning.style.visibility='hidden';
    if(!market&&walletBalanceLabel.test(button.textContent.trim())){
      const label=[button,...button.querySelectorAll('span')].find(element=>
        element.childNodes.length===1&&element.firstChild.nodeType===Node.TEXT_NODE&&walletBalanceLabel.test(element.textContent.trim()));
      if(label){
        enabledButton.label={node:label.firstChild,original:label.firstChild.data};
        label.firstChild.data='Review';
      }
    }
    if(button.disabled)button.disabled=false;
    if(button.getAttribute('aria-disabled')!=='false')button.setAttribute('aria-disabled','false');
    if(button.tabIndex<0)button.tabIndex=0;
    if(button.style.pointerEvents!=='auto')button.style.pointerEvents='auto';
    if(button.style.opacity!=='1')button.style.opacity='1';
    if(button.dataset.keelqNativeSwap!=='true')button.dataset.keelqNativeSwap='true';
    if(!market)paintUniswapReview(button);
  }

  function stillCurrent(job,button=job?.button){
    return Boolean(job)&&job.button===button&&job.url===location.href&&
      JSON.stringify(fields(button))===JSON.stringify(job.trade);
  }

  async function check(){
    if(checking||busy)return;
    const button=document.querySelector(swapButton);
    const trade=fields(button);
    if(!trade){if(observed)reset();return;}
    checking=true;
    try{
      const connected=await wallet();
      if(!connected){reset();return;}
      const {account,entry}=connected;
      if(trade.swapper&&trade.swapper!==account){reset();return;}
      const key=JSON.stringify([location.href,trade,account,entry.id]);
      if(observed?.key===key&&observed?.button===button&&observed.until>Date.now()){
        if(source)reveal(button);
        return;
      }
      if(observed?.key!==key||observed?.button!==button)reset();
      observed={key,button,until:Date.now()+5000};
      const current=revision;
      const result=await relay('nativeSwapSource',{...trade,account});
      if(current!==revision||JSON.stringify(fields(button))!==JSON.stringify(trade))return;
      if(!result||!address(result.vault)||!address(result.adapter)||!/^\d{1,78}$/.test(result.amountIn)){
        source=undefined;
        restore();
        return;
      }
      source={...result,trade,button,entry,account,url:location.href};
      reveal(button);
    }catch{reset();}
    finally{checking=false;}
  }

  function showError(error){
    let notice=document.getElementById('keelq-native-swap-status');
    if(!notice){
      notice=document.createElement('aside');
      notice.id='keelq-native-swap-status';
      notice.setAttribute('role','status');
      Object.assign(notice.style,{position:'fixed',right:'20px',bottom:'20px',zIndex:'2147483646',
        maxWidth:'min(360px, calc(100vw - 40px))',padding:'12px 16px',borderRadius:'10px',
        color:'#fff',background:'#151b2b',font:'500 14px/1.45 system-ui,sans-serif'});
      document.documentElement.append(notice);
    }
    notice.textContent=error.message;
  }

  window.addEventListener('message',async event=>{
    const {channel:topic,action,id,request,method,params,result,error}=event.data??{};
    if(event.source!==window||event.origin!==location.origin||topic!==channel)return;
    if(action==='response'){
      const entry=pending.get(id);
      if(!entry)return;
      pending.delete(id);clearTimeout(entry.timer);
      if(error)entry.reject(Error(error.message));else entry.resolve(result);
    }else if(action==='swapSourceChanged'){
      vaultConnected=address(event.data.account)&&event.data.source===true;
      vaultOwner=vaultConnected?event.data.account.toLowerCase():undefined;
      void checkBalance();
      reset();void check();
    }
    else if(action==='walletStep'&&method==='eth_sendTransaction'){
      const job=pending.get(request)?.job;
      if(!job)return;
      let answer;
      try{
        const tx=params?.[0],data=tx?.data?.toLowerCase(),connected=await wallet();
        const encoded=data?.slice(10).match(/.{64}/g)??[];
        if(job.sending||location.href!==job.url||connected?.entry!==job.entry||
          connected.account!==job.account||tx?.from?.toLowerCase()!==job.account||
          tx?.to?.toLowerCase()!==factory||tx.value!=='0x0'||!data?.startsWith('0xac8a200c')||
          encoded[0]!==word(job.vault)||encoded[1]!==word(job.trade.token)||
          encoded[2]!==BigInt(job.amountIn).toString(16).padStart(64,'0')||
          encoded[6]!==Number(job.trade.ethIn).toString(16).padStart(64,'0'))
          throw Error('The connected wallet, vault, or native swap terms changed.');
        job.sending=true;
        answer={result:await connected.entry.request({method,params})};
      }catch(error){answer={error:{code:error.code,message:error.message}};}
      window.postMessage({channel,action:'walletResult',id,payload:answer},location.origin);
    }
  });

  window.addEventListener('input',event=>{
    const editable=market?document.querySelector(swapButton)?.closest('form')?.querySelector('input[placeholder="0"]'):
      document.querySelector(inputSelector);
    if(location.pathname==='/swap'&&event.target===editable){
      if(!market){
        const sell=balanceInput();
        paintSellCoverage(sell,sell&&sell.key===balanceRequest?.key?balanceRequest.balance:undefined);
      }
      uniswapQuote=undefined;reset();void check();
    }
  },true);
  window.addEventListener('click',async event=>{
    const fraction=event.isTrusted&&event.target?.closest?.(fractionSelector);
    const openSeaMax=market&&openSeaBalance?.button===event.target?.closest?.('button')&&openSeaBalance?.button;
    if(event.isTrusted&&(fraction||openSeaMax)&&vaultOwner){
      const selected=balanceInput();
      if(selected?.panel.contains(fraction||openSeaMax)){
        const percent=openSeaMax?100n:{'25%':25n,'50%':50n,'75%':75n,Max:100n}[fraction.textContent.trim()];
        if(percent){
          event.preventDefault();event.stopImmediatePropagation();
          const balance=balanceRequest?.key===selected.key?balanceRequest.balance:null;
          if(!balance){showError(Error('KeelQ is checking the vault balance.'));return;}
          const value=formatUnits(BigInt(balance.amount)*percent/100n,balance.decimals);
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(selected.input,value);
          selected.input.dispatchEvent(new Event('input',{bubbles:true}));
          return;
        }
      }
    }
    const button=event.target?.closest?.(swapButton);
    const job=source;
    if(!event.isTrusted||!button||button.disabled||location.pathname!=='/swap'||
      !swapLabel.test(button.textContent.trim()))return;
    const ready=stillCurrent(job,button);
    if(!ready){
      if(!vaultConnected)return;
      if(!market&&window[matchingQuote]?.(button))return;
      event.preventDefault();event.stopImmediatePropagation();
      showError(Error('KeelQ could not verify this swap for your Base vault. Check the Base pair and vault balance, or disconnect the vault to swap from your wallet.'));
      return;
    }
    event.preventDefault();event.stopImmediatePropagation();
    if(busy)return;
    busy=true;
    document.getElementById('keelq-native-swap-status')?.remove();
    try{
      const connected=await wallet();
      if(connected?.entry!==job.entry||connected.account!==job.account)
        throw Error('The connected Base wallet changed.');
      await relay('request',{kind:'native-swap',...job.trade,account:job.account},job);
    }catch(error){showError(error);}
    finally{busy=false;reset();void check();}
  },true);
  let paintFrame;
  const repaint=new MutationObserver(()=>{
    if(!source||paintFrame)return;
    paintFrame=requestAnimationFrame(()=>{
      paintFrame=undefined;
      if(stillCurrent(source))reveal(source.button);
    });
  });
  repaint.observe(document,{subtree:true,childList:true,characterData:true,attributes:true,
    attributeFilter:['disabled','aria-disabled','class','style']});
  setInterval(()=>{void check();void checkBalance();void checkUniswapPicker();},900);
})();
