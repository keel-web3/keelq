(() => {
  if(window!==window.top)return;
  const channel='keelq-settings-wallet-v1';
  const wallets=window[Symbol.for('keelq:injected-wallets')];
  const unifiedFactory='__KEELQ_UNIFIED_VAULT_FACTORY__';
  const vaultBytecode='__KEELQ_NFT_VAULT_BYTECODE__';
  const isAddress=value=>typeof value==='string'&&/^0x[0-9a-f]{40}$/i.test(value);
  const walletName=entry=>entry.info?.rdns==='io.metamask'||!entry.info&&entry.provider.isMetaMask?'MetaMask':undefined;
  addEventListener('message',async event=>{
    const {channel:topic,action,id,method,account,walletId,message,transaction}=event.data??{};
    if(event.origin!==location.origin||event.source!==window||topic!==channel||action!=='walletRequest'||
      !/^[a-f0-9-]{36}$/i.test(id)||!['accounts','registration','deployVault'].includes(method))return;
    let payload;
    try{
      if(method==='accounts'){
        payload={result:(await wallets.connected()).slice(0,8).map(({entry,account,chain})=>({
          account,chain,walletId:entry.id,wallet:walletName(entry),
          label:entry.info?.name?.slice(0,48)??'Browser wallet',
        }))};
        const quote=window[Symbol.for('keelq:uniswap-site-chain')];
        if(location.origin==='https://app.uniswap.org'&&quote?.url===location.href&&quote.until>Date.now()&&
          Number.isSafeInteger(quote.chain))payload.siteChain=quote.chain;
      }else if(method==='deployVault'){
        const target=await wallets.resolve(account,walletId);
        const data=transaction?.data?.toLowerCase();
        const to=transaction?.to?.toLowerCase();
        const site=location.origin==='https://opensea.io'||location.origin==='https://app.uniswap.org'&&location.pathname==='/swap';
        const legacy=site&&!to&&vaultBytecode.startsWith('0x')&&data?.startsWith(vaultBytecode);
        const unified=site&&isAddress(unifiedFactory)&&to===unifiedFactory&&data?.startsWith('0x2aa6cff2');
        if(!target||(!legacy&&!unified)||transaction.from?.toLowerCase()!==account.toLowerCase()||transaction.value!=='0x0')
          throw Error('KeelQ could not verify this Base vault deployment.');
        const params=[{from:account.toLowerCase(),...(unified?{to}:{}),value:'0x0',data}];
        payload={result:await target.request({method:'eth_sendTransaction',params})};
      }else{
        if(!isAddress(account)||typeof message!=='string'||message.length>900||
          !message.startsWith('KeelQ quantum key setup\n')||
          !message.toLowerCase().split('\n').includes('wallet: '+account.toLowerCase()))
          throw Error('KeelQ sent an invalid key enrollment message.');
        const target=await wallets.resolve(account,walletId);
        payload={result:await target.request({method:'personal_sign',params:[message,account.toLowerCase()]})};
      }
    }catch(error){payload={error:{message:error.message,code:error.code}};}
    window.postMessage({channel,action:'walletAnswer',id,payload},location.origin);
  });
})();
