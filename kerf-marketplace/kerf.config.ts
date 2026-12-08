import {defineConfig} from '@kerf-js/core/config';
import {veneer} from '@kerf-js/veneer/plugin';
import {browserExtension} from './kerf-browser-extension.mjs';

export default defineConfig({
  tasks:{
    build:{run:'node node_modules/vite/bin/vite.js build',description:'Build KeelQ and generate Veneer design tokens',sideEffects:['fs']},
    extension:{run:'node build-extension.mjs',description:'Build the Chromium extension with Kerf and Veneer',sideEffects:['fs']},
    serve:{run:'node server.mjs',description:'Serve the compiled KeelQ site and chain endpoints',sideEffects:['network','fs']},
    unit:{run:'node --test test/*.test.mjs',description:'Verify KeelQ inventory and production runtime settings',sideEffects:[]},
  },
  plugins:[browserExtension(),veneer({
    seed:{accent:'#4553e6'},
    tokens:{
      '--veneer-color-accent-solid':'#4553e6',
      '--veneer-color-accent-solid-hover':'#3743c9',
      '--veneer-color-accent-on-solid':'#ffffff',
    },
  })],
});
