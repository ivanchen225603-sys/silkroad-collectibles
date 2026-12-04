const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { openSqlite } = require('../infra/sqlite');
const { WebSocket } = require('ws');
const { commerce, testSecret, fixtureLogin, fixturePay } = require('./fixtures/commerce');

async function startBackend(filename, startWorker, env = {}) {
  const child = fork(__filename, ['serve', filename, String(startWorker)], {
    env: { ...process.env, ...env }
  });
  const [port] = await once(child, 'message');
  return {
    base: `http://127.0.0.1:${port}`,
    stop: async () => {
      const stopped = once(child, 'exit');
      child.send('stop');
      const [code] = await stopped;
      assert.equal(code, 0);
    }
  };
}

async function request(base, path, { token, data, key, adminKey } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (key) headers['X-Idempotency-Key'] = key;
  if (adminKey) headers['X-Admin-Key'] = adminKey;
  if (data) headers['Content-Type'] = 'application/json';
  const response = await fetch(base + '/api/v1' + path, {
    method: data ? 'POST' : 'GET', headers, body: data && JSON.stringify(data)
  });
  return { status: response.status, ...(await response.json()) };
}

async function waitFor(read, ready) {
  const deadline = Date.now() + 10000;
  do {
    const current = await read();
    if (ready(current)) return current;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail('Timed out waiting for persisted state');
}

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'silkroad-v42-'));
  return join(dir, 'test.db');
}

async function fixtureDb(filename) {
  return openSqlite(filename);
}

async function purchase(base, token, spuId, key) {
  const response = await request(base, '/orders/seckill', { token, key, data: { spuId } });
  if (response.status === 201) await fixturePay(base, response.data);
  return response;
}

function dashboard(base, token) {
  return request(base, '/me/dashboard', { token }).then((result) => result.data);
}

async function serve() {
  process.env.RPC_URLS = '';
  process.env.PLATFORM_PRIVATE_KEY = '';
  process.env.ADMIN_API_KEY = 'e2e-admin';
  process.env.SESSION_SECRET = testSecret;
  const { server, initDB, closeDB } = require('../server');
  await initDB({ filename: process.argv[3], startWorker: process.argv[4] === 'true', ...commerce });
  server.listen(0, '127.0.0.1', () => process.send(server.address().port));
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    server.close(async () => {
      await closeDB();
      if (process.connected) process.disconnect();
    });
  };
  process.on('message', stop);
  process.on('disconnect', stop);
}

