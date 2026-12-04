const crypto = require('node:crypto');
const { CommerceError } = require('./commerce_providers');

const SENSITIVE_KEY_RE = /secret|password|token|authorization|admin[-_]?key|raw_tx|encrypted_key|private[-_]?key/i;
const LEVELS = { silent: 0, error: 1, warn: 2, info: 3 };

function sanitizeLogFields(value, depth = 0) {
  if (value === null || value === undefined || depth > 4) return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeLogFields(item, depth + 1));
  if (typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : sanitizeLogFields(v, depth + 1);
  }
  return out;
}

function createLogger({
  format = process.env.LOG_FORMAT || (process.env.NODE_ENV === 'production' ? 'json' : 'compact'),
  level = process.env.LOG_LEVEL || 'info',
} = {}) {
  const minLevel = LEVELS[level] ?? LEVELS.info;

  function emit(msgLevel, event, fields = {}) {
    if ((LEVELS[msgLevel] ?? LEVELS.info) > minLevel) return;
    const entry = {
      ts: new Date().toISOString(),
      level: msgLevel,
      event,
      ...sanitizeLogFields(fields),
    };
    const stream = msgLevel === 'error' ? process.stderr : process.stdout;
    if (format === 'json') {
      stream.write(JSON.stringify(entry) + '\n');
    } else {
      const rest = Object.entries(entry)
        .filter(([k]) => k !== 'ts' && k !== 'level' && k !== 'event')
        .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
        .join(' ');
      stream.write(`[${entry.ts}] ${msgLevel.toUpperCase()} ${event}${rest ? ' ' + rest : ''}\n`);
    }
  }

  return {
    info: (event, fields) => emit('info', event, fields),
    warn: (event, fields) => emit('warn', event, fields),
    error: (event, fields) => emit('error', event, fields),
  };
}

function requestContextMiddleware(logger) {
  return (req, res, next) => {
    const incoming = req.get('X-Request-Id');
    const requestId = incoming && /^[A-Za-z0-9._-]{1,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    const start = Date.now();
    res.on('finish', () => {
      if ((req.path === '/api/v1/health' || req.path === '/api/v1/ready') && res.statusCode < 400 && process.env.LOG_HEALTH !== '1') {
        return;
      }
      logger?.info('http_request', {
        requestId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs: Date.now() - start,
        ip: req.ip || req.socket?.remoteAddress || '',
      });
    });
    next();
  };
}

async function writeAuditLog(db, { userId = null, eventType, detail }) {
  if (!db) return;
  await db.run(
    'INSERT INTO security_audit_log (user_id, event_type, detail) VALUES (?, ?, ?)',
    [userId, String(eventType).slice(0, 64), String(detail || '').slice(0, 500)]
  );
}

async function listAuditLogs(db, timestampColumn, utcTimestamp, limit = 50) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const createdAt = timestampColumn(db.dialect, 'created_at');
  const rows = await db.all(
    `SELECT id, user_id, event_type, detail, ${createdAt} FROM security_audit_log ORDER BY id DESC LIMIT ?`,
    [safeLimit]
  );
  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id ?? null,
    eventType: row.event_type,
    detail: row.detail,
    createdAt: utcTimestamp(row.created_at),
  }));
}

async function getOpsSnapshot(db, { chainGateway, wss, redisDeployment, startedAt, timestampColumn, utcTimestamp }) {
  const countOrders = async (status) => {
    const row = await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS count FROM trade_order WHERE status = ?', [status]);
    return row?.count ?? 0;
  };
  const countOps = async (state) => {
    const row = await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS count FROM asset_operation WHERE state = ?', [state]);
    return row?.count ?? 0;
  };

  const [awaitingPayment, queuedForMint, paymentReview, pendingAssetOps, failedAssetOps] = await Promise.all([
    countOrders('AWAITING_PAYMENT'),
    countOrders('QUEUED_FOR_MINT'),
    countOrders('PAYMENT_REVIEW'),
    countOps('PENDING'),
    countOps('FAILED'),
  ]);

  const createdAtCol = timestampColumn(db.dialect, 'o.created_at');
  const reviewRows = await db.all(`
    SELECT o.order_no, o.user_id, o.spu_id, o.serial_no, o.amount, ${createdAtCol}, s.title AS spu_title
    FROM trade_order o
    LEFT JOIN nft_spu s ON o.spu_id = s.id
    WHERE o.status = 'PAYMENT_REVIEW'
    ORDER BY o.id DESC
    LIMIT 50
  `);

  const opRows = await db.all(`
    SELECT operation_id, kind, user_id, target_spu_id, state, tx_hash, retry_at
    FROM asset_operation
    WHERE state IN ('PENDING', 'FAILED')
    ORDER BY id DESC
    LIMIT 20
  `);

  return {
    summary: {
      awaitingPayment,
      queuedForMint,
      paymentReview,
      pendingAssetOps,
      failedAssetOps,
      uptimeSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
      memoryRssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
      wsOnline: wss.clients.size,
      storage: redisDeployment ? 'redis-postgres' : 'sqlite',
      chainLive: Boolean(chainGateway?.isLive),
    },
    reviewOrders: reviewRows.map((row) => ({
      orderNo: row.order_no,
      userId: row.user_id,
      spuId: row.spu_id,
      spuTitle: row.spu_title || `SPU #${row.spu_id}`,
      serialNo: row.serial_no ?? null,
      amount: Number(row.amount || 0),
      createdAt: utcTimestamp(row.created_at),
    })),
    assetOperations: opRows.map((row) => ({
      operationId: row.operation_id,
      kind: row.kind,
      userId: row.user_id,
      targetSpuId: row.target_spu_id,
      state: row.state,
      txHash: row.tx_hash || null,
      retryAt: Number(row.retry_at || 0),
    })),
  };
}

