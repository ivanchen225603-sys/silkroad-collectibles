const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { openSqlite } = require('../infra/sqlite');
const { createPayment, createVerification } = require('../infra/commerce_providers');
const { testSecret } = require('./fixtures/commerce');

function pem(key, type) {
  return key.export({ type, format: 'pem' });
}

function providerFixture() {
  const merchant = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const platform = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const env = {
    WECHAT_PAY_APP_ID: 'local-app',
    WECHAT_PAY_MCH_ID: 'local-merchant',
    WECHAT_PAY_MCH_SERIAL: 'merchant-certificate',
    WECHAT_PAY_PRIVATE_KEY: pem(merchant.privateKey, 'pkcs8'),
    WECHAT_PAY_PUBLIC_KEY_ID: 'platform-public-key',
    WECHAT_PAY_PUBLIC_KEY: pem(platform.publicKey, 'spki'),
    WECHAT_PAY_API_V3_KEY: 'abcdefgh12345678abcdefgh12345678',
    WECHAT_PAY_NOTIFY_URL: 'https://example.test/api/v1/payments/wechat/notify',
    TWILIO_ACCOUNT_SID: 'local-account',
    TWILIO_AUTH_TOKEN: 'local-token',
    TWILIO_VERIFY_SERVICE_SID: 'local-service'
  };

  function sign(raw, timestamp = Math.floor(Date.now() / 1000)) {
    const nonce = crypto.randomBytes(12).toString('hex');
    const message = Buffer.concat([Buffer.from(`${timestamp}\n${nonce}\n`), Buffer.from(raw), Buffer.from('\n')]);
    return {
      'wechatpay-serial': env.WECHAT_PAY_PUBLIC_KEY_ID,
      'wechatpay-nonce': nonce,
      'wechatpay-timestamp': String(timestamp),
      'wechatpay-signature': crypto.sign('sha256', message, platform.privateKey).toString('base64')
    };
  }

  const upstream = new Map();
  let createCount = 0;
  function receipt(order, overrides = {}) {
    return {
      appid: env.WECHAT_PAY_APP_ID, mchid: env.WECHAT_PAY_MCH_ID,
      out_trade_no: order.orderNo, trade_state: 'SUCCESS', transaction_id: 'pay-' + order.orderNo,
      amount: { total: order.amountMinor, currency: 'CNY' }, ...overrides
    };
  }

  const verificationProvider = createVerification(env, async (url, options) => {
    const body = options.body;
    if (url.endsWith('/Verifications')) {
      const to = body.get('To');
      assert.equal(body.get('Channel'), 'sms');
      return Response.json({ sid: 'verify-' + to, to, status: 'pending' });
    }
    const sid = body.get('VerificationSid');
    assert.ok(url.endsWith('/VerificationCheck') && sid.startsWith('verify-+86'));
    return Response.json({ sid, to: sid.slice('verify-'.length), status: body.get('Code') === '246810' ? 'approved' : 'pending' });
  });

  const paymentProvider = createPayment(env, async (url, options) => {
    const target = new URL(url);
    const auth = Object.fromEntries([...options.headers.Authorization.matchAll(/(\w+)="([^"]+)"/g)].map((m) => [m[1], m[2]]));
    assert.equal(auth.mchid, env.WECHAT_PAY_MCH_ID);
    const signed = Buffer.from(`${options.method}\n${target.pathname + target.search}\n${auth.timestamp}\n${auth.nonce_str}\n${options.body || ''}\n`);
    assert.ok(crypto.verify('sha256', signed, merchant.publicKey, Buffer.from(auth.signature, 'base64')));
    let data, status = 200;
    if (target.pathname.endsWith('/native')) {
      createCount++;
      const order = JSON.parse(options.body);
      assert.deepEqual(order.amount, { total: 2990, currency: 'CNY' });
      upstream.set(order.out_trade_no, receipt({ orderNo: order.out_trade_no, amountMinor: order.amount.total }, { trade_state: 'NOTPAY' }));
      data = { code_url: 'weixin://wxpay/bizpayurl?pr=localfixture' };
    } else if (target.pathname.endsWith('/close')) {
      const id = target.pathname.split('/').at(-2);
      upstream.get(id).trade_state = 'CLOSED';
      return new Response(null, { status: 204 });
    } else {
      data = upstream.get(target.pathname.split('/').at(-1));
      if (!data) {
        status = 404;
        data = { code: 'ORDER_NOT_EXIST' };
      }
    }
    const raw = JSON.stringify(data);
    return new Response(raw, { status, headers: sign(raw) });
  });

  function notification(data, stale) {
    const nonce = 'localnonce12';
    const associatedData = 'transaction';
    const cipher = crypto.createCipheriv('aes-256-gcm', env.WECHAT_PAY_API_V3_KEY, nonce);
    cipher.setAAD(Buffer.from(associatedData));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final(), cipher.getAuthTag()]).toString('base64');
    const raw = JSON.stringify({
      event_type: 'TRANSACTION.SUCCESS', resource: { algorithm: 'AEAD_AES_256_GCM', nonce, associated_data: associatedData, ciphertext }
    });
    const headers = stale ? sign(raw, Math.floor(Date.now() / 1000) - 600) : sign(raw);
    return { raw, headers };
  }

  return { verificationProvider, paymentProvider, notification, receipt, upstream, get createCount() { return createCount; } };
}

