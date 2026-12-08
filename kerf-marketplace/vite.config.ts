import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import kerf from '@kerf-js/core/vite';
import {defineConfig} from 'vite';
import design from './kerf.config';

const root=fileURLToPath(new URL('.',import.meta.url));

export default defineConfig(({command,mode})=>{
  const dir=join(root,'.kerf','tokens');
  mkdirSync(dir,{recursive:true});
  for(const plugin of design.plugins??[]){
    const {tokens,notes}=plugin.contribute({root,command,mode});
    if(tokens?.css)writeFileSync(join(dir,tokens.namespace+'.css'),tokens.css);
    for(const note of notes??[])console.log(note);
  }
  return {plugins:[kerf()],resolve:{dedupe:['@kerf-js/core']},build:{target:'es2022'}};
});
