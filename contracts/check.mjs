import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import solc from 'solc';

const root=fileURLToPath(new URL('.',import.meta.url));
const groups=['base-pilot','erc20q','erc721c-vault','erc721q-governance','erc721q-strict','extension-pilot'];
const files=groups.flatMap(group=>readdirSync(join(root,group)).filter(file=>file.endsWith('.sol')).map(file=>group+'/'+file));
const sources=Object.fromEntries(files.map(file=>[file,{content:readFileSync(join(root,file),'utf8')}]));
const settings={optimizer:{enabled:true,runs:200},viaIR:true,evmVersion:'cancun',
  outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}};
const compiled=JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources,settings}),{
  import(file){
    if(!file.startsWith('@openzeppelin/contracts/')&&!file.startsWith('solady/'))return {error:'Missing source '+file};
    return {contents:readFileSync(join(root,'node_modules',file),'utf8')};
  },
}));
const errors=(compiled.errors??[]).filter(issue=>issue.severity==='error');
if(errors.length)throw Error(errors.map(issue=>issue.formattedMessage).join('\n'));
console.log('Compiled '+files.length+' Solidity sources with '+solc.version());
