const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { Client } = require('pg');
const { createClient } = require('redis');
const { WebSocket } = require('ws');
const { fixtureLogin, fixturePay } = require('./fixtures/commerce');

async function until(read, ready, timeoutMs = 8000, intervalMs = 50) {
  const deadline = Date.now() + timeoutMs;
  do {
    const value = await read();
    if (ready(value)) return value;
    await delay(intervalMs);
  } while (Date.now() < deadline);
  assert.fail('Timed out waiting for distributed state');
}

async function fixture(t) {
  const redisUrl = process.env.TEST_REDIS_URL;
  const databaseUrl = process.env.TEST_DATABASE_URL;
  assert.ok(redisUrl && databaseUrl, 'Set TEST_REDIS_URL and TEST_DATABASE_URL to test service URLs');
  const namespace = 'test-' + randomUUID();
  const schema = namespace.replaceAll('-', '_');
  const admin = new Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);

  const dbUrl = new URL(databaseUrl);
  dbUrl.searchParams.set('options', `-c search_path=${schema}`);
  const db = new Client({ connectionString: dbUrl.href });
  const redis = createClient({ url: redisUrl });
  const nodes = [];
  const sockets = [];
  const key = (suffix) => `{${namespace}}:${suffix}`;
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    await Promise.all(nodes.map((node) => node.stop()));
    if (redis.isOpen) {
      const keys = await redis.keys(key('*'));
      if (keys.length) await redis.del(keys);
      await redis.quit();
    }
    await db.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  redis.on('error', (err) => console.error('[test Redis]', err.message));
  await redis.connect();
  await db.connect();

  async function start(mode, chainEnv = {}) {
    const child = fork(join(__dirname, 'fixtures/distributed_node.js'), [mode], {
      execArgv: [], env: {
        ...process.env,
        DATABASE_URL: dbUrl.href, REDIS_URL: redisUrl, REDIS_NAMESPACE: namespace,
        MASTER_SECRET: 'distributed-test-shared-secret', ADMIN_API_KEY: 'distributed-test-admin',
        RPC_URLS: '', PLATFORM_PRIVATE_KEY: '', ASSET_CHAIN_CONFIRMATIONS: '1', ASSET_CHAIN_EXPECTED_ID: '', ...chainEnv
      }
    });
    const events = [];
    child.on('message', (message) => events.push(message));
    const exited = once(child, 'exit');
    const node = {
      events,
      async stop() {
        if (child.connected) child.send('stop');
        await exited;
      },
      async crash() {
        child.kill('SIGKILL');
        await exited;
      },
      startAssetReconciliation() {
        return new Promise((resolve, reject) => {
          child.send('start-asset-reconciliation', error => error ? reject(error) : resolve());
        });
      }
    };
    nodes.push(node);
    const [ready] = await Promise.race([
      once(child, 'message'),
      exited.then(([code]) => { throw new Error(`Node exited before startup (${code})`); })
    ]);
    node.base = `http://127.0.0.1:${ready.port}`;
    return node;
  }

  async function connect(node, token) {
    const ws = new WebSocket(node.base.replace('http:', 'ws:') + '/ws?token=' + token);
    sockets.push(ws);
    const messages = [];
    ws.on('message', (payload) => messages.push(JSON.parse(payload)));
    await once(ws, 'open');
    return messages;
  }

  return { start, connect, db, redis, key };
}

async function request(node, path, { token, data, key, admin = false } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (key) headers['X-Idempotency-Key'] = key;
  if (admin) headers['X-Admin-Key'] = 'distributed-test-admin';
  if (data) headers['Content-Type'] = 'application/json';
  const response = await fetch(node.base + '/api/v1' + path, {
    method: data ? 'POST' : 'GET', headers, body: data && JSON.stringify(data)
  });
  return { status: response.status, ...(await response.json()) };
}

async function login(node, phone) {
  return (await fixtureLogin(node.base, phone)).token;
}

function buy(node, token, key, spuId = 1) {
  return request(node, '/orders/seckill', { token, key, data: { spuId } });
}

async function dashboard(node, token) {
  const response = await request(node, '/me/dashboard', { token });
  assert.equal(response.status, 200);
  return response.data;
}

