const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { resolve } = require('node:path');
const { ethers } = require('ethers');
const { Client } = require('pg');
const { createClient } = require('redis');
const { compile } = require('../tests/fixtures/evm');

const chainId = 11155111n;
const rpcUrl = process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
const metadataUri = 'https://example.invalid/silkroad-sepolia/{id}.json';

class RehearsalError extends Error {}

function loopbackUrl(name, protocol) {
  let url;
  try { url = new URL(process.env[name]); } catch { throw new RehearsalError(`${name} must be configured`); }
  if (url.protocol !== protocol || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new RehearsalError(`${name} must refer to an isolated loopback service`);
  }
  return url.href;
}

async function checkStores(dbUrl, redisUrl) {
  const db = new Client({ connectionString: dbUrl, connectionTimeoutMillis: 5000 });
  const redis = createClient({ url: redisUrl, socket: { connectTimeout: 5000, reconnectStrategy: false } });
  redis.on('error', () => {});
  try {
    await db.connect();
    await db.query('SELECT 1');
    await redis.connect();
    await redis.ping();
  } finally {
    if (redis.isOpen) await redis.quit();
    await db.end();
  }
}

async function runTests(contractAddress, databaseUrl, redisUrl) {
  const script = resolve(__dirname, '../tests/distributed.test.js');
  const child = spawn(process.execPath, ['--test', '--test-name-pattern=^Sepolia ', script], {
    stdio: 'inherit', env: { ...process.env, SILKROAD_SEPOLIA_REHEARSAL: '1', SEPOLIA_RPC_URL: rpcUrl,
      SEPOLIA_CONTRACT_ADDRESS: contractAddress, TEST_DATABASE_URL: databaseUrl, TEST_REDIS_URL: redisUrl },
  });
  const [code] = await once(child, 'exit');
  if (code !== 0) throw new RehearsalError('The Sepolia interruption tests failed');
}

async function main() {
  const [mode, ...extra] = process.argv.slice(2);
  if (extra.length || !['--preflight', '--run'].includes(mode)) throw new RehearsalError('Use --preflight or --run');
  const key = process.env.SEPOLIA_DEPLOYER_PRIVATE_KEY;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key ?? '')) throw new RehearsalError('Configure the dedicated SEPOLIA_DEPLOYER_PRIVATE_KEY locally');
  const url = new URL(rpcUrl);
  if (url.protocol !== 'https:' || url.username || url.password) throw new RehearsalError('Sepolia RPC must use HTTPS');
  const endpoint = new ethers.FetchRequest(rpcUrl);
  endpoint.timeout = 15000;
  const provider = new ethers.JsonRpcProvider(endpoint, undefined, { batchMaxCount: 1, cacheTimeout: -1 });
  try {
    if ((await provider.getNetwork()).chainId !== chainId) throw new RehearsalError('RPC must report Sepolia chain ID 11155111');
    const wallet = new ethers.Wallet(key, provider);
    const dbUrl = loopbackUrl('SEPOLIA_TEST_DATABASE_URL', 'postgres:');
    const redisUrl = loopbackUrl('SEPOLIA_TEST_REDIS_URL', 'redis:');
    await checkStores(dbUrl, redisUrl);
    const { abi, evm } = compile();
    const factory = new ethers.ContractFactory(abi, evm.bytecode.object, wallet);
    let address = process.env.SEPOLIA_CONTRACT_ADDRESS;
    const deployRequest = address ? null : await factory.getDeployTransaction(metadataUri);
    const [balance, fee, deployGas, confirmedNonce, pendingNonce] = await Promise.all([
      provider.getBalance(wallet.address), provider.getFeeData(), deployRequest ? provider.estimateGas({ ...deployRequest, from: wallet.address }) : 0n,
      wallet.getNonce('latest'), wallet.getNonce('pending'),
    ]);
    const gasPrice = fee.maxFeePerGas ?? fee.gasPrice;
    if (gasPrice === null || gasPrice <= 0n) throw new RehearsalError('Sepolia RPC did not return a usable fee estimate');
    // This margin covers six fixture mints, two asset operations and a fee increase.
    const minimum = (deployGas + 1_400_000n) * gasPrice * 2n;
    console.log('SEPOLIA_PREFLIGHT ' + JSON.stringify({ chainId: Number(chainId), rpcHost: url.hostname, wallet: wallet.address,
      balanceEth: ethers.formatEther(balance), estimatedBudgetEth: ethers.formatEther(minimum), deployGas: String(deployGas),
      stores: 'ready', funded: balance >= minimum, nonce: confirmedNonce, pendingNonce }));
    if (mode === '--preflight') return;
    if (balance < minimum) throw new RehearsalError('The dedicated wallet needs Sepolia test ETH before broadcasting');
    if (confirmedNonce !== pendingNonce) throw new RehearsalError('The wallet has pending transactions. Wait for confirmation before the rehearsal');

    if (!address) {
      const contract = await factory.deploy(metadataUri, { chainId });
      const submitted = contract.deploymentTransaction();
      address = await contract.getAddress();
      console.log('SEPOLIA_DEPLOYMENT_BROADCAST ' + JSON.stringify({ chainId: Number(chainId), address, txHash: submitted.hash }));
      const receipt = await submitted.wait(2, 180000);
      console.log('SEPOLIA_DEPLOYED ' + JSON.stringify({ chainId: Number(chainId), address, txHash: receipt.hash, blockNumber: receipt.blockNumber }));
    }
    const bytecode = await provider.getCode(address);
    if (bytecode !== `0x${evm.deployedBytecode.object}`) throw new RehearsalError('Unexpected deployed bytecode at the Sepolia contract address');
    await runTests(address, dbUrl, redisUrl);
  } finally {
    provider.destroy();
  }
}

main().catch(err => {
  console.error(err instanceof RehearsalError ? err.message : `Sepolia rehearsal error (${err.code || err.name})`);
  process.exitCode = 1;
});
