const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { ethers } = require('ethers');
const { commerce, testSecret, fixtureLogin, fixturePay } = require('./fixtures/commerce');
const { deploy } = require('./fixtures/evm');
const { HighAvailabilityChainGateway } = require('../infra/distributed_engine');

test('ERC-1155 enforces SBT binding on all transfer and burn paths', async (t) => {
  const { contract, owner, recipient } = await deploy(t);
  const { address } = owner;
  await (await contract.mintSoulboundBadge(address, 101, 15)).wait();
  await (await contract.mintCollectible(address, 4, 1, 'normal')).wait();
  await (await contract.connect(owner).setApprovalForAll(recipient.address, true)).wait();

  await assert.rejects(contract.platformTransferOnce.staticCall(ethers.id('badge-transfer'), address, recipient.address, 101), /Soulbound badge/);
  await assert.rejects(contract.connect(owner).safeTransferFrom.staticCall(address, recipient.address, 101, 1, '0x'), /Soulbound badge/);
  await assert.rejects(contract.connect(recipient).safeBatchTransferFrom.staticCall(address, recipient.address, [4, 101], [1, 1], '0x'), /Soulbound badge/);
  await assert.rejects(contract.synthesizeOnce.staticCall(ethers.id('badge-synthesis'), address, [101], [1], 5), /Soulbound badge/);
  await assert.rejects(contract.setSoulbound.staticCall(101, false), /permanently soulbound/);
  assert.equal(await contract.balanceOf(address, 101), 1n);
  assert.equal(await contract.balanceOf(recipient.address, 101), 0n);

  await (await contract.connect(owner).safeTransferFrom(address, recipient.address, 4, 1, '0x')).wait();
  assert.equal(await contract.balanceOf(recipient.address, 4), 1n);
  await (await contract.pause()).wait();
  await assert.rejects(contract.connect(recipient).safeTransferFrom.staticCall(recipient.address, address, 4, 1, '0x'), /EnforcedPause/);
});

test('live chain gateway opens atomically and recovers the original receipt on retry', async (t) => {
  const { contract, owner, url, chain, admin, abi } = await deploy(t);
  const gateway = new HighAvailabilityChainGateway({
    rpcUrls: url, contractAddress: await contract.getAddress(), abi,
    privateKey: chain.provider.getInitialAccounts()[admin.address.toLowerCase()].secretKey
  });
  t.after(() => gateway.provider.destroy());
  const to = owner.address;
  const order = { to, boxTokenId: 1, tokenId: 2, serialNo: 1, orderNo: 'open-1' };
  await assert.rejects(gateway.executeTx('OPEN_BOX', order));
  assert.equal(await contract.processedOrders(ethers.id(order.orderNo)), false);
  assert.equal(await contract.balanceOf(to, 2), 0n);

  const mint = { to, tokenId: 1, serialNo: 1, orderNo: 'buy-1' };
  const minted = await gateway.executeTx('MINT', mint);
  assert.deepEqual(await gateway.executeTx('MINT', mint), minted);
  const receipt = await gateway.executeTx('OPEN_BOX', order);
  assert.deepEqual(await gateway.executeTx('OPEN_BOX', order), receipt);
  assert.equal(await contract.balanceOf(to, 1), 0n);
  assert.equal(await contract.balanceOf(to, 2), 1n);
});

test('contract binds synthesis and transfer to one on-chain operation ID per execution', async (t) => {
  const { contract, owner, recipient } = await deploy(t);
  const craft = ethers.id('craft-1');
  const gift = ethers.id('gift-1');
  await assert.rejects(contract.synthesizeOnce.staticCall(craft, owner.address, [4], [1], 3), /ERC1155InsufficientBalance/);
  assert.equal(await contract.processedAssetOperations(craft), false);
  await (await contract.mintCollectible(owner.address, 4, 1, 'material-1')).wait();
  await (await contract.mintCollectible(owner.address, 4, 2, 'material-2')).wait();
  await assert.rejects(contract.connect(owner).synthesizeOnce.staticCall(craft, owner.address, [4], [1], 3), /AccessControlUnauthorizedAccount/);
  await (await contract.synthesizeOnce(craft, owner.address, [4], [1], 3)).wait();
  await assert.rejects(contract.synthesizeOnce.staticCall(craft, owner.address, [4], [1], 3), /already processed/);
  await assert.rejects(contract.platformTransferOnce.staticCall(craft, owner.address, recipient.address, 4), /already processed/);
  await (await contract.platformTransferOnce(gift, owner.address, recipient.address, 4)).wait();
  await assert.rejects(contract.platformTransferOnce.staticCall(gift, owner.address, recipient.address, 3), /already processed/);
  assert.equal(await contract.balanceOf(owner.address, 3), 1n);
  assert.equal(await contract.balanceOf(recipient.address, 4), 1n);
  assert.equal((await contract.queryFilter(contract.filters.AssetOperationProcessed())).length, 2);
});

