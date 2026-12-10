import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import solc from 'solc';

test('NFT use grants on a local Cancun chain', { timeout: 120000 }, async (t) => {
  const root = new URL('../', import.meta.url);
  const entry = 'test/NFTUse.t.sol';
  const sources = Object.fromEntries([entry, ...readdirSync(new URL('extension-pilot/', root))
    .filter((f) => f.endsWith('.sol')).map((f) => 'extension-pilot/' + f)]
    .map((f) => [f, { content: readFileSync(new URL(f, root), 'utf8') }]));
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings: {
    evmVersion: 'cancun', viaIR: true, optimizer: { enabled: true, runs: 200 },
    outputSelection: { [entry]: { NFTUseTest: ['evm.bytecode.object', 'evm.methodIdentifiers'] } },
  } }), { import(path) {
    if (!path.startsWith('@openzeppelin/contracts/')) return { error: 'Missing source ' + path };
    return { contents: readFileSync(new URL('node_modules/' + path, root), 'utf8') };
  } }));
  const errors = (output.errors ?? []).filter((issue) => issue.severity === 'error');
  assert.equal(errors.length, 0, errors.map((issue) => issue.formattedMessage).join('\n'));
  const { bytecode, methodIdentifiers } = output.contracts[entry].NFTUseTest.evm;

  const socket = net.createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const anvil = spawn('anvil', ['--silent', '--hardfork', 'cancun', '--port', String(port)]);
  t.after(() => anvil.kill());
  let spawnError;
  anvil.on('error', (error) => { spawnError = error; });
  const rpc = async (method, ...params) => {
    const response = await fetch('http://127.0.0.1:' + port, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const { result, error } = await response.json();
    if (error) throw new Error(error.message);
    return result;
  };
  let sender;
  for (let attempt = 0; attempt < 50 && !sender; attempt++) {
    if (spawnError) throw spawnError;
    try { [sender] = await rpc('eth_accounts'); } catch { await sleep(100); }
  }
  assert.ok(sender, 'Anvil did not start');
  const deploy = await rpc('eth_sendTransaction', { from: sender, data: '0x' + bytecode.object, gas: '0x989680' });
  const receipt = await rpc('eth_getTransactionReceipt', deploy);
  assert.equal(receipt.status, '0x1');
  const call = (name) => ({ from: sender, to: receipt.contractAddress, data: '0x' + methodIdentifiers[name + '()'] });
  for (const signature of Object.keys(methodIdentifiers).filter((name) => name.startsWith('test'))) {
    await t.test(signature, async () => { await rpc('eth_call', call(signature.slice(0, -2)), 'latest'); });
  }
  await t.test('expires on-chain', async () => {
    const tx = await rpc('eth_sendTransaction', call('grantForExpiryTest'));
    assert.equal((await rpc('eth_getTransactionReceipt', tx)).status, '0x1');
    await rpc('eth_call', call('assertGrantLive'), 'latest');
    await rpc('evm_increaseTime', 11);
    await rpc('evm_mine');
    await rpc('eth_call', call('assertGrantExpired'), 'latest');
  });
});
