import {createEVMClient} from '@metamask/connect-evm';
import {getAddress,toHex,type Hex} from 'viem';
import {walletKeyChallenge} from './wallet-key';

export async function openRecoveryWallet(owner:string,chain:number){
  // The relay runs inside the extension's origin. OpenSea's provider never sees this challenge or its response.
  const client=await createEVMClient({
    dapp:{name:'KeelQ private recovery',url:location.origin},
    api:{supportedNetworks:{
      '0x1':'https://ethereum-rpc.publicnode.com',
      '0x2105':'https://base-rpc.publicnode.com',
    }},
    ui:{preferExtension:false},
    analytics:{enabled:false},
    skipAutoAnnounce:true,
  });
  try{
    const {accounts}=await client.connect({chainIds:[toHex(chain)],forceRequest:true});
    if(!accounts.length)throw Error('Connect the separate wallet you use for recovery.');
    const account=getAddress(accounts[0]);
    if(account.toLowerCase()===owner.toLowerCase())throw Error('Choose a separate private recovery wallet.');
    const provider=client.getProvider();
    const message=toHex(walletKeyChallenge(chain,owner));
    return {
      account,
      async sign(){
        const signature=await provider.request({method:'personal_sign',params:[message,account]});
        if(typeof signature!=='string'||!/^0x[0-9a-f]{130}$/i.test(signature))
          throw Error('The recovery wallet returned an invalid signature.');
        return signature as Hex;
      },
      close:()=>client.disconnect(),
    };
  }catch(error){
    void client.disconnect().catch(()=>{});
    throw error;
  }
}
