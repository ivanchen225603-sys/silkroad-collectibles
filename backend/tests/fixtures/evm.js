const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { ethers } = require('ethers');
const solc = require('solc');

let compiled;
function compile() {
  if (compiled) return compiled;
  const filename = 'DigitalCollectibleV4.sol';
  const source = readFileSync(join(__dirname, '../../../contracts', filename), 'utf8');
  const result = JSON.parse(solc.compile(JSON.stringify({
    language: 'Solidity', sources: { [filename]: { content: source } },
    settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } } }
  }), {
    import: name => ({ contents: readFileSync(require.resolve(name), 'utf8') })
  }));
  assert.deepEqual((result.errors || []).filter(({ severity }) => severity === 'error'), []);
  compiled = result.contracts[filename].DigitalCollectibleV4;
  return compiled;
}

async function deploy(t) {
  const ganache = require('ganache');
  const directory = await mkdtemp(join(tmpdir(), 'silkroad-local-evm-'));
  const chain = ganache.server({ logging: { quiet: true }, database: { dbPath: directory } });
  let provider;
  t.after(async () => {
    provider?.destroy();
    try { await chain.close(); }
    finally { await rm(directory, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 }); }
  });
  await chain.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${chain.address().port}`;
  provider = new ethers.JsonRpcProvider(url, undefined, { cacheTimeout: -1 });
  const [admin, owner, recipient] = await provider.listAccounts();
  const { abi, evm } = compile();
  const contract = await new ethers.ContractFactory(abi, evm.bytecode.object, admin).deploy('https://example.test/{id}.json');
  await contract.waitForDeployment();
  return { contract, owner, recipient, chain, url, admin, abi, provider,
    privateKey: chain.provider.getInitialAccounts()[admin.address.toLowerCase()].secretKey };
}

module.exports = { compile, deploy };
