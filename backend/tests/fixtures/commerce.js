const assert = require('node:assert/strict');
const { CommerceError } = require('../../infra/commerce_providers');

const verificationCode = '246810';
const testSecret = 'silkroad-session-secret-for-automated-tests-2026';

const commerce = {
  verificationProvider: {
    async send(phone) { return 'verification-' + phone; },
    async check(phone, sid, code) { return sid === 'verification-' + phone && code === verificationCode; }
  },
  paymentProvider: {
    async create(order) { return 'weixin://wxpay/fixture/' + order.order_no; },
    async lookup(orderNo) { return { orderNo, state: 'MISSING' }; },
    async close() {},
    notification(headers, body) {
      if (headers['x-fixture-payment'] !== 'fixture-only') throw new CommerceError(400, 'invalid fixture signature');
      return JSON.parse(body.toString('utf8'));
    }
  }
};

async function fixtureLogin(base, phone, realName) {
  const post = (path, body) => fetch(base + '/api/v1/auth/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  assert.equal((await post('code', { phone })).status, 200);
  const response = await post('login', { phone, realName, code: verificationCode });
  assert.equal(response.status, 200);
  return (await response.json()).data;
}

async function fixturePay(base, order) {
  const response = await fetch(base + '/api/v1/payments/wechat/notify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Fixture-Payment': 'fixture-only' },
    body: JSON.stringify({
      orderNo: order.orderNo, amount: order.amountMinor, currency: 'CNY',
      state: 'SUCCESS', transactionId: 'fixture-' + order.orderNo
    })
  });
  assert.equal(response.status, 204);
}

module.exports = { commerce, testSecret, fixtureLogin, fixturePay };
