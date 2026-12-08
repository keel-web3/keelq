import {cpSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,resolve} from 'node:path';
import {build} from 'vite';
import {browserExtensionFiles,validateBrowserExtension} from './kerf-browser-extension.mjs';
const file=path=>fileURLToPath(new URL(path,import.meta.url));
const source=file('../extension-pilot/browser-extension/');
const target=process.env.KEELQ_EXTENSION_OUT?resolve(process.env.KEELQ_EXTENSION_OUT):source;
const origin=new URL(process.env.KEELQ_ORIGIN??'http://localhost:5179');
const swapFactory=process.env.KEELQ_ERC20_FACTORY;
const nativeSwapFactory=process.env.KEELQ_NATIVE_SWAP_FACTORY;
if(nativeSwapFactory&&!/^0x[0-9a-f]{40}$/i.test(nativeSwapFactory))throw Error('Set KEELQ_NATIVE_SWAP_FACTORY to the verified Base adapter factory.');
const unifiedFactory=process.env.KEELQ_UNIFIED_VAULT_FACTORY;
if(unifiedFactory&&!/^0x[0-9a-f]{40}$/i.test(unifiedFactory))throw Error('Set KEELQ_UNIFIED_VAULT_FACTORY to the verified Base factory.');
if(swapFactory&&!/^0x[0-9a-f]{40}$/i.test(swapFactory))throw Error('Set KEELQ_ERC20_FACTORY to the verified Base ERC-20Q factory.');
if(origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password||
  (origin.protocol!=='https:'&&origin.origin!=='http://localhost:5179'))throw Error('Set KEELQ_ORIGIN to the deployment HTTPS origin.');
if(target===source&&origin.protocol==='https:')throw Error('Set KEELQ_EXTENSION_OUT for a production build.');
const config=JSON.parse(readFileSync(join(source,'manifest.json'),'utf8'));
const read=(directory,name)=>{const path=join(directory,name);return existsSync(path)?readFileSync(path,'utf8'):null;};
validateBrowserExtension(config,name=>read(source,name));
if(target!==source){
  mkdirSync(target,{recursive:true});
  for(const name of browserExtensionFiles)cpSync(join(source,name),join(target,name));
  config.host_permissions=[origin.protocol+'//'+origin.hostname+'/*'];
  writeFileSync(join(target,'manifest.json'),JSON.stringify(config,null,2)+'\n');
  const background=readFileSync(join(source,'background.js'),'utf8');
  writeFileSync(join(target,'background.js'),background.replace("'http://localhost:5179'",JSON.stringify(origin.origin)));
  const nftBytecode=JSON.parse(readFileSync(file('./lattice-vault-v2-artifact.json'),'utf8')).bytecode.toLowerCase();
  const settings=readFileSync(join(source,'settings-wallet.js'),'utf8');
  writeFileSync(join(target,'settings-wallet.js'),settings.replace('__KEELQ_NFT_VAULT_BYTECODE__',nftBytecode)
    .replace('__KEELQ_UNIFIED_VAULT_FACTORY__',unifiedFactory?.toLowerCase()??''));
  const native=readFileSync(join(source,'native-swap.js'),'utf8');
  writeFileSync(join(target,'native-swap.js'),native.replace('__KEELQ_NATIVE_SWAP_FACTORY__',nativeSwapFactory?.toLowerCase()??''));
  if(swapFactory){
    const uniswap=readFileSync(join(source,'uniswap.js'),'utf8');
    writeFileSync(join(target,'uniswap.js'),uniswap.replace('__KEELQ_ERC20_FACTORY__',swapFactory.toLowerCase())
      .replace('__KEELQ_UNIFIED_VAULT_FACTORY__',unifiedFactory?.toLowerCase()??''));
  }
}
for(const [name,entry] of [['review','extension-review.ts'],['popup','extension-popup.tsx'],['vault-offer','extension-vault-offer.tsx']]){
  const result=await build({root:file('./'),configFile:file('./vite.config.ts'),base:'./',publicDir:false,
    build:{write:false,outDir:target,emptyOutDir:false,cssCodeSplit:false,target:'chrome120',
      rollupOptions:{output:{inlineDynamicImports:true}},
      lib:{entry:file('./src/'+entry),formats:['es'],fileName:()=>name+'.js',cssFileName:name}}});
  const outputs=(Array.isArray(result)?result:[result]).flatMap(bundle=>bundle.output);
  const [script]=outputs.filter(output=>output.type==='chunk'&&output.isEntry);
  const [styles]=outputs.filter(output=>output.type==='asset'&&output.fileName.endsWith('.css'));
  if(!script||!styles||outputs.length!==2)throw Error('Expected one Kerf '+name+' entry and one Veneer stylesheet.');
  writeFileSync(join(target,name+'.js'),script.code);
  const stylesheet=name==='vault-offer'?styles.source.replaceAll(':root',':host'):styles.source;
  writeFileSync(join(target,name+'.css'),stylesheet);
}
validateBrowserExtension(config,name=>read(target,name),true);