test('verified login and signed merchant confirmation gate minting, retries and expiry', { timeout: 30000 }, async () => {
  const fixture = providerFixture();
  process.env.SESSION_SECRET = testSecret;
  process.env.RPC_URLS = '';
  process.env.PLATFORM_PRIVATE_KEY = '';
  const { server, initDB, closeDB, signJwt } = require('../server');
  const dir = await mkdtemp(join(tmpdir(), 'silkroad-payment-'));
  const filename = join(dir, 'payment.db');
  await initDB({ filename, ...fixture });
  const database = await openSqlite(filename);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const phone = '13800138067';

  async function request(path, { body, token, post = body !== undefined, raw, headers } = {}) {
    const response = await fetch(base + path, {
      method: post ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }), ...headers },
      body: raw ?? (body && JSON.stringify(body))
    });
    return { status: response.status, ...(response.status === 204 ? {} : await response.json()) };
  }

  try {
    const login = (code, target = phone) => request('/auth/login', { body: { phone: target, code } });
    assert.equal((await login(undefined)).status, 400);
    assert.equal((await login('246810')).status, 401);
    const sent = await request('/auth/code', { body: { phone } });
    assert.equal(sent.status, 200);
    assert.equal(sent.data.expiresAt - sent.data.resendAt, 240000);
    assert.equal((await request('/auth/code', { body: { phone } })).status, 429);
    assert.equal((await login('111111')).status, 401);
    assert.equal((await login('246810', '13800138068')).status, 401);
    const expiredPhone = '13800138069';
    assert.equal((await request('/auth/code', { body: { phone: expiredPhone } })).status, 200);
    await database.run('UPDATE phone_challenge SET expires_at = ? WHERE phone = ?', [Date.now() - 1, expiredPhone]);
    assert.equal((await login('246810', expiredPhone)).status, 401);
    const attempts = await Promise.all([login('246810'), login('246810')]);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 401]);
    const { token, user } = attempts.find(({ status }) => status === 200).data;
    assert.equal(user.encrypted_key, undefined);
    const trusted = { token };
    const legacy = signJwt({ id: user.id, phone });
    assert.equal((await request('/orders/seckill', { token: legacy, body: { spuId: 1 } })).status, 401);

    const buy = () => request('/orders/seckill', { ...trusted, body: { spuId: 1 } });
    const placed = await buy();
    assert.equal(placed.status, 201);
    const order = placed.data;
    assert.equal(order.status, 'AWAITING_PAYMENT');
    assert.equal(order.amountMinor, 2990);
    const checkoutPath = `/orders/${order.orderNo}/checkout`;
    const [first, second] = await Promise.all([
      request(checkoutPath, { ...trusted, post: true }),
      request(checkoutPath, { ...trusted, post: true })
    ]);
    assert.equal(first.status, 200);
    assert.equal(second.data.qrCode, first.data.qrCode);
    assert.match(first.data.qrCode, /^data:image\/png;base64,/);
    assert.equal(fixture.createCount, 1);

    const notify = ({ raw, headers }) => request('/payments/wechat/notify', { post: true, raw, headers });
    const valid = fixture.notification(fixture.receipt(order));
    assert.equal((await notify({ ...valid, raw: valid.raw + ' ' })).status, 400);
    assert.equal((await notify(fixture.notification(fixture.receipt(order), true))).status, 400);
    assert.equal((await notify(fixture.notification(fixture.receipt(order, { mchid: 'different' })))).status, 400);
    assert.equal((await notify(fixture.notification(fixture.receipt(order, { amount: { total: 1, currency: 'CNY' } })))).status, 400);
    assert.equal((await notify(fixture.notification(fixture.receipt(order, { trade_state: 'NOTPAY' })))).status, 400);
    await delay(600);
    const before = await request('/me/dashboard', trusted);
    assert.equal(before.data.orders[0].status, 'AWAITING_PAYMENT');
    assert.equal(before.data.assets.length, 0);

    const results = await Promise.all([notify(valid), notify(valid)]);
    assert.deepEqual(results.map(({ status }) => status), [204, 204]);
    let completed;
    for (let attempt = 0; attempt < 100; attempt++) {
      completed = await request('/me/dashboard', trusted);
      if (completed.data.orders[0].status === 'COMPLETED') break;
      await delay(30);
    }
    assert.equal(completed.data.orders[0].status, 'COMPLETED');
    assert.equal(completed.data.assets.length, 1);
    assert.equal((await notify(valid)).status, 204);
    assert.equal((await request('/me/dashboard', trusted)).data.assets.length, 1);

    const missed = (await buy()).data;
    fixture.upstream.set(missed.orderNo, fixture.receipt(missed));
    const queried = await request(`/orders/${missed.orderNo}/payment`, trusted);
    assert.equal(queried.data.status, 'QUEUED_FOR_MINT');

    const expired = (await buy()).data;
    assert.equal((await request(`/orders/${expired.orderNo}/checkout`, { ...trusted, post: true })).status, 200);
    await database.run('UPDATE trade_order SET payment_due_at = ? WHERE order_no = ?', [Date.now() - 1, expired.orderNo]);
    const stock = await database.get('SELECT available_stock FROM nft_spu WHERE id = 1');
    const paymentPath = `/orders/${expired.orderNo}/payment`;
    const expiredChecks = await Promise.all([request(paymentPath, trusted), request(paymentPath, trusted)]);
    assert.deepEqual(expiredChecks.map(({ data }) => data.status), ['PAYMENT_EXPIRED', 'PAYMENT_EXPIRED']);
    assert.equal((await database.get('SELECT available_stock FROM nft_spu WHERE id = 1')).available_stock, stock.available_stock + 1);
    assert.equal((await notify(fixture.notification(fixture.receipt(expired)))).status, 409);

    const cancelled = (await buy()).data;
    const cancelPath = `/orders/${cancelled.orderNo}/cancel`;
    assert.equal((await request(`/orders/${cancelled.orderNo}/checkout`, { ...trusted, post: true })).status, 200);
    const reserved = await database.get('SELECT available_stock FROM nft_spu WHERE id = 1');
    const cancellations = await Promise.all([request(cancelPath, { ...trusted, body: {} }), request(cancelPath, { ...trusted, body: {} })]);
    assert.deepEqual(cancellations.map(({ data }) => data.status), ['CANCELLED', 'CANCELLED']);
    assert.equal((await database.get('SELECT available_stock FROM nft_spu WHERE id = 1')).available_stock, reserved.available_stock + 1);

    const paid = (await buy()).data;
    fixture.upstream.set(paid.orderNo, fixture.receipt(paid));
    const settledBeforeCancel = await request(`/orders/${paid.orderNo}/cancel`, { ...trusted, body: {} });
    assert.equal(settledBeforeCancel.data.status, 'QUEUED_FOR_MINT');
    assert.equal((await database.get('SELECT available_stock FROM nft_spu WHERE id = 1')).available_stock, reserved.available_stock);
  } finally {
    const stopped = once(server, 'close');
    server.close();
    await stopped;
    await closeDB();
    await database.close();
    await rm(dir, { recursive: true, force: true });
  }
});