async function resolvePaymentReview(db, orderNo, { action, paymentTxId, note }, { lockOrder, notifyFollowers }) {
  if (!['RELEASE_STOCK', 'MARK_VERIFIED'].includes(action)) {
    throw new CommerceError(400, '对账处理动作无效');
  }
  const order = await lockOrder(db, orderNo);
  if (!order) throw new CommerceError(404, '订单不存在');
  if (order.status !== 'PAYMENT_REVIEW') {
    throw new CommerceError(409, '该订单不处于支付待核对状态');
  }
  const cleanNote = String(note || '').trim().slice(0, 120);

  if (action === 'RELEASE_STOCK') {
    const updated = await db.get(
      "UPDATE trade_order SET status = 'CANCELLED' WHERE id = ? AND status = 'PAYMENT_REVIEW' RETURNING *",
      [order.id]
    );
    if (!updated) throw new CommerceError(409, '该订单状态已变更');
    const stock = await db.get(
      'UPDATE nft_spu SET available_stock = available_stock + 1 WHERE id = ? RETURNING available_stock, release_state',
      [order.spu_id]
    );
    if (stock && stock.available_stock === 1 && stock.release_state === 'LIVE') {
      await notifyFollowers(db, order.spu_id, 'PRODUCT_RESTOCKED');
    }
    await writeAuditLog(db, {
      userId: order.user_id,
      eventType: 'PAYMENT_REVIEW_RELEASED',
      detail: `管理员释放支付待核对订单 ${order.order_no} (SPU #${order.spu_id})${cleanNote ? ' · ' + cleanNote : ''}`,
    });
    return updated;
  }

  const txId = String(paymentTxId || '').trim();
  if (!txId || txId.length > 128) {
    throw new CommerceError(400, '补录核对必须提供有效的第三方支付单号');
  }
  const dup = await db.get('SELECT id FROM trade_order WHERE payment_tx_id = ? AND id <> ?', [txId, order.id]);
  if (dup) throw new CommerceError(409, '该第三方支付单号已被其他订单使用');

  const updated = db.dialect === 'postgres'
    ? await db.get(
      `UPDATE trade_order
       SET payment_tx_id = ?, status = 'QUEUED_FOR_MINT', mint_claim = NULL, mint_retry_at = 0, mint_dispatch_at = 0
       WHERE id = ? AND status = 'PAYMENT_REVIEW' AND payment_tx_id IS NULL RETURNING *`,
      [txId, order.id]
    )
    : await db.get(
      `UPDATE trade_order
       SET payment_tx_id = ?, status = 'QUEUED_FOR_MINT', mint_claim = NULL, mint_retry_at = 0
       WHERE id = ? AND status = 'PAYMENT_REVIEW' AND payment_tx_id IS NULL RETURNING *`,
      [txId, order.id]
    );
  if (!updated) throw new CommerceError(409, '该订单状态已变更或已绑定支付单号');

  await writeAuditLog(db, {
    userId: order.user_id,
    eventType: 'PAYMENT_REVIEW_VERIFIED',
    detail: `管理员核对确认订单 ${order.order_no} (支付单号 ${txId})${cleanNote ? ' · ' + cleanNote : ''}`,
  });
  return updated;
}

module.exports = {
  sanitizeLogFields,
  createLogger,
  requestContextMiddleware,
  writeAuditLog,
  listAuditLogs,
  getOpsSnapshot,
  resolvePaymentReview,
};