test('Redis Lua serializes inventory across HTTP nodes and repairs an uncommitted reservation', { timeout: 30000 }, async (t) => {
  const { start, db, redis, key } = await fixture(t);
  const [a, b] = await Promise.all([start('http'), start('http')]);
  const [alice, bob, carol, dan] = await Promise.all([
    login(a, '13800137001'), login(b, '13800137002'), login(a, '13800137006'), login(b, '13800137007')
  ]);
  await db.query('UPDATE nft_spu SET available_stock = 3 WHERE id = 1');

  await db.query(`
    CREATE FUNCTION fail_order_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'fixture: abort order after Lua reservation';
    END;
    $$;
    CREATE TRIGGER fail_order BEFORE INSERT ON trade_order FOR EACH ROW EXECUTE FUNCTION fail_order_insert();
  `);
  assert.equal((await buy(a, alice, 'shared')).status, 500);
  assert.equal((await db.query('SELECT available_stock FROM nft_spu WHERE id = 1')).rows[0].available_stock, 3);
  assert.deepEqual({ ...await redis.hGetAll(key('stock:1')) }, { available: '2', serial: '1' });
  await db.query('DROP TRIGGER fail_order ON trade_order');

  const retry = await Promise.all([buy(a, alice, 'shared'), buy(b, alice, 'shared')]);
  assert.equal(retry[0].status, 201);
  assert.deepEqual(retry[0].data, retry[1].data);
  assert.equal((await buy(b, alice, 'different-key')).data.orderNo, retry[0].data.orderNo);
  const history = await request(b, '/orders', { token: alice });
  assert.equal(history.status, 200);
  assert.equal(history.data.orders.length, 1);
  assert.equal(history.data.orders[0].orderNo, retry[0].data.orderNo);
  assert.match(history.data.orders[0].createdAt, /^\d{4}-\d{2}-\d{2}T.*Z$/);
  const buyers = [bob, carol, dan];
  const responses = await Promise.all(Array.from({ length: 14 }, (_, i) =>
    buy(i % 2 ? a : b, buyers[i % buyers.length], `purchase-${i}`)
  ));
  const accepted = new Map([retry[0], ...responses.filter(({ status }) => status === 201)].map(({ data }) => [data.orderNo, data.serialNo]));
  assert.equal(accepted.size, 3);
  assert.ok(responses.some(({ status }) => status === 400));
  assert.deepEqual([...accepted.values()].sort(), [1, 2, 3]);
  assert.deepEqual({ ...await redis.hGetAll(key('stock:1')) }, { available: '0', serial: '3' });
  assert.equal((await db.query('SELECT available_stock FROM nft_spu WHERE id = 1')).rows[0].available_stock, 0);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM trade_order')).rows[0].count, 3);
});

for (const crashPoint of ['chain', 'ack']) {
  test(`Redis Streams recovers a killed mint worker at ${crashPoint} and delivers WS confirmation across nodes`, { timeout: 30000 }, async (t) => {
    const { start, connect, db, redis, key } = await fixture(t);
    const [submitter, wsNode, original] = await Promise.all([start('http'), start('http'), start(crashPoint)]);
    const token = await login(submitter, '13800137003');
    const other = await login(wsNode, '13800137004');
    const [messages, outsider] = await Promise.all([connect(wsNode, token), connect(wsNode, other)]);

    const order = await buy(submitter, token, 'recover');
    assert.equal(order.status, 201);
    const beforePayment = await dashboard(wsNode, token);
    assert.equal(beforePayment.orders[0].status, 'AWAITING_PAYMENT');
    assert.equal(await redis.xLen(key('mint')), 0);
    assert.equal(beforePayment.assets.length, 0);
    await Promise.all([fixturePay(submitter.base, order.data), fixturePay(wsNode.base, order.data)]);
    await until(() => original.events, (events) => events.some(({ type }) => type === 'stalled'));
    assert.equal((await redis.xPending(key('mint'), 'mint-workers')).pending, 1);
    const stateBefore = await dashboard(submitter, token);
    assert.equal(stateBefore.assets.length, crashPoint === 'chain' ? 0 : 1);
    await original.crash();

    await start('worker');
    const state = await until(() => dashboard(submitter, token), (current) => current.orders[0]?.status === 'COMPLETED');
    const confirmation = await until(
      () => messages.filter(({ type }) => type === 'TX_CONFIRMED'),
      (items) => items.length === 1
    );
    assert.equal(confirmation[0].orderNo, order.data.orderNo);
    assert.equal(confirmation[0].txHash, state.assets[0].tx_hash);
    assert.equal(state.assets.length, 1);
    await until(() => redis.xPending(key('mint'), 'mint-workers'), ({ pending }) => pending === 0);
    assert.equal(await redis.xLen(key('mint')), 0);
    assert.equal(await redis.xLen(key('notifications')), 1);
    assert.equal(messages.filter(({ type }) => type === 'TX_CONFIRMED').length, 1);
    assert.equal(outsider.some(({ type }) => type === 'TX_CONFIRMED'), false);
    assert.equal((await db.query("SELECT COUNT(*)::int AS count FROM chain_ledger WHERE action = 'MINT'")).rows[0].count, 1);
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM mint_notification WHERE published = 1')).rows[0].count, 1);
    const remoteInbox = await request(wsNode, '/me/messages', { token });
    assert.deepEqual(remoteInbox.data.messages.map(({ kind, target }) => [kind, target]), [['ORDER_RECEIVED', order.data.orderNo]]);
    assert.deepEqual((await request(wsNode, '/me/messages', { token: other })).data.messages, []);
  });
}

