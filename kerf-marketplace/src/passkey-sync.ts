import {keccak256} from 'viem';
import type {QuantumScheme} from './quantum';

export function matchesPasskeyRecord(raw:string|undefined|null,expected?:string){
  if(!raw)return false;
  try{
    const {version,publicKey}=JSON.parse(raw);
    return (version===2||version===3)&&/^0x(?:[0-9a-f]{2})+$/i.test(publicKey)&&
      (!expected||keccak256(publicKey).toLowerCase()===expected.toLowerCase());
  }catch{return false;}
}

export async function exchangePasskey(origin:string,account:string,scheme:QuantumScheme,record?:string,expected?:string){
  const frame=document.createElement('iframe');
  frame.hidden=true;
  frame.src=new URL('/passkey-sync.html',origin).href;
  const {port1,port2}=new MessageChannel();
  return new Promise<{record?:string;saved?:boolean}>(resolve=>{
    const finish=(result:{record?:string;saved?:boolean})=>{
      clearTimeout(timer);
      port1.close();
      frame.remove();
      resolve(result);
    };
    const timer=setTimeout(()=>finish({}),3000);
    frame.addEventListener('load',()=>{
      frame.contentWindow?.postMessage({action:record?'remember':'read',account,scheme,record},origin,[port2]);
    },{once:true});
    port1.onmessage=event=>{
      const {records,saved}=event.data??{};
      finish({record:Array.isArray(records)?records.find(raw=>matchesPasskeyRecord(raw,expected)):undefined,saved});
    };
    document.body.append(frame);
  });
}
