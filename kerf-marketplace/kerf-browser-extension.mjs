import {definePlugin} from '@kerf-js/core/plugin';

const reviewFiles=['review.html','popup.html','wallet.js','vault-automation.js','uniswap.js','native-swap.js','bridge.js','provider-discovery.js','settings-wallet.js','icon-16.png',
  'icon-32.png','icon-48.png','icon-128.png','toaster-wait.gif','toaster-done.gif','toaster-still.gif'];
const reviewOutput=['review.js','review.css','popup.js','popup.css','vault-offer.js','vault-offer.css'];
export const browserExtensionFiles=Object.freeze(reviewFiles);
export const browserReviewOutput=Object.freeze(reviewOutput);

export function validateBrowserExtension(manifest,read,compiled=false){
  const names=[manifest.background?.service_worker,...(manifest.content_scripts??[]).flatMap(script=>script.js??[]),
    ...browserExtensionFiles,...(compiled?browserReviewOutput:[])];
  if(manifest.manifest_version!==3||names.some(name=>!name||!read(name))){
    throw Error('KeelQ Chromium extension is missing a Manifest V3 entry or compiled file.');
  }
  if(manifest.action?.default_popup!=='popup.html')throw Error('KeelQ Chromium extension is missing its toolbar popup.');
  for(const entry of ['review','popup']){
    const ui=read(entry+'.html');
    if(!ui.includes('src="'+entry+'.js"')||!ui.includes('href="'+entry+'.css"'))
      throw Error('KeelQ Chromium extension is missing its compiled '+entry+'.');
  }
}

export const browserExtension=definePlugin({
  name:'@keelq/browser-extension',
  version:'0.6.32',
  contribute:()=>({
    catalog:[{name:'ExtensionReviewShell',import:'./src/extension-review-shell',
      summary:'KeelQ Manifest V3 approval and listing review built with Kerf and Veneer.'}],
  }),
});