test('a node broadcasts a rare drop to remote clients and sends a transfer only to its recipient', { timeout: 30000 }, async (t) => {
  const { start, connect, db } = await fixture(t);
  const [submitter, wsNode] = await Promise.all([start('worker'), start('http')]);
  const alice = await login(submitter, '13800137005');
  const bob = await login(wsNode, '13800137006');
  const [aliceEvents, bobEvents] = await Promise.all([connect(wsNode, alice), connect(wsNode, bob)]);
  const pool = await db.query('SELECT id, reward_spu_id FROM blind_box_pool');
  const configs = pool.rows.map(({ id, reward_spu_id }) => ({ id, probability_bp: reward_spu_id === 2 ? 10000 : 0 }));
  assert.equal((await request(wsNode, '/admin/pool-config', { admin: true, data: { configs } })).status, 200);
  const box = await buy(wsNode, alice, 'box');
  assert.equal(box.status, 201);
  await fixturePay(submitter.base, box.data);
  const state = await until(() => dashboard(wsNode, alice), ({ assets }) => assets.length === 1);
  const { id } = state.assets[0];
  const opened = await request(submitter, `/assets/${id}/open-box`, { token: alice, data: {} });
  assert.equal(opened.status, 200);
  assert.equal(opened.data.spu.id, 2);
  const [aliceBroadcast, bobBroadcast] = await Promise.all(
    [aliceEvents, bobEvents].map((events) => until(
      () => events.find(({ type }) => type === 'RARE_DROP_BROADCAST'), Boolean
    ))
  );
  assert.equal(aliceBroadcast.text, bobBroadcast.text);

  const transferred = await request(submitter, `/assets/${id}/transfer`, {
    token: alice, data: { targetPhone: '13800137006' }
  });
  assert.equal(transferred.status, 200);
  await until(() => bobEvents.find(({ type }) => type === 'TRANSFER_RECEIVED'), Boolean);
  assert.equal(aliceEvents.some(({ type }) => type === 'TRANSFER_RECEIVED'), false);
  assert.equal((await dashboard(wsNode, bob)).assets[0].id, id);
  assert.deepEqual((await request(wsNode, '/me/messages', { token: bob })).data.messages.map(({ kind, target }) => [kind, target]),
    [['TRANSFER_RECEIVED', String(id)]]);
});

test('catalogue launch and restock reminders are shared across API nodes', { timeout: 30000 }, async (t) => {
  const { start } = await fixture(t);
  const [first, second] = await Promise.all([start('http'), start('http')]);
  const token = await login(second, '13800137007');
  const edit = (node, action, heldStock) => request(node, '/admin/catalog/2', { admin: true, data: { action, heldStock } });
  assert.equal((await edit(first, 'PREVIEW')).status, 200);
  assert.equal((await request(second, '/me/follows/2', { token, data: { follow: true } })).status, 200);
  await Promise.all([edit(first, 'PUBLISH'), edit(second, 'PUBLISH')]);
  await edit(second, 'SET_HELD', 10);
  await edit(first, 'SET_HELD', 0);
  const response = await request(second, '/me/messages', { token });
  assert.deepEqual(response.data.messages.map(({ kind }) => kind), ['PRODUCT_RESTOCKED', 'PRODUCT_LAUNCHED']);
  assert.equal((await dashboard(first, token)).inbox.unreadCount, 2);
});

