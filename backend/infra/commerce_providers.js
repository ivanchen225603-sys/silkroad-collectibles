const crypto = require('node:crypto');

class CommerceError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function configValues(env, names) {
  const values = names.map((name) => env[name]);
  if (values.every((value) => !value)) return null;
  if (values.some((value) => !value)) throw new Error(`Incomplete commerce configuration: ${names.join(', ')}`);
  return values;
}

function createVerification(env = process.env, request = fetch) {
  const config = configValues(env, ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_VERIFY_SERVICE_SID']);
  if (!config) return null;
  const [account, token, service] = config;
  const authorization = 'Basic ' + Buffer.from(`${account}:${token}`).toString('base64');

  async function call(route, fields) {
    const response = await request(`https://verify.twilio.com/v2/Services/${encodeURIComponent(service)}/${route}`, {
      method: 'POST', headers: { Authorization: authorization },
      body: new URLSearchParams(fields), signal: AbortSignal.timeout(5000), redirect: 'error'
    });
    if (response.status === 404 && route === 'VerificationCheck') return null;
    if (response.status === 429) throw new CommerceError(429, '验证码请求过于频繁，请稍后重试');
    if (!response.ok) throw new CommerceError(502, '短信验证服务暂不可用');
    return response.json();
  }

  return {
    async send(phone) {
      const result = await call('Verifications', { To: '+86' + phone, Channel: 'sms' });
      if (result.status !== 'pending' || !result.sid || result.to !== '+86' + phone) {
        throw new CommerceError(502, '短信验证服务未接受请求');
      }
      return result.sid;
    },
    async check(phone, sid, code) {
      const result = await call('VerificationCheck', { VerificationSid: sid, Code: code });
      return result?.status === 'approved' && result.sid === sid && result.to === '+86' + phone;
    }
  };
}

function createPayment(env = process.env, request = fetch) {
  const config = configValues(env, [
    'WECHAT_PAY_APP_ID', 'WECHAT_PAY_MCH_ID', 'WECHAT_PAY_MCH_SERIAL', 'WECHAT_PAY_PRIVATE_KEY',
    'WECHAT_PAY_PUBLIC_KEY_ID', 'WECHAT_PAY_PUBLIC_KEY', 'WECHAT_PAY_API_V3_KEY', 'WECHAT_PAY_NOTIFY_URL'
  ]);
  if (!config) return null;
  const [appid, mchid, merchantSerial, merchantKey, publicKeyId, platformKey, apiKey, notifyUrl] = config;
  const privateKey = crypto.createPrivateKey(merchantKey.replace(/\\n/g, '\n'));
  const publicKey = crypto.createPublicKey(platformKey.replace(/\\n/g, '\n'));
  const secret = Buffer.from(apiKey);
  if (secret.length !== 32 || new URL(notifyUrl).protocol !== 'https:') {
    throw new Error('WeChat Pay requires a 32-byte API v3 key and an HTTPS notification URL');
  }

  function signatureValid(header, body) {
    const timestamp = header('wechatpay-timestamp');
    const nonce = header('wechatpay-nonce');
    const signature = header('wechatpay-signature');
    if (header('wechatpay-serial') !== publicKeyId || !/^\d{10}$/.test(timestamp || '') ||
        Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 || !nonce || !signature) return false;

    const signed = Buffer.concat([Buffer.from(`${timestamp}\n${nonce}\n`), body, Buffer.from('\n')]);
    return crypto.verify('sha256', signed, publicKey, Buffer.from(signature, 'base64'));
  }

  async function api(method, path, payload) {
    const body = payload ? JSON.stringify(payload) : '';
    const timestamp = Math.floor(Date.now() / 1000);
    const nonce = crypto.randomBytes(16).toString('hex');
    const signature = crypto.sign('sha256', Buffer.from(`${method}\n${path}\n${timestamp}\n${nonce}\n${body}\n`), privateKey).toString('base64');
    const authorization = `WECHATPAY2-SHA256-RSA2048 mchid="${mchid}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${merchantSerial}",signature="${signature}"`;
    const response = await request('https://api.mch.weixin.qq.com' + path, {
      method, body: payload ? body : undefined, signal: AbortSignal.timeout(5000), redirect: 'error',
      headers: { Authorization: authorization, Accept: 'application/json', 'Content-Type': 'application/json', 'Wechatpay-Serial': publicKeyId }
    });
    const raw = Buffer.from(await response.arrayBuffer());
    // Stock release after a close request still requires a separate order lookup.
    if (method === 'POST' && path.endsWith('/close') && response.status === 204) return {};
    const data = raw.length ? JSON.parse(raw.toString('utf8')) : {};
    if (method === 'GET' && response.status === 404 && data.code === 'ORDER_NOT_EXIST') return data;
    if (!signatureValid((key) => response.headers.get(key), raw)) {
      throw new CommerceError(502, '微信支付应答验签失败');
    }
    if (!response.ok) {
      throw new CommerceError(502, '微信支付请求暂未完成');
    }
    return data;
  }

  function normalize(data) {
    if (data.mchid !== mchid || data.appid !== appid || !data.out_trade_no) {
      throw new CommerceError(400, '支付商户或订单不匹配');
    }
    return {
      orderNo: data.out_trade_no, state: data.trade_state, transactionId: data.transaction_id,
      amount: data.amount?.total, currency: data.amount?.currency ?? 'CNY'
    };
  }

  const orderPath = (orderNo) => '/v3/pay/transactions/out-trade-no/' + encodeURIComponent(orderNo);
  return {
    async create(order, title) {
      const data = await api('POST', '/v3/pay/transactions/native', {
        appid, mchid, out_trade_no: order.order_no, description: title,
        time_expire: new Date(Number(order.payment_due_at)).toISOString().replace(/\.\d{3}Z$/, '+00:00'),
        notify_url: notifyUrl, amount: { total: order.amount_minor, currency: 'CNY' }
      });
      if (typeof data.code_url !== 'string' || !data.code_url.startsWith('weixin://wxpay/')) {
        throw new CommerceError(502, '微信支付未返回有效的支付二维码');
      }
      return data.code_url;
    },
    async lookup(orderNo) {
      const data = await api('GET', orderPath(orderNo) + '?mchid=' + encodeURIComponent(mchid));
      if (data.code === 'ORDER_NOT_EXIST') return { orderNo, state: 'MISSING' };
      const result = normalize(data);
      if (result.orderNo !== orderNo) throw new CommerceError(502, '查单结果与订单不符');
      return result;
    },
    async close(orderNo) {
      await api('POST', orderPath(orderNo) + '/close', { mchid });
    },
    notification(headers, raw) {
      if (!Buffer.isBuffer(raw) || !signatureValid((key) => headers[key], raw)) {
        throw new CommerceError(400, '支付通知验签失败');
      }

      let data;
      try {
        const event = JSON.parse(raw.toString('utf8'));
        if (event.event_type !== 'TRANSACTION.SUCCESS') return null;
        const resource = event.resource;
        if (resource.algorithm !== 'AEAD_AES_256_GCM') throw new Error('Invalid algorithm');
        const cipher = Buffer.from(resource.ciphertext, 'base64');
        const decipher = crypto.createDecipheriv('aes-256-gcm', secret, resource.nonce);
        decipher.setAAD(Buffer.from(resource.associated_data || ''));
        decipher.setAuthTag(cipher.subarray(-16));
        data = JSON.parse(Buffer.concat([decipher.update(cipher.subarray(0, -16)), decipher.final()]).toString('utf8'));
      } catch {
        throw new CommerceError(400, '支付通知格式不正确');
      }
      const result = normalize(data);
      if (result.state !== 'SUCCESS') throw new CommerceError(400, '支付通知未确认成功');
      return result;
    }
  };
}

module.exports = { CommerceError, createVerification, createPayment };
