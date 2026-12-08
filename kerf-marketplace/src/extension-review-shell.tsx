import {Button,Card,Checkbox,Heading,Input,Radio} from '@kerf-js/veneer';
import './extension-review.css';

export function SavedPasskeys({ids,onUse,onRemove}:{ids:string[];onUse:(id:string)=>void;onRemove:(id:string)=>void}){
  return <ul class="saved-passkeys">{ids.map(id=><li key={id}>
    <span>Passkey · {id.slice(-8)}</span>
    <Button emphasis="soft" size="sm" onClick={()=>onUse(id)}>Use</Button>
    <Button emphasis="ghost" size="sm" label={'Remove passkey '+id.slice(-8)} onClick={()=>onRemove(id)}>Remove</Button>
  </li>)}</ul>;
}

export function ExtensionReviewShell(){
  return <main aria-labelledby="title">
    <Card class="review-card">
      <header class="review-header">
        <img src="icon-32.png" width="24" height="24" alt=""/>
        <strong>KeelQ</strong>
        <Button id="cancel" emphasis="ghost" size="sm" label="Cancel review">×</Button>
      </header>
      <Heading level={1} id="title">OpenSea authorization</Heading>
      <div id="summary" class="review-summary" hidden>
        <strong id="asset-name"></strong>
        <p id="owner"></p>
        <ul id="scope"></ul>
        <details id="details">
          <summary>Transaction details</summary>
          <dl id="identities"></dl>
          <ul id="terms"></ul>
        </details>
      </div>
      <fieldset id="swap-destination" hidden>
        <legend>Receive swap output in</legend>
        <Radio id="swap-wallet" name="swap-recipient" value="wallet">Connected wallet</Radio>
        <Radio id="swap-vault" name="swap-recipient" value="vault">Quantum vault</Radio>
      </fieldset>
      <form id="key" hidden>
        <Heading level={2} id="keyTitle">Unlock your quantum key</Heading>
        <div id="passkey-actions">
          <Button id="passkey" tone="accent" full><span id="passkey-text">Use passkey</span></Button>
          <Button id="recovery-wallet" emphasis="soft" full>Use recovery wallet</Button>
          <Button id="add-recovery-wallet" emphasis="ghost" hidden>Add a recovery wallet using your passkey</Button>
        </div>
        <p id="wallet-next">Then confirm in your wallet.</p>
        <div id="key-settings-recovery" hidden>
          <Button id="create-recovery-kit" emphasis="soft" full>Create a recovery kit</Button>
          <div id="recovery-kit" hidden>
            <a id="download-recovery-kit" download="keelq-recovery.json">Download encrypted backup</a>
            <p>Keep this code separate from the encrypted backup.</p>
            <output id="recovery-kit-code"></output>
          </div>
        </div>
        <details id="recovery">
          <summary>Use a recovery key or file</summary>
          <div class="recovery-fields">
            <Button id="other-passkey" emphasis="ghost" size="sm">Use a passkey from another device</Button>
            <div id="new-recovery" hidden>
              <Button id="generate-key" emphasis="soft" size="sm">Generate recovery key</Button>
              <p id="generated-note" hidden>Save this recovery key before authorizing.</p>
              <output id="generated-key"></output>
            </div>
            <div id="importLabel" class="file-row">
              <input id="backup" type="file" accept=".json,application/json" hidden/>
              <Button id="choose-backup" emphasis="soft" size="sm">Choose file</Button>
              <span id="backup-name" aria-live="polite">No file selected</span>
            </div>
            <div id="secretLabel"><Input id="secret" label="Recovery code or password" type="password" autocomplete="off"/></div>
            <div id="rememberLabel" hidden><Checkbox id="remember">Keep the encrypted recovery file in this extension</Checkbox></div>
            <div id="protectLabel" hidden><Checkbox id="protect">Set up a passkey on this device</Checkbox></div>
            <div id="walletProtectLabel" hidden><Checkbox id="protect-wallet">Also enable recovery with a separate MetaMask wallet</Checkbox></div>
            <div class="review-actions">
              <Button id="file-passkey" tone="accent" hidden>Unlock file with passkey</Button>
              <Button id="website-passkey" emphasis="soft" hidden>Use my KeelQ website passkey</Button>
              <Button id="authorize" type="submit" tone="accent"><span id="authorize-text">Authorize</span></Button>
            </div>
          </div>
        </details>
        <div id="wallet-actions" hidden>
          <Button id="confirm-wallet" tone="accent" full>Continue in wallet</Button>
        </div>
        <details id="stored" hidden>
          <summary>Saved key on this browser</summary>
          <p id="storageNote"></p>
          <div id="stored-passkeys" hidden></div>
          <Button id="add-passkey" emphasis="soft" size="sm" hidden>Add another passkey</Button>
          <Button id="removeKey" emphasis="soft" size="sm">Remove saved copy</Button>
          <Button id="remove-wallet" emphasis="ghost" size="sm" hidden>Remove saved recovery wallet</Button>
          <div id="confirmRemoval" hidden>
            <p id="removal-note">Keep a recovery kit so you can unlock this key again.</p>
            <div class="review-actions">
              <Button id="keepKey" emphasis="soft" size="sm">Keep copy</Button>
              <Button id="forgetKey" emphasis="outline" tone="critical" size="sm">Remove from extension</Button>
            </div>
          </div>
        </details>
      </form>
      <p id="status" role="status" aria-live="polite">Checking the marketplace request…</p>
    </Card>
  </main>;
}