async function assetFixture(t, mode, materialCount, onSepolia = false) {
  const { start, db, connect } = await fixture(t);
  const { deploy, compile } = require('./fixtures/evm');
  let chain;
  if (onSepolia) {
    const { ethers } = require('ethers');
    const { SEPOLIA_RPC_URL: url, SEPOLIA_DEPLOYER_PRIVATE_KEY: privateKey, SEPOLIA_CONTRACT_ADDRESS: address } = process.env;
    assert.ok(url && privateKey && address, 'Use the Sepolia rehearsal script to configure the chain');
    const provider = new ethers.JsonRpcProvider(url, undefined, { cacheTimeout: -1, batchMaxCount: 1 });
    t.after(() => provider.destroy());
    assert.equal((await provider.getNetwork()).chainId, 11155111n);
    const admin = new ethers.Wallet(privateKey, provider);
    const contract = new ethers.Contract(address, compile().abi, admin);
    assert.equal(await contract.ASSET_OPERATION_VERSION(), 1n);
    assert.equal(await contract.hasRole(await contract.MINTER_ROLE(), admin.address), true);
    chain = { contract, provider, url, privateKey, admin };
  } else {
    chain = await deploy(t);
  }
  const { contract, provider, url, privateKey, admin, owner } = chain;
  const gatewayUrls = onSepolia ? process.env.SEPOLIA_WORKER_RPC_URLS || url : url;
  const chainEnv = { RPC_URLS: gatewayUrls, PLATFORM_PRIVATE_KEY: privateKey, CONTRACT_ADDRESS: await contract.getAddress(),
    ASSET_CHAIN_EXPECTED_ID: onSepolia ? '11155111' : '1337', ASSET_CHAIN_CONFIRMATIONS: onSepolia ? '2' : '1' };
  // A public RPC can accept a transaction without returning a usable response.
  // Keep the standby's asset reconciler idle until the primary reaches the crash hook.
  const standbyMode = onSepolia ? 'asset-standby' : 'worker';
  const [primary, standby] = await Promise.all([start(mode, chainEnv), start(standbyMode, chainEnv)]);
  const [sender, recipient, outsider] = await Promise.all([
    fixtureLogin(primary.base, '13800137701'), fixtureLogin(standby.base, '13800137702'), fixtureLogin(standby.base, '13800137703')
  ]);
  const ids = [];
  const runId = randomUUID();
  for (let serial = 1; serial <= materialCount; serial++) {
    const tx = await contract.mintCollectible(sender.user.wallet_address, 4, serial, `rehearsal-${runId}-${serial}`);
    const minted = await tx.wait(1, 150000);
    const created = await db.query(`INSERT INTO user_asset (user_id, spu_id, serial_no, status, tx_hash, block_height)
      VALUES ($1, 4, $2, 'NORMAL', $3, $4) RETURNING id`, [sender.user.id, serial, minted.hash, minted.blockNumber]);
    ids.push(created.rows[0].id);
  }
  const readStock = async () => (await db.query('SELECT available_stock FROM nft_spu WHERE id = 3')).rows[0].available_stock;
  const readOperation = async hash => (await db.query('SELECT * FROM asset_operation WHERE tx_hash = $1', [hash])).rows[0];
  const nonce = async (tag = 'latest') => BigInt(await provider.send('eth_getTransactionCount', [admin.address, tag]));
  return { primary, standby, db, provider, contract, sender, recipient, outsider, ids, readStock, readOperation, nonce, connect, owner };
}