if (process.argv[2] === 'serve') {
  serve().catch((err) => { console.error(err); process.exit(1); });
} else {
  test('two processes share stock and idempotency, and recover queued orders after restart', async (t) => {
    const filename = await fixture();
    t.after(() => rm(dirname(filename), { recursive: true, force: true }));
    const first = await startBackend(filename, false);
    let second;
    let orders;
    let token;
    try {
      second = await startBackend(filename, false);
      ({ token } = await fixtureLogin(first.base, '13800138999'));
      const db = await fixtureDb(filename);
      try {
        await db.run('UPDATE nft_spu SET available_stock = 3 WHERE id = 1');
      } finally { await db.close(); }

      const endpoints = [first.base, second.base];
      const duplicate = await Promise.all(endpoints.map((base) => request(base, '/orders/seckill', {
        token, key: 'same-attempt', data: { spuId: 1 }
      })));
      const alias = await request(second.base, '/orders/seckill', { token, key: 'pending-alias', data: { spuId: 1 } });
      assert.equal(alias.data.orderNo, duplicate[0].data.orderNo);
      await fixturePay(first.base, duplicate[0].data);
      const additional = [await purchase(first.base, token, 1, 'second'), await purchase(second.base, token, 1, 'third')];
      const competingOrders = await Promise.all(
        Array.from({ length: 6 }, (_, i) => purchase(endpoints[i % 2], token, 1, `attempt-${i}`))
      );
      const attempts = [...duplicate, ...additional, ...competingOrders];
      assert.equal(attempts[0].status, 201);
      assert.equal(attempts[0].data.orderNo, attempts[1].data.orderNo);
      assert.equal(attempts.filter((item) => item.status === 400).length, 6);
      orders = new Set(attempts.filter((item) => item.status === 201).map((item) => item.data.orderNo));
      assert.equal(orders.size, 3);
      assert.equal((await purchase(second.base, token, 1, 'pending-alias')).data.orderNo, duplicate[0].data.orderNo);
      const reused = await purchase(second.base, token, 2, 'same-attempt');
      assert.equal(reused.status, 409);
      const before = await dashboard(second.base, token);
      assert.equal(before.assets.length, 0);
      assert.equal(before.orders.filter(({ status }) => status === 'QUEUED_FOR_MINT').length, 3);
    } finally {
      await Promise.all([first.stop(), second?.stop()]);
    }

    const receiver = await startBackend(filename, false);
    const socket = new WebSocket(receiver.base.replace('http:', 'ws:') + '/ws?token=' + token);
    const notifications = [];
    socket.on('message', (payload) => {
      const message = JSON.parse(payload);
      if (message.type === 'TX_CONFIRMED') notifications.push(message);
    });
    let recovered;
    let competing;
    try {
      await once(socket, 'open');
      recovered = await startBackend(filename, true);
      competing = await startBackend(filename, true);
      const data = await waitFor(() => dashboard(recovered.base, token), ({ assets }) => assets.length === 3);
      assert.deepEqual(new Set(data.orders.map(({ order_no }) => order_no)), orders);
      assert.ok(data.orders.every(({ status }) => status === 'COMPLETED'));
      assert.deepEqual(data.assets.map(({ serial_no }) => serial_no).sort(), [1, 2, 3]);
      assert.equal(data.ledger.filter(({ action }) => action === 'MINT').length, 3);
      await waitFor(() => notifications, (items) => items.length === 3);
      assert.deepEqual(new Set(notifications.map(({ orderNo }) => orderNo)), orders);
      assert.equal((await purchase(competing.base, token, 1, 'after-restart')).status, 400);
    } finally {
      socket.terminate();
      await Promise.all([receiver.stop(), recovered?.stop(), competing?.stop()]);
    }
  });

  test('open-box allocates reward serials, applies pity once, and respects sold-out rewards', async (t) => {
    const filename = await fixture();
    const backend = await startBackend(filename, true);
    let db;
    t.after(async () => {
      await db?.close();
      await backend.stop();
      await rm(dirname(filename), { recursive: true, force: true });
    });
    const { token } = await fixtureLogin(backend.base, '13800138998');
    const outsider = await fixtureLogin(backend.base, '13800138997');
    db = await fixtureDb(filename);

    const buy = (id) => purchase(backend.base, token, id);
    assert.equal((await buy(4)).status, 201);
    for (let i = 0; i < 6; i++) assert.equal((await buy(1)).status, 201);
    const { assets } = await waitFor(() => dashboard(backend.base, token), (data) => data.assets.length === 7);
    const boxes = assets.filter(({ spu_id }) => spu_id === 1).map(({ id }) => id);
    const cfg = await db.all('SELECT id, reward_spu_id FROM blind_box_pool');
    const setPool = (weights) => request(backend.base, '/admin/pool-config', {
      adminKey: 'e2e-admin', data: { configs: cfg.map(({ id, reward_spu_id }) => ({ id, probability_bp: weights[reward_spu_id] })) }
    });
    assert.equal((await setPool({ 2: -1, 3: 1, 4: 10000 })).status, 400);
    assert.equal((await setPool({ 2: 0, 3: 0, 4: 10000 })).status, 200);
    const openBox = (assetId, actor = token) => request(backend.base, `/assets/${assetId}/open-box`, { token: actor, data: {} });
    assert.equal((await openBox(boxes[0], outsider.token)).status, 400);

    const [first, duplicate] = await Promise.all([openBox(boxes[0]), openBox(boxes[0])]);
    assert.equal(first.status, 200);
    assert.equal(duplicate.status, 200);
    assert.equal(first.data.txHash, duplicate.data.txHash);
    assert.equal(first.data.serialNo, 2);
    assert.equal(first.data.currentPity, 1);

    for (let i = 1; i < 4; i++) {
      const reward = await openBox(boxes[i]);
      assert.equal(reward.status, 200);
      assert.equal(reward.data.spu.id, 4);
      assert.equal(reward.data.currentPity, i + 1);
    }
    assert.equal((await openBox(boxes[4])).status, 409);
    assert.equal((await setPool({ 2: 1, 3: 1, 4: 9998 })).status, 200);
    await db.run('UPDATE nft_spu SET available_stock = 0 WHERE id = 2');
    await db.run('UPDATE nft_spu SET available_stock = 1 WHERE id = 3');
    const pity = await openBox(boxes[4]);
    assert.equal(pity.status, 200);
    assert.equal(pity.data.spu.id, 3);
    assert.equal(pity.data.isPityTriggered, true);
    assert.equal(pity.data.currentPity, 0);
    assert.equal(pity.data.albumMask, 6);
    assert.equal((await buy(3)).status, 400);
    assert.equal((await request(backend.base, '/synthesis/execute', { token, data: { targetSpuId: 3 } })).status, 400);

    await db.run('UPDATE nft_spu SET available_stock = 0 WHERE id = 4');
    assert.equal((await openBox(boxes[5])).status, 409);
    const data = await dashboard(backend.base, token);
    assert.equal(data.assets.find(({ id }) => id === boxes[5]).status, 'UNOPENED');
    assert.equal(data.ledger.filter(({ action }) => action === 'OPEN_BOX').length, 5);
    const nStock = await db.get('SELECT last_serial FROM nft_spu WHERE id = 4');
    assert.equal(nStock.last_serial, 5);
  });

  test('rare draws do not reset the fifth-opening guarantee, and exact synthesis and transfers are recorded privately', async (t) => {
    const filename = await fixture();
    const backend = await startBackend(filename, false);
    const db = await fixtureDb(filename);
    t.after(async () => {
      await db.close();
      await backend.stop();
      await rm(dirname(filename), { recursive: true, force: true });
    });
    const base = backend.base;
    const [alice, bob, outsider] = await Promise.all([
      fixtureLogin(base, '13800138001'), fixtureLogin(base, '13900138002'), fixtureLogin(base, '13700138003')
    ]);
    const insert = async (item, serial, status = 'NORMAL') =>
      (await db.get('INSERT INTO user_asset (user_id, spu_id, serial_no, status) VALUES (?, ?, ?, ?) RETURNING id',
        [alice.user.id, item, serial, status])).id;
    const boxes = [];
    for (let i = 1; i <= 5; i++) boxes.push(await insert(1, i, 'UNOPENED'));
    const camelA = await insert(4, 110);
    const camelB = await insert(4, 111);
    const backup = await insert(4, 112);
    const musician = await insert(3, 113);
    await insert(3, 114);
    await db.run('UPDATE blind_box_pool SET probability_bp = CASE WHEN reward_spu_id = 2 THEN 10000 ELSE 0 END');
    for (let index = 0; index < boxes.length; index++) {
      const opened = await request(base, `/assets/${boxes[index]}/open-box`, { token: alice.token, data: {} });
      assert.equal(opened.data.spu.rarity, 'SSR');
      assert.equal(opened.data.openedBoxCount, index + 1);
      assert.equal(opened.data.isPityTriggered, index === 4);
    }
    assert.equal((await dashboard(base, alice.token)).user.opened_box_count, 5);

    const synthesize = (ids, key) => request(base, '/synthesis/execute', {
      token: alice.token, key, data: { targetSpuId: 5, materialAssetIds: ids }
    });
    assert.equal((await synthesize([camelA, camelA, musician], 'duplicate')).status, 400);
    assert.equal((await synthesize([camelA, camelB, boxes[0]], 'wrong')).status, 409);
    const materials = [camelA, camelB, musician];
    const [made, retry] = await Promise.all([synthesize(materials, 'craft'), synthesize(materials, 'craft')]);
    assert.equal(made.status, 200);
    assert.equal(made.data.newAssetId, retry.data.newAssetId);
    assert.equal(made.data.txHash, retry.data.txHash);
    assert.deepEqual(made.data.consumedAssetIds.sort(), materials.sort());
    assert.equal((await synthesize([camelA, backup, musician], 'craft')).status, 409);
    const album = await dashboard(base, alice.token);
    assert.equal(album.user.album_mask, 15);
    assert.equal(album.user.sbt_badge_unlocked, 1);
    const badgeInbox = await request(base, '/me/messages', { token: alice.token });
    assert.deepEqual(badgeInbox.data.messages.map(({ kind, target }) => [kind, target]),
      [['BADGE_UNLOCKED', '101'], ['SYNTHESIS_COMPLETED', String(made.data.newAssetId)]]);
    assert.deepEqual(album.assets.filter(asset => asset.status === 'BURNED').map(asset => asset.id).sort(), materials);
    assert.equal(album.assets.find(asset => asset.id === backup).status, 'NORMAL');

    const transferPath = `/assets/${made.data.newAssetId}/transfer`;
    const gift = phone => request(base, transferPath, { token: alice.token, data: { targetPhone: phone } });
    assert.equal((await gift('123')).status, 400);
    assert.equal((await gift(alice.user.phone)).status, 400);
    assert.equal((await gift('13900138004')).status, 404);
    const transfers = await Promise.all([gift(bob.user.phone), gift(bob.user.phone)]);
    assert.deepEqual(transfers.map(result => result.status), [200, 200]);
    assert.equal(transfers[0].data.operationId, transfers[1].data.operationId);
    const receipt = (await dashboard(base, alice.token)).records.find(row => row.action === 'TRANSFER');
    assert.equal(receipt.recipient_masked, '139 **** 8002');
    assert.match(receipt.tx_hash, /^0x[0-9a-f]{64}$/);
    assert.equal((await dashboard(base, bob.token)).records[0].tx_hash, receipt.tx_hash);
    const recipientInbox = await request(base, '/me/messages', { token: bob.token });
    assert.deepEqual(recipientInbox.data.messages.map(({ kind, target, proofHash }) => [kind, target, proofHash]),
      [['TRANSFER_RECEIVED', String(made.data.newAssetId), receipt.tx_hash]]);
    assert.equal((await request(base, '/me/messages', { token: alice.token })).data.messages.length, 2);
    assert.deepEqual((await request(base, '/me/messages', { token: outsider.token })).data.messages, []);
    assert.deepEqual((await dashboard(base, outsider.token)).records, []);
    assert.ok((await dashboard(base, outsider.token)).ledger.every(row => !('recipient_masked' in row)));
  });

  test('V4.4 follows isolate launch and restock reminders, and read-all leaves later events unread', async (t) => {
    const filename = await fixture();
    const backend = await startBackend(filename, true);
    t.after(async () => { await backend.stop(); await rm(dirname(filename), { recursive: true, force: true }); });
    const { base } = backend;
    const [alice, bob, outsider] = await Promise.all([
      fixtureLogin(base, '13800138006'), fixtureLogin(base, '13800138007'), fixtureLogin(base, '13800138008')
    ]);
    const admin = (action, heldStock, adminKey = 'e2e-admin') => request(base, '/admin/catalog/2', {
      adminKey, data: { action, heldStock }
    });
    const follow = (account, value) => request(base, '/me/follows/2', { token: account.token, data: { follow: value } });
    const inbox = account => request(base, '/me/messages', { token: account.token }).then(result => result.data);
    const post = (account, path, data = {}) => request(base, path, { token: account.token, data });
    assert.equal((await request(base, '/me/messages')).status, 401);
    assert.equal((await admin('PREVIEW', undefined, 'wrong')).status, 403);
    assert.equal((await admin('PREVIEW')).data.release_state, 'PREVIEW');
    assert.equal((await post(alice, '/orders/seckill', { spuId: 2 })).status, 409);
    assert.deepEqual((await follow(alice, true)).data.followedSpuIds, [2]);
    assert.deepEqual((await follow(alice, true)).data.followedSpuIds, [2]);
    assert.equal((await follow(bob, true)).status, 200);
    const published = (await admin('PUBLISH')).data;
    await admin('PUBLISH');
    const first = await inbox(alice);
    assert.deepEqual(first.messages.map(row => row.kind), ['PRODUCT_LAUNCHED']);
    assert.deepEqual((await inbox(bob)).messages.map(row => row.kind), ['PRODUCT_LAUNCHED']);
    assert.equal((await post(outsider, `/me/messages/${first.messages[0].id}/read`)).status, 404);
    assert.equal((await request(base, '/me/messages?beforeId=' + first.messages[0].id, { token: outsider.token })).status, 404);
    assert.equal((await admin('SET_HELD', published.available_stock + 1)).status, 409);
    const held = published.available_stock - 1;
    assert.equal((await admin('SET_HELD', held)).data.available_stock, 1);
    const pending = await post(alice, '/orders/seckill', { spuId: 2 });
    assert.equal(pending.status, 201);
    assert.equal((await post(alice, `/orders/${pending.data.orderNo}/cancel`)).data.status, 'CANCELLED');
    assert.deepEqual((await inbox(alice)).messages.map(row => row.kind), ['PRODUCT_RESTOCKED', 'PRODUCT_LAUNCHED']);
    assert.deepEqual((await post(alice, '/me/messages/read-all', { throughId: first.throughId })).data,
      { unreadCount: 1, followedSpuIds: [2] });
    const restock = (await inbox(alice)).messages[0];
    for (let i = 0; i < 2; i++) assert.equal((await post(alice, `/me/messages/${restock.id}/read`)).data.unreadCount, 0);
    const readAt = (await inbox(alice)).messages[0].readAt;
    await post(alice, `/me/messages/${restock.id}/read`);
    assert.equal((await inbox(alice)).messages[0].readAt, readAt);
    assert.deepEqual((await follow(bob, false)).data.followedSpuIds, []);
    await admin('SET_HELD', held - 2);
    await admin('SET_HELD', held - 2);
    assert.equal((await inbox(bob)).messages.length, 2);
    assert.deepEqual((await inbox(outsider)).messages, []);

    const order = await purchase(base, alice.token, 2, 'inbox-order');
    assert.equal(order.status, 201);
    await fixturePay(base, order.data);
    await waitFor(() => dashboard(base, alice.token), state => state.orders.some(row => row.order_no === order.data.orderNo && row.status === 'COMPLETED'));
    const history = (await inbox(alice)).messages;
    assert.deepEqual(history.map(row => row.kind), ['ORDER_RECEIVED', 'PRODUCT_RESTOCKED', 'PRODUCT_RESTOCKED', 'PRODUCT_LAUNCHED']);
    assert.equal(history[0].target, order.data.orderNo);
  });

  test('V4.4 backfills legacy deliveries once and paginates history in time order', async (t) => {
    const filename = await fixture();
    let backend = await startBackend(filename, false);
    t.after(async () => { await backend?.stop(); await rm(dirname(filename), { recursive: true, force: true }); });
    const account = await fixtureLogin(backend.base, '13800138009');
    const db = await fixtureDb(filename);
    try {
      for (let i = 31; i > 0; i--) {
        await db.run(`INSERT INTO trade_order (order_no, user_id, spu_id, amount, status, created_at)
          VALUES (?, ?, 2, 99, 'COMPLETED', ?)`, [`legacy-${i}`, account.user.id, `2026-01-${String(i).padStart(2, '0')} 12:00:00`]);
      }
      await db.run("DELETE FROM app_migration WHERE name = 'v44-message-history'");
    } finally { await db.close(); }
    async function restart() {
      await backend.stop();
      backend = null;
      backend = await startBackend(filename, false);
    }
    const get = (query = '') => request(backend.base, '/me/messages' + query, { token: account.token }).then(response => response.data);
    await restart();
    const first = await get();
    assert.equal(first.messages.length, 30);
    assert.equal(first.messages[0].target, 'legacy-31');
    assert.equal(first.messages[29].target, 'legacy-2');
    const last = await get(`?beforeId=${first.nextBeforeId}`);
    assert.deepEqual(last.messages.map(row => row.target), ['legacy-1']);
    assert.equal(last.nextBeforeId, null);
    await restart();
    assert.deepEqual(await get(), first);
  });

  test('V4.3 admin protects stats and atomically applies complete, identified pool weights', async (t) => {
    const filename = await fixture();
    const backend = await startBackend(filename, true);
    t.after(async () => {
      await backend.stop();
      await rm(dirname(filename), { recursive: true, force: true });
    });
    const base = backend.base;
    const catalog = () => request(base, '/spus').then(result => result.data);
    const { pools } = await catalog();
    assert.deepEqual(pools.map(row => row.reward_rarity), ['SSR', 'SR', 'N']);
    assert.ok(pools.every(row => Number.isInteger(row.id) && row.id > 0));
    assert.equal(new Set(pools.map(row => row.id)).size, pools.length);
    const stats = (adminKey) => request(base, '/admin/stats', { adminKey });
    const update = (weights, adminKey = 'e2e-admin') => request(base, '/admin/pool-config', {
      adminKey, data: { configs: pools.map(({ id }, index) => ({ id, probability_bp: weights[index] })) }
    });
    assert.equal((await stats()).status, 403);
    assert.equal((await stats('')).status, 403);
    assert.equal((await stats('bad-key')).status, 403);
    assert.equal((await stats('e2e-admiX')).status, 403);
    assert.equal((await stats('e2e-admin-extra')).status, 403);
    assert.equal((await update([10000, 0, 0], 'bad-key')).status, 403);
    assert.equal((await update([9999, 0, 0])).status, 400);
    assert.deepEqual((await catalog()).pools.map(row => row.probability_bp), [1000, 3000, 6000]);
    assert.equal((await update([10000, 0, 0])).status, 200);
    assert.deepEqual((await catalog()).pools.map(row => row.probability_bp), [10000, 0, 0]);

    const { token } = await fixtureLogin(base, '13800139430');
    assert.equal((await request(base, '/assets/invalid/open-box', { token, data: {} })).status, 400);
    assert.equal((await request(base, '/assets/0/open-box', { token, data: {} })).status, 400);
    assert.equal((await purchase(base, token, 1)).status, 201);
    const data = await waitFor(() => dashboard(base, token), profile => profile.assets.length === 1);
    const reward = await request(base, `/assets/${data.assets[0].id}/open-box`, { token, data: {} });
    assert.equal(reward.data.spu.rarity, 'SSR');
    const summary = await stats('e2e-admin');
    assert.equal(summary.status, 200);
    assert.equal(summary.data.totalOrders, 1);
    assert.equal(summary.data.gmv, 29.9);
    assert.equal(summary.data.burnedCount, 0);
    assert.equal(summary.data.sbtCount, 0);
    assert.equal(summary.data.wsOnline, 0);
    assert.match(summary.data.contractAddress, /^0x[0-9a-fA-F]{40}$/);
  });

  test('V4.3 order history includes older orders, isolates owners and normalizes timestamps', async (t) => {
    const filename = await fixture();
    const backend = await startBackend(filename, false);
    t.after(async () => {
      await backend.stop();
      await rm(dirname(filename), { recursive: true, force: true });
    });
    const base = backend.base;
    const [owner, other] = await Promise.all([fixtureLogin(base, '13800139431'), fixtureLogin(base, '13800139432')]);
    const db = await fixtureDb(filename);
    try {
      for (let i = 0; i < 13; i++) await db.run(
        "INSERT INTO trade_order (order_no, user_id, spu_id, amount, status, created_at) VALUES (?, ?, 1, 29.9, 'CANCELLED', '2026-01-01 16:30:00')",
        [`HISTORY-${i}`, owner.user.id]
      );
    } finally { await db.close(); }
    assert.equal((await request(base, '/orders')).status, 401);
    assert.equal((await dashboard(base, owner.token)).orders.length, 10);
    const response = await request(base, '/orders', { token: owner.token });
    assert.equal(response.status, 200);
    assert.equal(response.data.orders.length, 13);
    assert.equal(response.data.orders[0].orderNo, 'HISTORY-12');
    assert.deepEqual(response.data.orders.at(-1), {
      orderNo: 'HISTORY-0', spuId: 1, serialNo: null, status: 'CANCELLED', amountMinor: 2990, expiresAt: null,
      createdAt: '2026-01-01T16:30:00Z'
    });
    assert.deepEqual((await request(base, '/orders', { token: other.token })).data.orders, []);
  });

  test('holds legacy queued orders for payment review and preserves existing serials', async (t) => {
    const filename = await fixture();
    t.after(() => rm(dirname(filename), { recursive: true, force: true }));
    const original = await startBackend(filename, false);
    let token;
    try {
      const loginData = await fixtureLogin(original.base, '13800138995');
      ({ token } = loginData);
      const db = await fixtureDb(filename);
      try {
        await db.exec(`
          DROP INDEX trade_order_idempotency;
          DROP INDEX trade_order_pending;
          ALTER TABLE trade_order DROP COLUMN serial_no;
          ALTER TABLE trade_order DROP COLUMN idempotency_key;
          ALTER TABLE trade_order DROP COLUMN mint_claim;
          ALTER TABLE trade_order DROP COLUMN mint_retry_at;
          ALTER TABLE nft_spu DROP COLUMN last_serial;
          UPDATE nft_spu SET available_stock = total_supply - 2 WHERE id = 1;
        `);
        await db.run(`
          INSERT INTO user_asset (user_id, spu_id, serial_no, status) VALUES (?, 1, 1, 'UNOPENED')
        `, [loginData.user.id]);
        await db.run(`
          INSERT INTO trade_order (order_no, user_id, spu_id, amount, status)
          VALUES ('LEGACY_PENDING', ?, 1, 29.9, 'QUEUED_FOR_MINT')
        `, [loginData.user.id]);
      } finally { await db.close(); }
    } finally { await original.stop(); }

    const upgraded = await startBackend(filename, true);
    try {
      await delay(650);
      const result = await dashboard(upgraded.base, token);
      assert.equal(result.orders[0].status, 'PAYMENT_REVIEW');
      assert.equal(result.assets.length, 1);
      assert.equal(result.assets[0].serial_no, 1);
      const spus = (await request(upgraded.base, '/spus')).data.spus;
      assert.equal(spus[0].available_stock, spus[0].total_supply - 2);
    } finally { await upgraded.stop(); }
  });

  test('V4.5 covers benefit claim/transfer-rotation/redemption, public explorer lookup, profile edit and airdrop redemption', async (t) => {
    const filename = await fixture();
    const backend = await startBackend(filename, false);
    t.after(async () => {
      await backend.stop();
      await rm(dirname(filename), { recursive: true, force: true });
    });
    const base = backend.base;
    const [alice, bob] = await Promise.all([
      fixtureLogin(base, '13800139501'),
      fixtureLogin(base, '13800139502'),
    ]);

    assert.equal((await request(base, '/me/profile', { token: alice.token, data: { realName: 'A' } })).status, 400);
    const renamed = await request(base, '/me/profile', { token: alice.token, data: { realName: '敦煌守护者' } });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.data.user.real_name, '敦煌守护者');

    const campaigns = await request(base, '/admin/campaigns', { adminKey: 'e2e-admin' });
    assert.equal(campaigns.status, 200);
    assert.ok(campaigns.data.campaigns.some((c) => c.code === 'DUNHUANG2026'));

    const createdCampaign = await request(base, '/admin/campaigns', {
      adminKey: 'e2e-admin',
      data: { code: 'SILK2026', title: '测试限时空投', spuId: 4, maxClaims: 5 }
    });
    assert.equal(createdCampaign.status, 201);
    const toggled = await request(base, `/admin/campaigns/${createdCampaign.data.campaign.id}/toggle`, {
      adminKey: 'e2e-admin', data: {}
    });
    assert.equal(toggled.data.campaign.active, false);
    assert.equal((await request(base, '/campaigns/redeem', { token: alice.token, data: { code: 'SILK2026' } })).status, 409);

    const redeemed = await request(base, '/campaigns/redeem', { token: alice.token, data: { code: 'DUNHUANG2026' } });
    assert.equal(redeemed.status, 200);
    assert.equal(redeemed.data.spu.id, 4);
    assert.match(redeemed.data.txHash, /^0x[0-9a-f]{64}$/);
    assert.equal((await request(base, '/campaigns/redeem', { token: alice.token, data: { code: 'DUNHUANG2026' } })).status, 409);

    const assetId = redeemed.data.assetId;
    const claimed = await request(base, `/assets/${assetId}/benefit/claim`, { token: alice.token, data: {} });
    assert.equal(claimed.status, 200);
    const oldCode = claimed.data.benefit.claimCode;
    assert.match(oldCode, /^SRB-[A-F0-9]{8}$/);
    assert.equal((await request(base, `/assets/${assetId}/benefit/claim`, { token: alice.token, data: {} })).data.benefit.claimCode, oldCode);

    const transferred = await request(base, `/assets/${assetId}/transfer`, {
      token: alice.token, key: 'v45-gift', data: { targetPhone: '13800139502' }
    });
    assert.equal(transferred.status, 200);
    assert.equal((await request(base, '/admin/benefits/redeem', {
      adminKey: 'e2e-admin', data: { claimCode: oldCode }
    })).status, 404);

    const bobBenefits = await request(base, '/me/benefits', { token: bob.token });
    assert.equal(bobBenefits.status, 200);
    assert.equal(bobBenefits.data.benefits.length, 1);
    const rotatedCode = bobBenefits.data.benefits[0].claimCode;
    assert.notEqual(rotatedCode, oldCode);

    const redeemedBenefit = await request(base, '/admin/benefits/redeem', {
      adminKey: 'e2e-admin', data: { claimCode: rotatedCode }
    });
    assert.equal(redeemedBenefit.status, 200);
    assert.equal(redeemedBenefit.data.benefit.status, 'REDEEMED');
    assert.equal((await request(base, '/admin/benefits/redeem', {
      adminKey: 'e2e-admin', data: { claimCode: rotatedCode }
    })).status, 409);

    const bobInbox = await request(base, '/me/messages', { token: bob.token });
    assert.ok(bobInbox.data.messages.some((m) => m.kind === 'BENEFIT_REDEEMED'));
    const aliceInbox = await request(base, '/me/messages', { token: alice.token });
    assert.ok(aliceInbox.data.messages.some((m) => m.kind === 'AIRDROP_RECEIVED'));

    const explorerTx = await request(base, `/explorer/lookup?q=${encodeURIComponent(redeemed.data.txHash)}`);
    assert.equal(explorerTx.status, 200);
    assert.equal(explorerTx.data.mode, 'tx');
    assert.equal(explorerTx.data.verified, true);
    assert.equal(JSON.stringify(explorerTx.data).includes('13800139501'), false);

    const explorerAsset = await request(base, `/explorer/lookup?q=${encodeURIComponent(`4:#${redeemed.data.serialNo}`)}`);
    assert.equal(explorerAsset.status, 200);
    assert.equal(explorerAsset.data.mode, 'asset');
    assert.equal(explorerAsset.data.verified, true);
    assert.equal(explorerAsset.data.matches[0].holderWalletMasked.startsWith('0x'), true);
    assert.equal(JSON.stringify(explorerAsset.data).includes('13800139502'), false);
  });

  test('V4.6 ready probe, security headers, WS first-frame AUTH and production config guard', async (t) => {
    const { validateProductionConfig } = require('../infra/security');
    assert.throws(() => validateProductionConfig({
      env: { NODE_ENV: 'production' },
      masterSecret: 'SilkRoad_V42_Master_Secret_2026_!@#',
      sessionSecret: 'short',
      adminApiKey: 'valid-admin-key-123456'
    }), /MASTER_SECRET/);
    assert.throws(() => validateProductionConfig({
      env: { NODE_ENV: 'production' },
      masterSecret: 'A'.repeat(32),
      sessionSecret: 'B'.repeat(32),
      adminApiKey: 'short'
    }), /ADMIN_API_KEY/);

    const filename = await fixture();
    const backend = await startBackend(filename, false, { WS_DISABLE_QUERY_TOKEN: '1' });
    t.after(async () => {
      await backend.stop();
      await rm(dirname(filename), { recursive: true, force: true });
    });

    const readyRes = await fetch(backend.base + '/api/v1/ready', { headers: { 'X-Request-Id': 'req-v46-probe' } });
    assert.equal(readyRes.status, 200);
    assert.equal(readyRes.headers.get('x-request-id'), 'req-v46-probe');
    assert.equal(readyRes.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(readyRes.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
    const readyBody = await readyRes.json();
    assert.equal(readyBody.ready, true);
    assert.equal(readyBody.version, '4.6.0');

    const { token, user } = await fixtureLogin(backend.base, '13800139601');
    const wsUrl = backend.base.replace('http:', 'ws:') + '/ws?token=' + encodeURIComponent(token);
    const ws = new WebSocket(wsUrl);
    try {
      const messages = [];
      ws.on('message', (raw) => messages.push(JSON.parse(raw)));
      await once(ws, 'open');

      const connected = await waitFor(() => messages[0], Boolean);
      assert.equal(connected.type, 'CONNECTED');
      assert.equal(connected.authenticated, false);

      ws.send(JSON.stringify({ type: 'AUTH', token }));
      const authOk = await waitFor(() => messages.find((m) => m.type === 'AUTH_OK'), Boolean);
      assert.equal(authOk.userId, user.id);
    } finally {
      ws.terminate();
    }
  });

  test('V4.6 rate limiter enforces 429 with Retry-After and writes audit log', async (t) => {
    const filename = await fixture();
    const backend = await startBackend(filename, false, { RATE_LIMIT_EXPLORER_MAX: '2' });
    t.after(async () => {
      await backend.stop();
      await rm(dirname(filename), { recursive: true, force: true });
    });

    const first = await fetch(backend.base + '/api/v1/explorer/lookup');
    const second = await fetch(backend.base + '/api/v1/explorer/lookup');
    const third = await fetch(backend.base + '/api/v1/explorer/lookup');
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers.get('retry-after')) >= 1);

    await delay(50);
    const logs = await request(backend.base, '/admin/audit-logs', { adminKey: 'e2e-admin' });
    assert.equal(logs.status, 200);
    assert.ok(logs.data.logs.some((l) => l.eventType === 'RATE_LIMIT_EXCEEDED'));
  });

  test('V4.6 admin ops console resolves PAYMENT_REVIEW orders and dynamic catalog + recipes work', async (t) => {
    const filename = await fixture();
    const backend = await startBackend(filename, true);
    t.after(async () => {
      await backend.stop();
      await rm(dirname(filename), { recursive: true, force: true });
    });

    const collector = await fixtureLogin(backend.base, '13800139611');
    const db = await fixtureDb(filename);
    try {
      await db.run('UPDATE nft_spu SET available_stock = 9 WHERE id = 2');
      await db.run(
        `INSERT INTO trade_order (order_no, user_id, spu_id, amount, amount_minor, serial_no, status)
         VALUES ('REVIEW_RELEASE_1', ?, 2, 99.0, 9900, 42, 'PAYMENT_REVIEW'),
                ('REVIEW_VERIFY_1', ?, 2, 99.0, 9900, 43, 'PAYMENT_REVIEW')`,
        [collector.user.id, collector.user.id]
      );
    } finally { await db.close(); }

    const ops = await request(backend.base, '/admin/ops', { adminKey: 'e2e-admin' });
    assert.equal(ops.status, 200);
    assert.equal(ops.data.summary.paymentReview, 2);
    assert.equal(ops.data.reviewOrders.length, 2);

    const released = await request(backend.base, '/admin/orders/REVIEW_RELEASE_1/resolve-review', {
      adminKey: 'e2e-admin',
      data: { action: 'RELEASE_STOCK', note: '未查到银行入账' }
    });
    assert.equal(released.status, 200);
    assert.equal(released.data.order.status, 'CANCELLED');

    const verified = await request(backend.base, '/admin/orders/REVIEW_VERIFY_1/resolve-review', {
      adminKey: 'e2e-admin',
      data: { action: 'MARK_VERIFIED', paymentTxId: 'wx-manual-420001' }
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.data.order.status, 'QUEUED_FOR_MINT');

    await waitFor(async () => dashboard(backend.base, collector.token), (d) =>
      d.orders.some((o) => o.order_no === 'REVIEW_VERIFY_1' && o.status === 'COMPLETED')
    );

    const createdSpu = await request(backend.base, '/admin/catalog', {
      adminKey: 'e2e-admin',
      data: {
        title: '莫高窟飞天·第二季限定',
        series: '丝路幻境第二季',
        rarity: 'SSR',
        totalSupply: 30,
        price: 58.5,
        releaseState: 'LIVE',
        empowerment: '第二季纪念数字徽章'
      }
    });
    assert.equal(createdSpu.status, 201);
    const spu6Id = createdSpu.data.spu.id;
    assert.ok(spu6Id >= 6);

    const bought = await purchase(backend.base, collector.token, spu6Id, 'buy-spu-6');
    assert.equal(bought.status, 201);
    await waitFor(async () => dashboard(backend.base, collector.token), (d) =>
      d.assets.some((a) => a.spu_id === spu6Id)
    );

    const customTarget = await request(backend.base, '/admin/catalog', {
      adminKey: 'e2e-admin',
      data: { title: '星海玉璧·合成典藏', series: '丝路幻境第二季', rarity: 'UR', totalSupply: 10, price: 0, releaseState: 'LIVE' }
    });
    assert.equal(customTarget.status, 201);
    const targetId = customTarget.data.spu.id;

    const recipeRes = await request(backend.base, '/admin/recipes', {
      adminKey: 'e2e-admin',
      data: { targetSpuId: targetId, materials: [{ spuId: spu6Id, count: 1 }] }
    });
    assert.equal(recipeRes.status, 200);
    assert.deepEqual(recipeRes.data.recipes[targetId], [{ spuId: spu6Id, count: 1 }]);

    const synthesized = await request(backend.base, '/synthesis/execute', {
      token: collector.token,
      key: 'craft-dynamic-target',
      data: { targetSpuId: targetId }
    });
    assert.equal(synthesized.status, 200);
    assert.equal(synthesized.data.consumedAssetIds.length, 1);

    const auditLogs = await request(backend.base, '/admin/audit-logs', { adminKey: 'e2e-admin' });
    assert.ok(auditLogs.data.logs.some((l) => l.eventType === 'ADMIN_SPU_CREATED'));
    assert.ok(auditLogs.data.logs.some((l) => l.eventType === 'PAYMENT_REVIEW_VERIFIED'));
  });
}
