const { randomUUID } = require('node:crypto');
const { createClient } = require('redis');

// Start from the committed SQL row held FOR UPDATE by the caller. A previous
// Redis reservation whose SQL transaction did not commit is discarded here.
const RESERVE_STOCK = `
local stock = tonumber(ARGV[1])
local serial = tonumber(ARGV[2])
redis.call('HSET', KEYS[1], 'available', stock, 'serial', serial)
if stock <= 0 then return nil end
return {redis.call('HINCRBY', KEYS[1], 'available', -1),
        redis.call('HINCRBY', KEYS[1], 'serial', 1)}
`;

const PUBLISH_NOTIFICATION = `
if redis.call('EXISTS', KEYS[2]) == 1 then return end
redis.call('XADD', KEYS[1], 'MAXLEN', '~', 10000, '*', 'event', ARGV[1])
redis.call('SET', KEYS[2], '1', 'EX', 86400)
`;

const RATE_LIMIT_HIT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
return {count, ttl}
`;

const MINT_GROUP = 'mint-workers';
const CLOCK_MS = 'CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT)';

class RedisDeployment {
  constructor({ url, namespace, transaction, worker, notify, leaseMs = 30000 }) {
    this.transaction = transaction;
    this.worker = worker;
    this.notify = notify;
    this.consumer = randomUUID();
    this.leaseMs = leaseMs;
    this.namespace = namespace;
    this.jobs = this.key('mint');
    this.events = this.key('notifications');
    this.recoveryCursor = '0-0';
    this.loops = [];
    this.client = createClient({
      url, disableOfflineQueue: true,
      socket: { connectTimeout: 3000 }
    });
    this.client.on('error', (err) => console.error('[Redis]', err.message));
  }

  key(suffix) {
    return `{${this.namespace}}:${suffix}`;
  }

  withTimeout() {
    return this.client.withCommandOptions({ abortSignal: AbortSignal.timeout(3000) });
  }

  command(...args) {
    return this.withTimeout().sendCommand(args.map(String));
  }

  async ping() {
    return this.command('PING');
  }

  async consumeRateLimit(bucket, windowMs) {
    const res = await this.command('EVAL', RATE_LIMIT_HIT, 1, this.key(`rl:${bucket}`), windowMs);
    return { count: Number(res[0]), ttlMs: Number(res[1]) };
  }

  async ensureGroup() {
    try {
      await this.command('XGROUP', 'CREATE', this.jobs, MINT_GROUP, '0-0', 'MKSTREAM');
    } catch (err) {
      if (!err.message.startsWith('BUSYGROUP')) throw err;
    }
  }

  async start(startWorker) {
    const timeout = setTimeout(() => { if (this.client.isOpen) this.client.destroy(); }, 5000);
    try {
      await this.client.connect();
      await this.ensureGroup();
      const mostRecent = await this.command('XREVRANGE', this.events, '+', '-', 'COUNT', 1);
      this.eventCursor = mostRecent[0]?.[0] ?? '0-0';
    } finally {
      clearTimeout(timeout);
    }
    this.running = true;
    this.wakeDispatcher = this.startLoop('dispatch', () => this.publish());
    this.startLoop('notifications', () => this.receiveNotifications());
    if (startWorker) this.startLoop('worker', () => this.consume());
  }

  startLoop(name, work) {
    const loop = { active: null };
    loop.kick = () => {
      if (!this.running || loop.active) return;
      loop.active = work()
        .catch((err) => console.error(`[Redis ${name}]`, err.message))
        .finally(() => { loop.active = null; });
    };
    loop.timer = setInterval(loop.kick, 200);
    loop.timer.unref();
    this.loops.push(loop);
    loop.kick();
    return loop.kick;
  }

  kick() {
    this.wakeDispatcher?.();
  }

  async stop() {
    this.running = false;
    for (const loop of this.loops) clearInterval(loop.timer);
    await Promise.all(this.loops.map((loop) => loop.active));
    if (this.client.isOpen) this.client.destroy();
  }

  async reserveStock(db, spuId) {
    const row = await db.get('SELECT available_stock, last_serial FROM nft_spu WHERE id = ? FOR UPDATE', [spuId]);
    if (!row) return undefined;
    const reserved = await this.command('EVAL', RESERVE_STOCK, 1, this.key(`stock:${spuId}`), row.available_stock, row.last_serial);
    if (!reserved) return undefined;
    const [stock, serialNo] = reserved;
    await db.run('UPDATE nft_spu SET available_stock = ?, last_serial = ? WHERE id = ?', [stock, serialNo, spuId]);
    return { serialNo };
  }

  async publish() {
    await this.transaction(async (db) => {
      const orders = await db.all(`
        SELECT id FROM trade_order WHERE status = 'QUEUED_FOR_MINT' AND payment_tx_id IS NOT NULL
        AND mint_dispatch_at <= ${CLOCK_MS} AND mint_retry_at <= ${CLOCK_MS}
        ORDER BY mint_dispatch_at, id LIMIT 16 FOR UPDATE SKIP LOCKED
      `);
      for (const { id } of orders) {
        await this.command('XADD', this.jobs, '*', 'orderId', id);
        // Reconcile pending SQL orders even if the Redis stream is lost.
        await db.run(`UPDATE trade_order SET mint_dispatch_at = ${CLOCK_MS} + 60000 WHERE id = ?`, [id]);
      }
    });
    await this.transaction(async (db) => {
      const events = await db.all(`
        SELECT id, user_id, payload FROM mint_notification
        WHERE published = 0 ORDER BY id LIMIT 32 FOR UPDATE SKIP LOCKED
      `);
      for (const event of events) {
        const envelope = JSON.stringify({ userId: event.user_id, payload: JSON.parse(event.payload) });
        await this.command('EVAL', PUBLISH_NOTIFICATION, 2, this.events, this.key(`notification:${event.id}`), envelope);
        await db.run('UPDATE mint_notification SET published = 1 WHERE id = ?', [event.id]);
      }
    });
  }

  async receiveNotifications() {
    const streams = await this.withTimeout()
      .xRead({ key: this.events, id: this.eventCursor }, { COUNT: 128 });
    for (const { id, message } of streams?.[0]?.messages ?? []) {
      const { userId, payload } = JSON.parse(message.event);
      this.notify(userId, payload);
      this.eventCursor = id;
    }
  }

  async readJob() {
    try {
      const recovered = await this.withTimeout().xAutoClaim(
        this.jobs, MINT_GROUP, this.consumer, this.leaseMs, this.recoveryCursor, { COUNT: 1 }
      );
      this.recoveryCursor = recovered.nextId;
      if (recovered.messages[0]) return recovered.messages[0];

      const streams = await this.withTimeout().xReadGroup(
        MINT_GROUP, this.consumer, { key: this.jobs, id: '>' }, { COUNT: 1 }
      );
      return streams?.[0]?.messages[0];
    } catch (err) {
      if (!err.message.startsWith('NOGROUP')) throw err;
      await this.ensureGroup();
      return undefined;
    }
  }

  async consume() {
    const message = await this.readJob();
    if (!message || !this.running) return;
    const { id: messageId, message: { orderId } } = message;
    const claim = randomUUID();
    const order = await this.transaction((db) => db.get(`
      UPDATE trade_order SET mint_claim = ?, mint_retry_at = ${CLOCK_MS} + CAST(? AS BIGINT)
      WHERE id = ? AND status = 'QUEUED_FOR_MINT' AND payment_tx_id IS NOT NULL AND mint_retry_at <= ${CLOCK_MS}
      RETURNING *
    `, [claim, this.leaseMs, orderId]));

    if (order) {
      try {
        await this.worker(order);
      } catch (err) {
        console.error('[Redis worker]', order.order_no, err.message);
        // Leave the message in the group's pending list so another worker can reclaim it.
        return;
      }
    }
    const pending = await this.transaction((db) => db.get(
      "SELECT id FROM trade_order WHERE id = ? AND status = 'QUEUED_FOR_MINT' AND payment_tx_id IS NOT NULL", [orderId]
    ));
    if (pending) return;

    await this.command('EVAL', `
      redis.call('XACK', KEYS[1], ARGV[1], ARGV[2])
      redis.call('XDEL', KEYS[1], ARGV[2])
    `, 1, this.jobs, MINT_GROUP, messageId);
  }
}

module.exports = { RedisDeployment };