test('a Sepolia-only configuration rejects a different chain before any transaction is signed', async (t) => {
  const { contract, url, privateKey, abi, provider, admin } = await deploy(t);
  const gateway = new HighAvailabilityChainGateway({ rpcUrls: url, contractAddress: await contract.getAddress(), privateKey, abi });
  t.after(() => gateway.provider.destroy());
  const before = await provider.getTransactionCount(admin.address);
  const previous = process.env.ASSET_CHAIN_EXPECTED_ID;
  try {
    process.env.ASSET_CHAIN_EXPECTED_ID = '11155111';
    await assert.rejects(() => gateway.assetChainRef(), /链 ID/);
    process.env.ASSET_CHAIN_EXPECTED_ID = '1337';
    assert.equal(await gateway.assetChainRef(), `1337:${(await contract.getAddress()).toLowerCase()}`);
    assert.equal(await provider.getTransactionCount(admin.address), before);
  } finally {
    if (previous === undefined) delete process.env.ASSET_CHAIN_EXPECTED_ID;
    else process.env.ASSET_CHAIN_EXPECTED_ID = previous;
  }
});

test('backend keeps the original reward reservation after a chain failure and restart', async (t) => {
  const { contract, url, chain, admin } = await deploy(t);
  process.env.RPC_URLS = url;
  process.env.CONTRACT_ADDRESS = await contract.getAddress();
  process.env.PLATFORM_PRIVATE_KEY = chain.provider.getInitialAccounts()[admin.address.toLowerCase()].secretKey;
  process.env.SESSION_SECRET = testSecret;
  const { server, initDB, closeDB } = require('../server');
  const dir = await mkdtemp(join(tmpdir(), 'silkroad-live-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = join(dir, 'test.db');

  async function start() {
    await initDB({ filename, ...commerce });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    return async (path, { token, data } = {}) => {
      const response = await fetch(base + path, {
        method: data ? 'POST' : 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(token && { Authorization: `Bearer ${token}` })
        },
        body: data && JSON.stringify(data)
      });
      return { status: response.status, ...(await response.json()) };
    };
  }

  async function stop() {
    const closed = once(server, 'close');
    server.close();
    await closed;
    await closeDB();
  }

  let request = await start();
  let token, address, path, stocks;
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const login = await fixtureLogin(base, '13800138996');
    ({ token } = login);
    address = login.user.wallet_address;
    const order = await request('/orders/seckill', { token, data: { spuId: 1 } });
    assert.equal(order.status, 201);
    await fixturePay(base, order.data);
    for (let i = 0; i < 100; i++) {
      const dashboard = await request('/me/dashboard', { token });
      if (dashboard.data.assets.length) {
        path = `/assets/${dashboard.data.assets[0].id}/open-box`;
        break;
      }
      await delay(50);
    }
    assert.ok(path, 'queued mint did not complete');
    assert.equal(await contract.balanceOf(address, 1), 1n);
    await (await contract.pause()).wait();
    assert.equal((await request(path, { token, data: {} })).status, 500);
    stocks = (await request('/spus')).data.spus.map(({ available_stock }) => available_stock);
    assert.equal(stocks.slice(1, 4).reduce((a, b) => a + b, 0), 499);
    assert.equal(await contract.balanceOf(address, 1), 1n);
  } finally { await stop(); }

  await (await contract.unpause()).wait();
  request = await start();
  try {
    const opened = await request(path, { token, data: {} });
    assert.equal(opened.status, 200);
    assert.equal(await contract.balanceOf(address, 1), 0n);
    assert.equal(await contract.balanceOf(address, opened.data.spu.id), 1n);
    const after = (await request('/spus')).data.spus.map(({ available_stock }) => available_stock);
    assert.deepEqual(after, stocks);
  } finally { await stop(); }
});
