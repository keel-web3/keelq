import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import solc from 'solc';

const root=fileURLToPath(new URL('.',import.meta.url));
const groups=['base-pilot','erc20q','erc721c-vault','erc721q-governance','erc721q-strict','extension-pilot'];
const files=groups.flatMap(group=>readdirSync(join(root,group)).filter(file=>file.endsWith('.sol')).map(file=>group+'/'+file));
const sources=Object.fromEntries(files.map(file=>[file,{content:readFileSync(join(root,file),'utf8')}]));
const settings={optimizer:{enabled:true,runs:200},viaIR:true,evmVersion:'cancun',
  outputSelection:{'*':{'*':['abi','evm.bytecode.object','evm.deployedBytecode.object']}}};
const compiled=JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources,settings}),{
  import(file){
    if(!file.startsWith('@openzeppelin/contracts/')&&!file.startsWith('solady/'))return {error:'Missing source '+file};
    return {contents:readFileSync(join(root,'node_modules',file),'utf8')};
  },
}));
const errors=(compiled.errors??[]).filter(issue=>issue.severity==='error');
if(errors.length)throw Error(errors.map(issue=>issue.formattedMessage).join('\n'));
const vaults = compiled.contracts;
for (const name of ['MarketplaceCustody','BrowserMarketplaceVault','HashBrowserMarketplaceVault',
  'UnifiedMarketplaceVault','UnifiedVaultFactory','NFTSharingVault']) {
  const result = Object.values(vaults).find(contracts => contracts[name])?.[name];
  const size = result?.evm.deployedBytecode.object.length / 2;
  if (!(size > 0 && size <= 24576)) throw Error(name + ' has invalid deployed size: ' + size);
}
const unifiedInit = vaults['extension-pilot/UnifiedMarketplaceVault.sol'].UnifiedMarketplaceVault.evm.bytecode.object.length / 2;
// UnifiedVaultCreationCode stores the full creation code in a code blob with a one-byte prefix.
if (unifiedInit + 1 > 24576) throw Error('Unified vault code store exceeds EIP-170');
console.log('Compiled '+files.length+' Solidity sources with '+solc.version());