const runOnSepolia = process.env.SILKROAD_SEPOLIA_REHEARSAL === '1';
for (const scenario of [
  { name: 'synthesis', kind: 'SYNTHESIZE', materials: 4, before: 4n, after: 1n, message: 'SYNTHESIS_COMPLETED' },
  { name: 'transfer', kind: 'TRANSFER', materials: 2, before: 2n, after: 1n, message: 'TRANSFER_RECEIVED' }
]) {
  const network = runOnSepolia ? 'Sepolia' : 'local EVM';
  test(`${network} ${scenario.name} survives a killed node after broadcast with one transaction and one inbox message`, { timeout: runOnSepolia ? 900000 : 35000 }, async (t) => {
    const { primary, standby, db, provider, contract, sender, recipient, outsider, ids, readStock, readOperation, nonce, connect } =
      await assetFixture(t, 'asset-broadcast', scenario.materials, runOnSepolia);
    const isSynthesis = scenario.kind === 'SYNTHESIZE';
    const ownerWallet = sender.user.wallet_address;
    const stock = await readStock();
    const beforeNonce = await nonce();
    if (runOnSepolia) assert.equal(await nonce('pending'), beforeNonce);
    assert.equal(await contract.balanceOf(ownerWallet, 4), scenario.before);
    const path = isSynthesis ? '/synthesis/execute' : `/assets/${ids[0]}/transfer`;
    const data = isSynthesis ? { targetSpuId: 3, materialAssetIds: ids.slice(0, 3) } : { targetPhone: recipient.user.phone };
    const options = { token: sender.token, data, key: 'recovery-' + scenario.name };
    const receiver = isSynthesis ? sender : recipient;
    const notificationEvents = await connect(standby, receiver.token);
    const submitted = request(primary, path, options).then(value => value, error => error);

    const { txHash } = await until(() => primary.events.find(event => event.type === 'stalled'), Boolean, runOnSepolia ? 90000 : 8000, runOnSepolia ? 500 : 50);
    if (!runOnSepolia) assert.equal((await provider.getTransactionReceipt(txHash)).status, 1);
    const pending = await readOperation(txHash);
    assert.equal(pending.state, 'PENDING');
    assert.match(pending.raw_tx, /^0x/);
    const operationPath = `/me/asset-operations/${pending.operation_id}`;
    const locked = await db.query('SELECT asset_id FROM asset_operation_input WHERE operation_id = $1 ORDER BY asset_id', [pending.operation_id]);
    assert.deepEqual(locked.rows.map(row => row.asset_id), isSynthesis ? ids.slice(0, 3) : [ids[0]]);
    const status = await request(standby, operationPath, { token: sender.token });
    assert.deepEqual(status.data, { operationId: pending.operation_id, state: 'PENDING', txHash, result: null });
    assert.equal((await request(standby, operationPath, { token: outsider.token })).status, 404);
    const preAssets = (await db.query('SELECT user_id, status FROM user_asset ORDER BY id')).rows;
    assert.deepEqual(preAssets, ids.map(() => ({ user_id: sender.user.id, status: 'NORMAL' })));
    assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM user_message')).rows[0].n, 0);
    const conflict = await request(standby, `/assets/${ids[0]}/transfer`, { token: sender.token, key: 'overlapping', data: { targetPhone: outsider.user.phone } });
    assert.equal(conflict.status, 409);

    if (runOnSepolia) await standby.startAssetReconciliation();
    await primary.crash();
    assert.ok((await submitted) instanceof Error);
    // Poll SQL only. The standby has to reconcile without another business request.
    const done = await until(() => readOperation(txHash), row => row?.state === 'COMPLETED', runOnSepolia ? 240000 : 8000, runOnSepolia ? 1000 : 50);
    const result = JSON.parse(done.result);
    assert.equal(result.txHash, txHash);
    assert.equal(done.raw_tx, null);
    assert.equal(await nonce(), beforeNonce + 1n);
    const mined = await provider.getTransactionReceipt(txHash);
    assert.equal(mined.status, 1);
    const events = await contract.queryFilter(contract.filters.AssetOperationProcessed(pending.operation_id), mined.blockNumber, mined.blockNumber);
    assert.deepEqual(events.map(event => event.transactionHash), [txHash]);
    assert.equal(await contract.balanceOf(ownerWallet, 4), scenario.after);
    if (isSynthesis) {
      assert.equal(await contract.balanceOf(ownerWallet, 3), 1n);
      assert.deepEqual(result.consumedAssetIds.slice().sort((a, b) => a - b), ids.slice(0, 3));
      assert.equal(await readStock(), stock - 1);
      const burned = (await db.query("SELECT id FROM user_asset WHERE status = 'BURNED' ORDER BY id")).rows.map(row => row.id);
      assert.deepEqual(burned, ids.slice(0, 3));
    } else {
      assert.equal(await contract.balanceOf(recipient.user.wallet_address, 4), 1n);
      assert.equal((await db.query('SELECT user_id FROM user_asset WHERE id = $1', [ids[0]])).rows[0].user_id, recipient.user.id);
      await until(() => notificationEvents.find(event => event.type === 'TRANSFER_RECEIVED'), Boolean);
    }
    const matchingAssets = (await db.query('SELECT id FROM user_asset WHERE tx_hash = $1', [txHash])).rows;
    assert.deepEqual(matchingAssets, [{ id: isSynthesis ? result.newAssetId : ids[0] }]);
    assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM chain_ledger WHERE tx_hash = $1', [txHash])).rows[0].n, 1);
    const inbox = await request(standby, '/me/messages', { token: receiver.token });
    assert.deepEqual(inbox.data.messages.map(row => [row.kind, row.proofHash, row.target]),
      [[scenario.message, txHash, String(matchingAssets[0].id)]]);
    assert.deepEqual((await request(standby, '/me/messages', { token: outsider.token })).data.messages, []);
    const replay = await request(standby, path, options);
    assert.equal(replay.status, 200);
    assert.equal(replay.data.operationId, pending.operation_id);
    assert.equal(replay.data.txHash, txHash);
    const incompatible = isSynthesis ? { ...data, materialAssetIds: ids.slice(1) } : { targetPhone: outsider.user.phone };
    assert.equal((await request(standby, path, { ...options, data: incompatible })).status, 409);
    assert.equal(await nonce(), beforeNonce + 1n);
    assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM user_message')).rows[0].n, 1);
    if (runOnSepolia) {
      assert.equal(await nonce('pending'), beforeNonce + 1n);
      t.diagnostic('SEPOLIA_EVIDENCE ' + JSON.stringify({ scenario: scenario.name, chainId: 11155111, contract: await contract.getAddress(),
        operationId: pending.operation_id, txHash, blockNumber: mined.blockNumber, nonceBefore: String(beforeNonce),
        nonceAfter: String(beforeNonce + 1n), assetRows: matchingAssets.length, ledgerRows: 1, inboxRows: 1 }));
    }
  });
}

