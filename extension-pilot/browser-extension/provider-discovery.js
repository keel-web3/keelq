(() => {
  if(window!==window.top)return;
  const key=Symbol.for('keelq:injected-wallets');
  if(window[key])return;
  const wallets=new Map(), listeners=new Set();
  const address=/^0x[0-9a-f]{40}$/i;
  let selected, venueAccount;
  const lower=value=>typeof value==='string'?value.toLowerCase():'';
  const connectionRequest=method=>method==='eth_requestAccounts'||method==='wallet_requestPermissions';

  function register(provider,info){
    if(typeof provider?.request!=='function'||info?.rdns?.startsWith('io.onkeel.'))return;
    const current=wallets.get(provider);
    if(current){
      if(info&&!current.info)current.info=info;
      return current;
    }
    const entry={provider,info,id:crypto.randomUUID(),request:provider.request.bind(provider)};
    wallets.set(provider,entry);
    try{
      provider.on?.('accountsChanged',()=>{if(selected===entry)venueAccount=undefined;});
      provider.on?.('disconnect',()=>{if(selected===entry){selected=undefined;venueAccount=undefined;}});
    }catch{ /* Event support varies among legacy wallets. */ }
    for(const listener of listeners)listener(entry);
    return entry;
  }
  function scan(){
    const root=window.ethereum;
    const injected=Array.isArray(root?.providers)?root.providers:[];
    for(const provider of injected.length?injected:[root])register(provider);
  }
  async function snapshot(entry){
    try{
      const [chain,accounts]=await Promise.all([
        entry.request({method:'eth_chainId'}),entry.request({method:'eth_accounts'}),
      ]);
      const account=accounts?.[0];
      if(!address.test(account??''))return;
      return {entry,account:lower(account),chain:Number(BigInt(chain))};
    }catch{ /* Disconnected providers do not participate. */ }
  }
  async function connected(){
    scan();
    const candidates=(await Promise.all([...wallets.values()].map(snapshot))).filter(Boolean);
    return candidates.filter(({entry,account})=>(!venueAccount||account===venueAccount)&&(!selected||entry===selected));
  }
  async function resolve(account,id){
    scan();
    const candidates=(await Promise.all([...wallets.values()].map(snapshot))).filter(match=>
      match?.chain===8453&&match.account===lower(account));
    const preferred=candidates.find(candidate=>candidate.entry===selected);
    if(selected&&(!preferred||id&&selected.id!==id))
      throw Error('The connected wallet changed. Reopen the KeelQ review.');
    const match=id?candidates.find(candidate=>candidate.entry.id===id):preferred??(candidates.length===1?candidates[0]:null);
    if(!match)throw Error(candidates.length?'Several wallets expose this account. Reconnect the wallet you want to use in this site.':'Connect the selected wallet on Base.');
    return match.entry;
  }
  function note(provider){
    const entry=wallets.get(provider);
    if(entry){selected=entry;venueAccount=undefined;}
  }
  function observe(listener){
    listeners.add(listener);
    for(const entry of wallets.values())listener(entry);
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',scan,{once:true});
    else scan();
  }
  addEventListener('eip6963:announceProvider',event=>{
    const {provider,info}=event.detail??{};
    register(provider,info);
  });
  Object.defineProperty(window,key,{value:Object.freeze({
    scan,observe,connected,resolve,note,connectionRequest,
    preferred:()=>selected?.provider,
    setVenueAccount:account=>{venueAccount=address.test(account??'')?lower(account):undefined;},
  })});
  window.dispatchEvent(new Event('eip6963:requestProvider'));
})();