test('a persisted transaction is broadcast after takeover and a mined revert releases the synthesis reservation', { timeout: 35000 }, async (t) => {
  const { primary, standby, provider, contract, owner, db, sender, ids, readStock, readOperation, nonce } =
    await assetFixture(t, 'asset-signed', 3);
  await (await contract.grantRole(await contract.PAUSER_ROLE(), owner.address)).wait();
  const beforeNonce = await nonce();
  const stock = await readStock();
  const options = { token: sender.token, key: 'will-revert', data: { targetSpuId: 3, materialAssetIds: ids } };
  const path = '/synthesis/execute';
  const submitted = request(primary, path, options).then(value => value, error => error);
  const { txHash } = await until(() => primary.events.find(event => event.type === 'stalled'), Boolean);
  assert.equal(await provider.getTransaction(txHash), null);
  assert.match((await readOperation(txHash)).raw_tx, /^0x/);
  assert.equal(await readStock(), stock - 1);
  await (await contract.connect(owner).pause()).wait();
  await primary.crash();
  assert.ok((await submitted) instanceof Error);
  const failed = await until(() => readOperation(txHash), row => row?.state === 'FAILED');
  assert.equal((await provider.getTransactionReceipt(txHash)).status, 0);
  assert.equal(await contract.processedAssetOperations(failed.operation_id), false);
  assert.equal(await nonce(), beforeNonce + 1n);
  assert.equal(await readStock(), stock);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM asset_operation_input')).rows[0].n, 0);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM user_message')).rows[0].n, 0);
  assert.equal((await request(standby, path, options)).status, 409);
  assert.equal(await nonce(), beforeNonce + 1n);
  await (await contract.connect(owner).unpause()).wait();
  const retry = await request(standby, path, { ...options, key: 'after-revert' });
  assert.equal(retry.status, 200);
  assert.notEqual(retry.data.operationId, failed.operation_id);
  assert.equal(await readStock(), stock - 1);
  assert.equal(await nonce(), beforeNonce + 2n);
});

test('V4.5 enforces airdrop uniqueness across nodes, syncs benefit transfer rotation and serves public explorer', { timeout: 30000 }, async (t) => {
  const { start, db } = await fixture(t);
  const [a, b] = await Promise.all([start('http'), start('http')]);
  const alice = await login(a, '13800137801');
  const bob = await login(b, '13800137802');

  const stockBefore = (await db.query('SELECT available_stock FROM nft_spu WHERE id = 4')).rows[0].available_stock;
  const attempts = await Promise.all([
    request(a, '/campaigns/redeem', { token: alice, data: { code: 'DUNHUANG2026' } }),
    request(b, '/campaigns/redeem', { token: alice, data: { code: 'DUNHUANG2026' } }),
  ]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 409]);
  const won = attempts.find(({ status }) => status === 200);
  assert.equal((await db.query('SELECT available_stock FROM nft_spu WHERE id = 4')).rows[0].available_stock, stockBefore - 1);

  const claimed = await request(a, `/assets/${won.data.assetId}/benefit/claim`, { token: alice, data: {} });
  assert.equal(claimed.status, 200);
  const oldCode = claimed.data.benefit.claimCode;

  const gifted = await request(b, `/assets/${won.data.assetId}/transfer`, {
    token: alice, key: 'dist-v45-gift', data: { targetPhone: '13800137802' },
  });
  assert.equal(gifted.status, 200);
  assert.equal((await request(a, '/admin/benefits/redeem', { admin: true, data: { claimCode: oldCode } })).status, 404);

  const bobBenefits = await request(a, '/me/benefits', { token: bob });
  assert.equal(bobBenefits.status, 200);
  const rotatedCode = bobBenefits.data.benefits[0].claimCode;
  assert.notEqual(rotatedCode, oldCode);

  const redeemed = await request(b, '/admin/benefits/redeem', { admin: true, data: { claimCode: rotatedCode } });
  assert.equal(redeemed.status, 200);
  assert.equal(redeemed.data.benefit.status, 'REDEEMED');

  const bobInbox = await request(a, '/me/messages', { token: bob });
  assert.ok(bobInbox.data.messages.some(({ kind }) => kind === 'BENEFIT_REDEEMED'));

  const explorer = await request(b, `/explorer/lookup?q=${encodeURIComponent(won.data.txHash)}`);
  assert.equal(explorer.status, 200);
  assert.equal(explorer.data.verified, true);
  assert.ok(explorer.data.records.some(record => record.txHash === won.data.txHash && /Z$/.test(record.createdAt)));

  const serial = await request(a, `/explorer/lookup?q=${encodeURIComponent(`4:${won.data.serialNo}`)}`);
  assert.equal(serial.status, 200);
  assert.ok(serial.data.matches.some(match => match.assetId === won.data.assetId && match.history.length > 0));
});

test('V4.6 shares the explorer rate limit and audit log across API nodes', { timeout: 30000 }, async (t) => {
  const { start, redis, key } = await fixture(t);
  const env = { RATE_LIMIT_DISABLED: '0', RATE_LIMIT_EXPLORER_MAX: '2', RATE_LIMIT_WINDOW_MS: '60000' };
  const [a, b] = await Promise.all([start('http', env), start('http', env)]);
  const lookup = node => fetch(node.base + '/api/v1/explorer/lookup');
  const responses = await Promise.all([lookup(a), lookup(b)]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  assert.deepEqual(responses.map(response => response.headers.get('x-ratelimit-remaining')).sort(), ['0', '1']);
  await Promise.all(responses.map(response => response.json()));

  const blocked = await lookup(a);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  assert.equal((await blocked.json()).code, 429);

  const buckets = await redis.keys(key('rl:explorer:*'));
  assert.equal(buckets.length, 1);
  assert.equal(await redis.get(buckets[0]), '3');
  assert.ok(await redis.pTTL(buckets[0]) > 0);
  await until(() => request(b, '/admin/audit-logs', { admin: true }),
    response => response.status === 200 && response.data.logs.some(log => log.eventType === 'RATE_LIMIT_EXCEEDED'));
});

test('V4.6 reads payment review order timestamps across PostgreSQL API nodes', { timeout: 30000 }, async (t) => {
  const { start, db } = await fixture(t);
  const [a, b] = await Promise.all([start('http'), start('http')]);
  const collector = await fixtureLogin(a.base, '13800137803');
  await db.query(`INSERT INTO trade_order (order_no, user_id, spu_id, amount, serial_no, status)
    VALUES ('DIST_REVIEW', $1, 2, 99, 42, 'PAYMENT_REVIEW')`, [collector.user.id]);
  const ops = await request(b, '/admin/ops', { admin: true });
  assert.equal(ops.status, 200);
  assert.equal(ops.data.summary.paymentReview, 1);
  assert.equal(ops.data.reviewOrders[0].orderNo, 'DIST_REVIEW');
  assert.match(ops.data.reviewOrders[0].createdAt, /^\d{4}-\d{2}-\d{2}T.*Z$/);
});
