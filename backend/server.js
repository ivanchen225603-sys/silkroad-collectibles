const http = require('http');
const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const { ethers } = require('ethers');
const QRCode = require('qrcode');
const { CommerceError, createVerification, createPayment } = require('./infra/commerce_providers');
const { openSqlite } = require('./infra/sqlite');
const { WebSocketServer } = require('ws');
const { openPostgres } = require('./infra/postgres');
const { initializeInbox, writeMessage, notifyFollowers, inboxSummary, messageHistory, lockProduct, setFollow, changeRelease } = require('./infra/inbox');
const { RedisDeployment } = require('./infra/redis_deployment');
const { AssetOperations, initializeAssetOperations } = require('./infra/asset_operations');
const {
  initializeV45, transferBenefitHolder, listUserBenefits, claimAssetBenefit,
  redeemBenefitCode, lookupExplorer, listCampaigns, createCampaign, toggleCampaign
} = require('./infra/v45_features');
const {
  validateProductionConfig, parseTrustProxy, securityHeadersMiddleware,
  extractWsProtocolToken, createRateLimiter
} = require('./infra/security');
const {
  createLogger, requestContextMiddleware, writeAuditLog,
  listAuditLogs, getOpsSnapshot, resolvePaymentReview
} = require('./infra/observability');
const {
  initializeCatalogAdmin, loadRecipesMap, getActiveRecipe, createSpu, upsertRecipe
} = require('./infra/catalog_admin');
const {
  reserveStock: reserveLocalStock,
  AsyncMintQueue,
  HighAvailabilityChainGateway
} = require('./infra/distributed_engine');

const logger = createLogger();
const startedAt = Date.now();
let shuttingDown = false;

const app = express();
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
const corsOrigins = (process.env.CORS_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
app.use(cors(corsOrigins.length ? { origin: corsOrigins } : undefined));
app.use(requestContextMiddleware(logger));
app.use(express.json({
  limit: '256kb',
  verify(req, res, buffer) {
    if (req.path === '/api/v1/payments/wechat/notify') req.rawBody = buffer;
  }
}));
app.use(express.static(path.join(__dirname, 'public')));
app.use(securityHeadersMiddleware);

const MASTER_SECRET = process.env.MASTER_SECRET || 'SilkRoad_V42_Master_Secret_2026_!@#';
const SESSION_SECRET = process.env.SESSION_SECRET || process.env.MASTER_SECRET;
const AES_KEY = crypto.scryptSync(MASTER_SECRET, 'silkroad_salt_v42', 32);
const ADMIN_API_KEY = process.env.ADMIN_API_KEY;

function encryptPrivateKey(plainKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', AES_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plainKey, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptPrivateKey(cipherPayload) {
  const [ivHex, tagHex, encHex] = cipherPayload.split(':');
  const decipher = crypto.createDecipheriv('aes-256-gcm', AES_KEY, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return decipher.update(Buffer.from(encHex, 'hex'), undefined, 'utf8') + decipher.final('utf8');
}

function signJwt(payload, expiresInSec = 86400 * 7) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({
    ...payload,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + expiresInSec
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function verifyJwt(token) {
  if (!token || !SESSION_SECRET) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(`${header}.${body}`).digest('base64url');
  const signature = Buffer.from(sig);
  const validSignature = Buffer.from(expected);
  if (signature.length !== validSignature.length || !crypto.timingSafeEqual(signature, validSignature)) return null;
  let decoded;
  try {
    decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (decoded.phoneVerified !== true || !Number.isInteger(decoded.id) ||
      !Number.isInteger(decoded.exp) || decoded.exp <= Math.floor(Date.now() / 1000)) return null;
  return decoded;
}

function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  const user = verifyJwt(token);
  if (!user) return res.status(401).json({ code: 401, msg: '登录凭证无效或已过期' });
  req.authUser = user;
  next();
}

function adminMiddleware(req, res, next) {
  if (!ADMIN_API_KEY || !timingSafeEqualString(req.get('X-Admin-Key'), ADMIN_API_KEY)) {
    writeAuditLog(db, {
      eventType: 'ADMIN_AUTH_FAILED',
      detail: `${req.method} ${req.path} (${req.ip || req.socket?.remoteAddress || 'unknown'})`
    }).catch(() => {});
    return res.status(403).json({ code: 403, msg: 'Admin 密钥校验失败' });
  }
  next();
}

const rateLimitWindowMs = Number(process.env.RATE_LIMIT_WINDOW_MS) || 60_000;
const makeLimiter = (name, envName, fallbackMax, keyGenerator) => createRateLimiter({
  name,
  windowMs: rateLimitWindowMs,
  max: Number(process.env[envName]) || fallbackMax,
  keyGenerator,
  getRedis: () => redisDeployment,
  onLimit: (req, key) => writeAuditLog(db, {
    userId: req.authUser?.id ?? null,
    eventType: 'RATE_LIMIT_EXCEEDED',
    detail: `[${name}] ${req.method} ${req.path} key=${key}`
  })
});

const authCodeLimiter = makeLimiter('auth_code', 'RATE_LIMIT_AUTH_CODE_MAX', 10);
const authLoginLimiter = makeLimiter('auth_login', 'RATE_LIMIT_AUTH_LOGIN_MAX', 20);
const redeemLimiter = makeLimiter('redeem', 'RATE_LIMIT_REDEEM_MAX', 20, (req) => req.authUser?.id ? `u:${req.authUser.id}` : req.ip);
const explorerLimiter = makeLimiter('explorer', 'RATE_LIMIT_EXPLORER_MAX', 60);
const adminLimiter = makeLimiter('admin', 'RATE_LIMIT_ADMIN_MAX', 120);
const rateLimiters = [authCodeLimiter, authLoginLimiter, redeemLimiter, explorerLimiter, adminLimiter];

const CONTRACT_ADDRESS = process.env.CONTRACT_ADDRESS || '0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0';
const CONTRACT_ABI = [
  "event OrderProcessed(bytes32 indexed orderHash)",
  "event AssetOperationProcessed(bytes32 indexed operationId)",
  "event SoulboundBadgeAwarded(address indexed to, uint256 indexed badgeTokenId, uint256 albumMask)",
  "function balanceOf(address account, uint256 id) view returns (uint256)",
  "function processedOrders(bytes32 orderHash) view returns (bool)",
  "function openBlindBox(address user, uint256 boxTokenId, uint256 rewardTokenId, uint256 serialNo, string orderNo) external",
  "function mintCollectible(address to, uint256 tokenId, uint256 serialNo, string orderNo) external",
  "function mintSoulboundBadge(address to, uint256 badgeTokenId, uint256 albumMask) external",
  "function ASSET_OPERATION_VERSION() view returns (uint256)",
  "function synthesizeOnce(bytes32 operationId, address user, uint256[] burnTokenIds, uint256[] burnAmounts, uint256 targetTokenId) external",
  "function platformTransferOnce(bytes32 operationId, address from, address to, uint256 tokenId) external"
];

const mintQueue = new AsyncMintQueue(transaction, completeMint);
const chainGateway = new HighAvailabilityChainGateway({
  contractAddress: CONTRACT_ADDRESS,
  rpcUrls: process.env.RPC_URLS || '',
  privateKey: process.env.PLATFORM_PRIVATE_KEY || '',
  abi: CONTRACT_ABI,
  submit: submitChainTransaction
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
const userSockets = new Map();

function bindWsUser(ws, user) {
  if (ws.userId === user.id) return;
  if (ws.userId !== undefined) {
    const prev = userSockets.get(ws.userId);
    if (prev?.delete(ws) && prev.size === 0) userSockets.delete(ws.userId);
  }
  ws.userId = user.id;
  if (!userSockets.has(user.id)) userSockets.set(user.id, new Set());
  userSockets.get(user.id).add(ws);
}

const wsHeartbeatTimer = setInterval(() => {
  for (const client of wss.clients) {
    if (client.isAlive === false) {
      client.terminate();
      continue;
    }
    client.isAlive = false;
    client.ping();
  }
}, 30_000);
wsHeartbeatTimer.unref();

wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  const url = new URL(req.url, 'http://localhost');
  const queryAllowed = process.env.WS_DISABLE_QUERY_TOKEN !== '1';
  const token = extractWsProtocolToken(req) || (queryAllowed ? url.searchParams.get('token') : '');
  const user = verifyJwt(token);
  if (user) bindWsUser(ws, user);

  ws.send(JSON.stringify({ type: 'CONNECTED', authenticated: Boolean(ws.userId), ts: Date.now() }));

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg?.type === 'PING') {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'PONG', ts: Date.now() }));
      return;
    }
    if (msg?.type === 'AUTH' && typeof msg.token === 'string') {
      const authed = verifyJwt(msg.token);
      if (authed) {
        bindWsUser(ws, authed);
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'AUTH_OK', userId: authed.id, ts: Date.now() }));
      } else if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'AUTH_ERROR', msg: '登录凭证无效或已过期', ts: Date.now() }));
      }
    }
  });

  ws.on('close', () => {
    const sockets = userSockets.get(ws.userId);
    if (sockets?.delete(ws) && sockets.size === 0) userSockets.delete(ws.userId);
  });
});

function pushToUser(userId, eventPayload) {
  const clients = userSockets.get(Number(userId));
  if (!clients) return;
  const msg = JSON.stringify({ ...eventPayload, ts: Date.now() });
  for (const client of clients) {
    if (client.readyState === 1) client.send(msg);
  }
}

function broadcastAll(eventPayload) {
  const msg = JSON.stringify({ ...eventPayload, ts: Date.now() });
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(msg);
  }
}

function emitNotification(userId, payload) {
  if (userId === null) broadcastAll(payload);
  else pushToUser(userId, payload);
}

async function saveNotification(connection, userId, payload) {
  await connection.run('INSERT INTO mint_notification (user_id, payload) VALUES (?, ?)', [userId, JSON.stringify(payload)]);
}

async function notifyClients(userId, payload) {
  if (redisDeployment) await saveNotification(db, userId, payload);
  else emitNotification(userId, payload);
}

const ALBUM_BIT_MAP = { 2: 1, 3: 2, 4: 4, 5: 8 };
const FULL_ALBUM_MASK = 0b1111;

async function readAlbumMask(db, userId) {
  const assets = await db.all("SELECT DISTINCT spu_id FROM user_asset WHERE user_id = ? AND status = 'NORMAL'", [userId]);
  return assets.reduce((mask, { spu_id }) => mask | (ALBUM_BIT_MAP[spu_id] || 0), 0);
}

async function evaluateAlbumAndBadge(userId) {
  const mask = await readAlbumMask(db, userId);
  const user = await db.get('SELECT * FROM sys_user WHERE id = ?', [userId]);
  let badgeAwarded = false;
  if (mask !== user.album_mask) await db.run('UPDATE sys_user SET album_mask = ? WHERE id = ?', [mask, userId]);

  if ((mask & FULL_ALBUM_MASK) === FULL_ALBUM_MASK && user.sbt_badge_unlocked === 0) {
    const receipt = await chainGateway.executeTx('SBT_BADGE', { to: user.wallet_address, badgeTokenId: 101, albumMask: mask });
    badgeAwarded = await transaction(async (db) => {
      const updated = await db.run(
        'UPDATE sys_user SET sbt_badge_unlocked = 1, sbt_tx_hash = ? WHERE id = ? AND sbt_badge_unlocked = 0',
        [receipt.txHash, userId]
      );
      if (!updated.changes) return false;
      await db.run(
        'INSERT INTO chain_ledger (tx_hash, action, from_addr, to_addr, detail, block_height) VALUES (?, ?, ?, ?, ?, ?)',
        [receipt.txHash, 'SBT_BADGE', ethers.ZeroAddress, user.wallet_address, '解锁灵魂绑定勋章【丝路创世大藏家】(不可转赠)', receipt.blockHeight]
      );
      await writeMessage(db, { userId, kind: 'BADGE_UNLOCKED', key: 'badge:101', target: 101, proofHash: receipt.txHash });
      return true;
    });
    if (badgeAwarded) {
      await notifyClients(userId, { type: 'SBT_BADGE_UNLOCKED', title: '🏅 恭喜解锁灵魂绑定勋章【丝路创世大藏家】！', txHash: receipt.txHash });
      await notifyClients(null, { type: 'RARE_DROP_BROADCAST', text: `🏅 藏家 ${user.real_name} 集齐第一季全图鉴，铸造灵魂绑定勋章【丝路创世大藏家】！` });
    }
  }
  return { albumMask: mask, badgeAwarded };
}

function makeSvgArt(primary, secondary, accent, symbolType) {
  const symbols = {
    BOX: `<polygon points="100,35 160,68 160,132 100,165 40,132 40,68" fill="none" stroke="${accent}" stroke-width="4"/><polygon points="100,52 145,76 145,124 100,148 55,124 55,76" fill="${accent}" fill-opacity="0.22"/><circle cx="100" cy="100" r="18" fill="${accent}"/>`,
    SSR: `<circle cx="100" cy="100" r="62" fill="none" stroke="${accent}" stroke-width="3" stroke-dasharray="8 6"/><polygon points="100,28 122,78 176,84 135,120 147,172 100,144 53,172 65,120 24,84 78,78" fill="${accent}" fill-opacity="0.88"/>`,
    SR: `<circle cx="100" cy="100" r="58" fill="none" stroke="${accent}" stroke-width="3"/><polygon points="100,34 156,100 100,166 44,100" fill="${accent}" fill-opacity="0.78"/><circle cx="100" cy="100" r="22" fill="#090d16" stroke="${accent}" stroke-width="3"/>`,
    N: `<rect x="52" y="52" width="96" height="96" rx="18" transform="rotate(45 100 100)" fill="none" stroke="${accent}" stroke-width="4"/><circle cx="100" cy="100" r="26" fill="${accent}" fill-opacity="0.65"/>`,
    UR: `<circle cx="100" cy="100" r="68" fill="none" stroke="${accent}" stroke-width="4"/><circle cx="100" cy="100" r="52" fill="none" stroke="#ffffff" stroke-width="1.5" stroke-dasharray="4 4"/><polygon points="100,24 126,74 176,100 126,126 100,176 74,126 24,100 74,74" fill="${accent}"/>`
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><defs><linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${primary}"/><stop offset="100%" stop-color="${secondary}"/></linearGradient></defs><rect width="200" height="200" rx="24" fill="url(#g)"/>${symbols[symbolType] || symbols.N}</svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

let db;
let writer;
let postgres;
let redisDeployment;
let verification;
let payment;
let paymentTimer;
let paymentReconciliation;
let assetOperations;
let lastWrite = Promise.resolve();
let mintNotificationTimer;
let mintNotificationPoll;

function transaction(work) {
  if (postgres) return postgres.transaction(work);
  const result = lastWrite.then(async () => {
    await writer.exec('BEGIN IMMEDIATE');
    try {
      const value = await work(writer);
      await writer.exec('COMMIT');
      return value;
    } catch (err) {
      await writer.exec('ROLLBACK');
      throw err;
    }
  });
  lastWrite = result.catch(() => {});
  return result;
}

function submitChainTransaction(work) {
  // Use the same cross-node wallet lock for new submissions and persisted broadcasts.
  return transaction(async (db) => {
    if (db.dialect === 'postgres') await db.exec('SELECT pg_advisory_xact_lock(42002)');
    const signed = await db.all(`SELECT raw_tx, tx_hash FROM asset_operation
      WHERE state = 'PENDING' AND chain_ref = ? AND raw_tx IS NOT NULL ORDER BY tx_nonce`, [assetOperations.chainRef]);
    for (const row of signed) await chainGateway.ensureAssetBroadcast(row.raw_tx, row.tx_hash);
    return work(db);
  });
}

async function reserveStock(db, spuId) {
  if (redisDeployment) return redisDeployment.reserveStock(db, spuId);
  return reserveLocalStock(db, spuId);
}

function lockUser(db, userId) {
  if (db.dialect === 'postgres') return db.get('SELECT id FROM sys_user WHERE id = ? FOR UPDATE', [userId]);
}

async function initDB({
  filename = process.env.DB_PATH || path.join(__dirname, 'collectible_v42.db'),
  databaseUrl = process.env.DATABASE_URL, redisUrl = process.env.REDIS_URL,
  namespace = process.env.REDIS_NAMESPACE || 'silkroad-v42',
  startWorker = process.env.MINT_WORKER_ENABLED !== 'false', leaseMs, assetLeaseMs,
  verificationProvider = createVerification(), paymentProvider = createPayment()
} = {}) {
  validateProductionConfig({
    env: process.env,
    masterSecret: MASTER_SECRET,
    sessionSecret: SESSION_SECRET,
    adminApiKey: ADMIN_API_KEY,
    corsOrigins,
    logger
  });
  if (verificationProvider && (!SESSION_SECRET || SESSION_SECRET.length < 32 || SESSION_SECRET === 'SilkRoad_V42_Master_Secret_2026_!@#')) {
    throw new Error('短信登录需要至少 32 位的独立 SESSION_SECRET 或已配置的 MASTER_SECRET');
  }
  verification = verificationProvider;
  payment = paymentProvider;
  if (Boolean(databaseUrl) !== Boolean(redisUrl)) throw new Error('DATABASE_URL 和 REDIS_URL 必须一同配置');
  if (Boolean(process.env.RPC_URLS) !== Boolean(process.env.PLATFORM_PRIVATE_KEY) ||
      (chainGateway.isLive && !process.env.CONTRACT_ADDRESS)) {
    throw new Error('真实链模式需要同时设置 RPC_URLS、PLATFORM_PRIVATE_KEY 和 CONTRACT_ADDRESS');
  }
  const chainRef = await chainGateway.assetChainRef();
  async function startAssetOperations() {
    const mismatched = await db.get("SELECT operation_id FROM asset_operation WHERE state = 'PENDING' AND chain_ref <> ? LIMIT 1", [chainRef]);
    if (mismatched) throw new Error('存在其他链环境的待对账资产操作，请使用原链或隔离数据库');
    assetOperations = new AssetOperations({ db, transaction, submit: submitChainTransaction, gateway: chainGateway,
      chainRef, apply: applyAssetOperation, afterApplied: refreshOperationAlbums, leaseMs: assetLeaseMs });
    if (startWorker) assetOperations.start();
  }
  if (databaseUrl) {
    if (!process.env.MASTER_SECRET || !process.env.ADMIN_API_KEY) {
      throw new Error('多节点模式需要设置 MASTER_SECRET 和 ADMIN_API_KEY');
    }
    postgres = openPostgres(databaseUrl);
    db = postgres.db;
    redisDeployment = new RedisDeployment({
      url: redisUrl, namespace, leaseMs, transaction, worker: completeMint, notify: emitNotification
    });
    try {
      await transaction(async (db) => {
        await db.exec('SELECT pg_advisory_xact_lock(42001)');
        await initializeSchema(db);
      });
      await redisDeployment.start(startWorker);
      await startAssetOperations();
      startPaymentReconciliation();
    } catch (err) {
      await closeDB();
      throw err;
    }
    return;
  }
  db = await openSqlite(filename);
  writer = await openSqlite(filename);
  await transaction(initializeSchema);
  try { await startAssetOperations(); }
  catch (err) { await closeDB(); throw err; }
  startMintNotifications((await db.get('SELECT COALESCE(MAX(id), 0) AS cursor FROM mint_notification')).cursor);
  if (startWorker) mintQueue.start();
  startPaymentReconciliation();
}

function startMintNotifications(cursor) {
  mintNotificationTimer = setInterval(() => {
    if (mintNotificationPoll) return;
    mintNotificationPoll = db.all('SELECT * FROM mint_notification WHERE id > ? ORDER BY id LIMIT 100', [cursor])
      .then((events) => {
        for (const event of events) {
          emitNotification(event.user_id, JSON.parse(event.payload));
          cursor = event.id;
        }
      })
      .catch((err) => console.error('[MintNotifications]', err.message))
      .finally(() => { mintNotificationPoll = null; });
  }, 200);
  mintNotificationTimer.unref();
}

async function initializeSchema(db) {
  const shared = db.dialect === 'postgres';
  const identity = shared ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
  await db.exec(`
    CREATE TABLE IF NOT EXISTS sys_user (
      id ${identity}, phone TEXT UNIQUE, real_name TEXT, wallet_address TEXT,
      encrypted_key TEXT, pity_counter INTEGER DEFAULT 0, album_mask INTEGER DEFAULT 0,
      sbt_badge_unlocked INTEGER DEFAULT 0, sbt_tx_hash TEXT DEFAULT '', subscribed_drop INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS phone_challenge (
      phone TEXT PRIMARY KEY, challenge_id TEXT NOT NULL, provider_sid TEXT,
      resend_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      consumed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS nft_spu (
      id ${identity}, title TEXT, series TEXT, issuer TEXT, type INTEGER, rarity TEXT,
      total_supply INTEGER, available_stock INTEGER, price DOUBLE PRECISION, bg_color TEXT, art_url TEXT,
      model_3d_config TEXT, description TEXT, empowerment TEXT
    );
    CREATE TABLE IF NOT EXISTS blind_box_pool (
      id ${identity}, box_spu_id INTEGER, reward_spu_id INTEGER, probability_bp INTEGER
    );
    CREATE TABLE IF NOT EXISTS trade_order (
      id ${identity}, order_no TEXT UNIQUE, user_id INTEGER, spu_id INTEGER,
      amount DOUBLE PRECISION, status TEXT, tx_hash TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS user_asset (
      id ${identity}, user_id INTEGER, spu_id INTEGER, serial_no INTEGER,
      status TEXT, tx_hash TEXT, block_height INTEGER, acquired_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS box_opening (
      asset_id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, box_spu_id INTEGER NOT NULL,
      reward_spu_id INTEGER NOT NULL, serial_no INTEGER NOT NULL, pity_after INTEGER NOT NULL,
      pity_triggered INTEGER NOT NULL, tx_hash TEXT, block_height INTEGER
    );
    CREATE INDEX IF NOT EXISTS box_opening_pending ON box_opening (user_id) WHERE tx_hash IS NULL;
    CREATE INDEX IF NOT EXISTS box_opening_history ON box_opening (user_id);
    CREATE TABLE IF NOT EXISTS chain_ledger (
      id ${identity}, tx_hash TEXT, action TEXT, from_addr TEXT, to_addr TEXT,
      detail TEXT, block_height INTEGER, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS security_audit_log (
      id ${identity}, user_id INTEGER, event_type TEXT, detail TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS mint_notification (
      id ${identity}, user_id INTEGER, payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS order_request (
      user_id INTEGER NOT NULL, request_key TEXT NOT NULL, order_id INTEGER NOT NULL,
      PRIMARY KEY (user_id, request_key)
    );
    CREATE TABLE IF NOT EXISTS synthesis_request (
      user_id INTEGER NOT NULL, request_key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY (user_id, request_key)
    );
  `);
  await addColumns(db, 'box_opening', { open_number: 'INTEGER' });
  await addColumns(db, 'chain_ledger', {
    record_user_id: 'INTEGER', record_recipient_id: 'INTEGER', spu_id: 'INTEGER',
    asset_id: 'INTEGER', recipient_masked: 'TEXT'
  });
  await addColumns(db, 'nft_spu', {
    release_state: "TEXT NOT NULL DEFAULT 'LIVE'", held_stock: 'INTEGER NOT NULL DEFAULT 0',
  });
  await initializeInbox(db, identity);
  await initializeAssetOperations(db, identity);
  await initializeV45(db, identity);
  await initializeCatalogAdmin(db);
  await db.exec(`
    CREATE INDEX IF NOT EXISTS chain_ledger_record_owner ON chain_ledger (record_user_id, id);
    CREATE INDEX IF NOT EXISTS chain_ledger_record_recipient ON chain_ledger (record_recipient_id, id);
  `);

  const existing = await db.get('SELECT CAST(COUNT(*) AS INTEGER) as count FROM nft_spu');
  if (existing.count === 0) {
    const items = [
      [1, '赛博敦煌·创世盲盒', '丝路幻境第一季', '敦煌数字文创实验室', 2, 'BOX', 500, 500, 29.9, 'linear-gradient(135deg, #311042, #1e1b4b)', makeSvgArt('#4c1d95', '#1e1b4b', '#f59e0b', 'BOX'), '{"geometry":"dodecahedron","color":"#a855f7","wireframe":"#fbbf24","metalness":0.85}', '内含赛博敦煌系列3D数字藏品，10%概率开出SSR九色神鹿，满5抽必出SR及以上！', '开启必得3D链上确权藏品 + 图鉴点亮进度'],
      [2, '九色神鹿·流光典藏', '丝路幻境第一季', '敦煌数字文创实验室', 1, 'SSR', 50, 50, 99.0, 'linear-gradient(135deg, #78350f, #451a03)', makeSvgArt('#92400e', '#451a03', '#fbbf24', 'SSR'), '{"geometry":"torusKnot","color":"#fbbf24","wireframe":"#ffffff","metalness":0.95}', '敦煌壁画九色鹿3D数字重塑，配备物理级金属光影反射，享线下艺术馆终身免票。', '线下艺术展VIP通行证 + 图鉴核心拼图'],
      [3, '飞天乐伎·霓裳羽衣', '丝路幻境第一季', '敦煌数字文创实验室', 1, 'SR', 150, 150, 49.0, 'linear-gradient(135deg, #581c87, #3b0764)', makeSvgArt('#6b21a8', '#3b0764', '#e879f9', 'SR'), '{"geometry":"icosahedron","color":"#e879f9","wireframe":"#38bdf8","metalness":0.8}', '反弹琵琶赛博3D光影版，可作为终极UR典藏卡的核心合成材料。', '合成工坊核心材料 + 图鉴SR拼图'],
      [4, '大漠驼铃·星辰行者', '丝路幻境第一季', '敦煌数字文创实验室', 1, 'N', 300, 300, 19.9, 'linear-gradient(135deg, #164e63, #0f172a)', makeSvgArt('#155e75', '#0f172a', '#38bdf8', 'N'), '{"geometry":"octahedron","color":"#38bdf8","wireframe":"#94a3b8","metalness":0.7}', '基础款3D丝路晶石徽章，集齐3枚可在合成工坊熔铸为SR级飞天乐伎。', '合成工坊基础通缩材料 + 图鉴N拼图'],
      [5, '乾坤金龙·至尊图腾', '创世合成限定', '丝路幻境元宇宙联盟', 1, 'UR', 20, 20, 0.0, 'linear-gradient(135deg, #7f1d1d, #450a0a)', makeSvgArt('#991b1b', '#450a0a', '#facc15', 'UR'), '{"geometry":"torusKnotDragon","color":"#ef4444","wireframe":"#facc15","metalness":1.0}', '【非卖品】全网限量20枚！消耗 2枚N卡 + 1枚SR卡 链上熔铸诞生，点亮图鉴终极格！', '全平台最高荣誉图腾 + 创世SBT勋章前置']
    ];
    for (const it of items) {
      await db.run(`INSERT INTO nft_spu (id, title, series, issuer, type, rarity, total_supply, available_stock, price, bg_color, art_url, model_3d_config, description, empowerment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, it);
    }
    await db.run(`INSERT INTO blind_box_pool (box_spu_id, reward_spu_id, probability_bp) VALUES (1, 2, 1000), (1, 3, 3000), (1, 4, 6000)`);
  }
  if (shared) {
    await db.exec(`
      SELECT setval(pg_get_serial_sequence('nft_spu', 'id'), (SELECT COALESCE(MAX(id), 1) FROM nft_spu));
      SELECT setval(pg_get_serial_sequence('blind_box_pool', 'id'), (SELECT COALESCE(MAX(id), 1) FROM blind_box_pool));
    `);
  }

  if (shared) {
    await db.exec(`
      ALTER TABLE nft_spu ADD COLUMN IF NOT EXISTS last_serial INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE trade_order ADD COLUMN IF NOT EXISTS serial_no INTEGER;
      ALTER TABLE trade_order ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
      ALTER TABLE trade_order ADD COLUMN IF NOT EXISTS mint_claim TEXT;
      ALTER TABLE trade_order ADD COLUMN IF NOT EXISTS mint_retry_at BIGINT NOT NULL DEFAULT 0;
      ALTER TABLE trade_order ADD COLUMN IF NOT EXISTS mint_dispatch_at BIGINT NOT NULL DEFAULT 0;
      ALTER TABLE mint_notification ADD COLUMN IF NOT EXISTS published INTEGER NOT NULL DEFAULT 0;
      CREATE UNIQUE INDEX IF NOT EXISTS trade_order_idempotency ON trade_order (user_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS trade_order_dispatch ON trade_order (mint_dispatch_at, id)
        WHERE status = 'QUEUED_FOR_MINT';
      CREATE INDEX IF NOT EXISTS trade_order_purchase_limit ON trade_order (user_id, spu_id)
        WHERE status IN ('QUEUED_FOR_MINT', 'COMPLETED');
      CREATE INDEX IF NOT EXISTS mint_notification_unpublished ON mint_notification (id) WHERE published = 0;
    `);
    await initializePaymentSchema(db);
    return;
  }

  const spuColumns = await db.all('PRAGMA table_info(nft_spu)');
  if (!spuColumns.some(({ name }) => name === 'last_serial')) {
    await db.exec(`
      ALTER TABLE nft_spu ADD COLUMN last_serial INTEGER NOT NULL DEFAULT 0;
      UPDATE nft_spu SET last_serial = MAX(total_supply - available_stock, COALESCE(
        (SELECT MAX(serial_no) FROM user_asset WHERE spu_id = nft_spu.id), 0
      ));
      UPDATE nft_spu SET available_stock = MAX(0, MIN(available_stock, total_supply -
        (SELECT COUNT(*) FROM user_asset WHERE spu_id = nft_spu.id) -
        (SELECT COUNT(*) FROM trade_order WHERE spu_id = nft_spu.id AND status = 'QUEUED_FOR_MINT')
      ));
    `);
  }

  const orderColumns = await db.all('PRAGMA table_info(trade_order)');
  if (!orderColumns.some(({ name }) => name === 'serial_no')) {
    await db.exec(`
      ALTER TABLE trade_order ADD COLUMN serial_no INTEGER;
      ALTER TABLE trade_order ADD COLUMN idempotency_key TEXT;
      ALTER TABLE trade_order ADD COLUMN mint_claim TEXT;
      ALTER TABLE trade_order ADD COLUMN mint_retry_at INTEGER NOT NULL DEFAULT 0;
      CREATE UNIQUE INDEX trade_order_idempotency ON trade_order (user_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;
      CREATE INDEX trade_order_pending ON trade_order (mint_retry_at, id)
        WHERE status = 'QUEUED_FOR_MINT';
    `);
    const pending = await db.all("SELECT id, spu_id FROM trade_order WHERE status = 'QUEUED_FOR_MINT' ORDER BY id");
    for (const order of pending) {
      const spu = await db.get('UPDATE nft_spu SET last_serial = last_serial + 1 WHERE id = ? RETURNING last_serial', [order.spu_id]);
      await db.run('UPDATE trade_order SET serial_no = ? WHERE id = ?', [spu.last_serial, order.id]);
    }
  }
  await initializePaymentSchema(db);
}

async function addColumns(db, table, fields) {
  const columns = db.dialect === 'postgres'
    ? await db.all('SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?', [table])
    : await db.all(`PRAGMA table_info(${table})`);
  for (const [name, type] of Object.entries(fields)) {
    if (!columns.some((column) => column.name === name)) await db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

async function initializePaymentSchema(db) {
  await addColumns(db, 'trade_order', {
    amount_minor: 'INTEGER', payment_due_at: 'BIGINT', payment_tx_id: 'TEXT',
    payment_code_url: 'TEXT', payment_retry_at: 'BIGINT NOT NULL DEFAULT 0'
  });

  // An old queued order might already have reached the chain. Leave the stock
  // reserved until its actual status can be reconciled by an operator.
  await db.exec(`
    UPDATE trade_order SET status = 'PAYMENT_REVIEW', mint_claim = NULL
    WHERE status = 'QUEUED_FOR_MINT' AND payment_tx_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS trade_order_payment_tx ON trade_order (payment_tx_id)
      WHERE payment_tx_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS trade_order_payment_due ON trade_order (payment_retry_at, payment_due_at)
      WHERE status = 'AWAITING_PAYMENT';
  `);
}

async function closeDB() {
  clearInterval(paymentTimer);
  clearInterval(wsHeartbeatTimer);
  for (const limiter of rateLimiters) limiter.stop();
  await paymentReconciliation;
  await assetOperations?.stop();
  assetOperations = null;
  if (postgres) {
    await redisDeployment?.stop();
    await postgres.close();
    redisDeployment = null;
    postgres = null;
    db = null;
    return;
  }
  await mintQueue.stop();
  clearInterval(mintNotificationTimer);
  await mintNotificationPoll;
  if (writer) {
    await writer.close();
    writer = null;
  }
  if (db) {
    await db.close();
    db = null;
  }
}

async function refreshAlbum(userId) {
  try {
    return await evaluateAlbumAndBadge(userId);
  } catch (err) {
    console.error('[Album]', userId, err.message);
    const user = await db.get('SELECT album_mask FROM sys_user WHERE id = ?', [userId]);
    return { albumMask: user.album_mask, badgeAwarded: false };
  }
}

function writeRecord(db, { receipt, action, from, to, detail, userId, spuId, assetId, recipient }) {
  return db.run(`
    INSERT INTO chain_ledger (tx_hash, action, from_addr, to_addr, detail, block_height,
      record_user_id, record_recipient_id, spu_id, asset_id, recipient_masked)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [receipt.txHash, action, from, to, detail, receipt.blockHeight, userId, recipient?.id ?? null, spuId, assetId,
    recipient ? `${recipient.phone.slice(0, 3)} **** ${recipient.phone.slice(-4)}` : null]);
}

async function completeMint(order) {
  const spu = await db.get('SELECT * FROM nft_spu WHERE id = ?', [order.spu_id]);
  const user = await db.get('SELECT wallet_address FROM sys_user WHERE id = ?', [order.user_id]);
  const receipt = await chainGateway.executeTx('MINT', {
    to: user.wallet_address, tokenId: spu.id, serialNo: order.serial_no, orderNo: order.order_no
  });

  const asset = await transaction(async (db) => {
    const updated = await db.run(`
      UPDATE trade_order SET status = 'COMPLETED', tx_hash = ?, mint_claim = NULL
      WHERE id = ? AND status = 'QUEUED_FOR_MINT' AND payment_tx_id IS NOT NULL AND mint_claim = ?
    `, [receipt.txHash, order.id, order.mint_claim]);
    if (!updated.changes) return null;
    const status = spu.type === 2 ? 'UNOPENED' : 'NORMAL';
    const asset = await db.get(
      'INSERT INTO user_asset (user_id, spu_id, serial_no, status, tx_hash, block_height) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
      [order.user_id, spu.id, order.serial_no, status, receipt.txHash, receipt.blockHeight]
    );
    await writeRecord(db, {
      receipt, action: 'MINT', from: ethers.ZeroAddress, to: user.wallet_address,
      detail: `异步队列铸造《${spu.title}》#${order.serial_no}`, userId: order.user_id, spuId: spu.id, assetId: asset.id
    });
    const mask = await readAlbumMask(db, order.user_id);
    const notification = {
      type: 'TX_CONFIRMED', orderNo: order.order_no, assetId: asset.id, serialNo: order.serial_no,
      txHash: receipt.txHash, blockHeight: receipt.blockHeight, albumMask: mask
    };
    await saveNotification(db, order.user_id, notification);
    await writeMessage(db, { userId: order.user_id, kind: 'ORDER_RECEIVED', key: 'order:' + order.order_no,
      target: order.order_no, spuId: spu.id, proofHash: receipt.txHash });
    return asset;
  });
  if (asset) await refreshAlbum(order.user_id);
}

function handleAsync(handler) {
  return (req, res, next) => handler(req, res, next).catch(next);
}

app.get('/api/v1/health', (req, res) => res.json({
  code: 200, version: '4.6.0', wsClients: wss.clients.size, haNodeLive: chainGateway.isLive,
  storage: redisDeployment ? 'redis-postgres' : 'sqlite',
  uptimeSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
}));

app.get('/api/v1/ready', handleAsync(async (req, res) => {
  if (shuttingDown || !db) {
    return res.status(503).json({
      code: 503, ready: false, reason: shuttingDown ? 'shutting_down' : 'db_not_initialized'
    });
  }
  try {
    await db.get('SELECT 1 AS ok');
    if (redisDeployment) await redisDeployment.ping();
    res.json({
      code: 200, ready: true, version: '4.6.0',
      storage: redisDeployment ? 'redis-postgres' : 'sqlite',
      chainLive: chainGateway.isLive
    });
  } catch {
    res.status(503).json({ code: 503, ready: false, reason: 'dependency_unavailable' });
  }
}));

const PHONE = /^1[3-9]\d{9}$/;

app.post('/api/v1/auth/code', authCodeLimiter, handleAsync(async (req, res) => {
  if (!verification) throw new CommerceError(503, '短信验证尚未配置');
  const phone = String(req.body.phone || '').trim();
  if (!PHONE.test(phone)) throw new CommerceError(400, '请输入有效的11位手机号');

  const challengeId = crypto.randomUUID();
  const now = Date.now();
  const challenge = await db.get(`
    INSERT INTO phone_challenge (phone, challenge_id, resend_at, expires_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (phone) DO UPDATE SET challenge_id = excluded.challenge_id,
      resend_at = excluded.resend_at, expires_at = excluded.expires_at, provider_sid = NULL,
      attempts = 0, consumed = 0
    WHERE phone_challenge.resend_at <= ?
    RETURNING phone
  `, [phone, challengeId, now + 60000, now + 300000, now]);
  if (!challenge) throw new CommerceError(429, '请在一分钟后重新获取验证码');

  const sid = await verification.send(phone);
  await db.run('UPDATE phone_challenge SET provider_sid = ? WHERE phone = ? AND challenge_id = ?', [sid, phone, challengeId]);
  res.json({ code: 200, msg: '验证码已发送', data: { resendAt: now + 60000, expiresAt: now + 300000 } });
}));

app.post('/api/v1/auth/login', authLoginLimiter, handleAsync(async (req, res) => {
  if (!verification) throw new CommerceError(503, '短信验证尚未配置');
  const phone = String(req.body.phone || '').trim();
  const code = String(req.body.code || '').trim();
  if (!PHONE.test(phone) || !/^\d{4,10}$/.test(code)) throw new CommerceError(400, '请输入手机号和短信验证码');

  const challenge = await db.get(`
    UPDATE phone_challenge SET attempts = attempts + 1
    WHERE phone = ? AND expires_at > ? AND consumed = 0 AND attempts < 5 AND provider_sid IS NOT NULL
    RETURNING challenge_id, provider_sid
  `, [phone, Date.now()]);
  if (!challenge || !await verification.check(phone, challenge.provider_sid, code)) {
    throw new CommerceError(401, '验证码无效、已使用或已过期');
  }

  const user = await transaction(async (db) => {
    const used = await db.run(`
      UPDATE phone_challenge SET consumed = 1
      WHERE phone = ? AND challenge_id = ? AND consumed = 0 AND expires_at > ?
    `, [phone, challenge.challenge_id, Date.now()]);
    if (!used.changes) throw new CommerceError(401, '验证码无效、已使用或已过期');

    const existing = await db.get('SELECT * FROM sys_user WHERE phone = ?', [phone]);
    if (existing) return existing;

    const wallet = ethers.Wallet.createRandom();
    const displayName = String(req.body.realName || '').trim().slice(0, 20) || '数字藏家_' + phone.slice(-4);
    return db.get(`
      INSERT INTO sys_user (phone, real_name, wallet_address, encrypted_key) VALUES (?, ?, ?, ?)
      RETURNING *
    `, [phone, displayName, wallet.address, encryptPrivateKey(wallet.privateKey)]);
  });
  const token = signJwt({ id: user.id, phone: user.phone, wallet: user.wallet_address, phoneVerified: true });
  const { encrypted_key, ...safeUser } = user;
  res.json({ code: 200, data: { user: safeUser, token } });
}));

app.get('/api/v1/spus', handleAsync(async (req, res) => {
  const spus = await db.all('SELECT * FROM nft_spu ORDER BY id ASC');
  const pools = await db.all(`SELECT p.id, p.box_spu_id, p.reward_spu_id, p.probability_bp,
    s.title as reward_title, s.rarity as reward_rarity FROM blind_box_pool p
    LEFT JOIN nft_spu s ON p.reward_spu_id = s.id ORDER BY p.id`);
  const recipes = await loadRecipesMap(db);
  res.json({ code: 200, data: { spus, pools, recipes } });
}));

function orderPaymentData(order) {
  return {
    orderNo: order.order_no, spuId: order.spu_id, serialNo: order.serial_no, status: order.status,
    amountMinor: order.amount_minor ?? Math.round(order.amount * 100), expiresAt: Number(order.payment_due_at) || null
  };
}

function utcTimestamp(value) {
  return typeof value === 'string' ? value.replace(' ', 'T') + 'Z' : value.toISOString();
}

function timestampColumn(dialect, column) {
  const alias = column.split('.').at(-1);
  return dialect === 'postgres' ? `${column} AT TIME ZONE current_setting('TIMEZONE') AS ${alias}` : column;
}

app.get('/api/v1/orders', authMiddleware, handleAsync(async (req, res) => {
  const createdAt = timestampColumn(db.dialect, 'created_at');
  const orders = await db.all(`SELECT order_no, spu_id, serial_no, status, amount, amount_minor, payment_due_at, ${createdAt}
    FROM trade_order WHERE user_id = ? ORDER BY id DESC`, [req.authUser.id]);
  res.json({ code: 200, data: { orders: orders.map(order => ({ ...orderPaymentData(order), createdAt: utcTimestamp(order.created_at) })) } });
}));

app.post('/api/v1/orders/seckill', authMiddleware, handleAsync(async (req, res) => {
  if (!payment) throw new CommerceError(503, '支付尚未配置');
  const userId = req.authUser.id;
  const spuId = Number(req.body.spuId);
  if (!Number.isSafeInteger(spuId) || spuId < 1) throw new CommerceError(400, '无效藏品');
  const key = req.get('X-Idempotency-Key') || null;
  if (key?.length > 128) throw new CommerceError(400, '幂等键长度无效');

  const order = await transaction(async (db) => {
    await lockUser(db, userId);
    if (key) {
      const existing = await db.get(`
        SELECT * FROM trade_order WHERE user_id = ? AND (idempotency_key = ? OR id = (
          SELECT order_id FROM order_request WHERE user_id = ? AND request_key = ?
        ))
      `, [userId, key, userId, key]);
      if (existing) {
        if (existing.spu_id !== spuId) throw new CommerceError(409, '幂等键已用于另一款藏品');
        return existing;
      }
    }
    const pending = await db.get(`
      SELECT * FROM trade_order WHERE user_id = ? AND spu_id = ? AND status = 'AWAITING_PAYMENT' ORDER BY id DESC LIMIT 1
    `, [userId, spuId]);
    if (pending) {
      if (key) await db.run('INSERT INTO order_request (user_id, request_key, order_id) VALUES (?, ?, ?)', [userId, key, pending.id]);
      return pending;
    }

    const spu = await lockProduct(db, spuId);
    const amountMinor = spu && Math.round(spu.price * 100);
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new CommerceError(400, '无效藏品或非卖品');
    if (spu.release_state !== 'LIVE') throw new CommerceError(409, '藏品尚未发售');

    const { count } = await db.get(`
      SELECT CAST(COUNT(*) AS INTEGER) AS count FROM trade_order
      WHERE user_id = ? AND spu_id = ? AND status IN ('AWAITING_PAYMENT', 'QUEUED_FOR_MINT', 'COMPLETED')
    `, [userId, spuId]);
    if (count >= 50) throw new CommerceError(400, '已达单账号限购上限');

    const reserved = await reserveStock(db, spuId);
    if (!reserved) throw new CommerceError(400, '手慢了，本轮限量藏品已全部售罄！');
    const orderNo = 'SR' + crypto.randomBytes(15).toString('hex').toUpperCase();
    return db.get(`
      INSERT INTO trade_order (order_no, user_id, spu_id, amount, status, serial_no, idempotency_key, amount_minor, payment_due_at)
      VALUES (?, ?, ?, ?, 'AWAITING_PAYMENT', ?, ?, ?, ?) RETURNING *
    `, [orderNo, userId, spuId, spu.price, reserved.serialNo, key, amountMinor, Date.now() + 15 * 60 * 1000]);
  });
  res.status(201).json({ code: 201, msg: '库存已预留，请完成支付', data: orderPaymentData(order) });
}));

function lockOrder(db, orderNo) {
  const lock = db.dialect === 'postgres' ? ' FOR UPDATE' : '';
  return db.get('SELECT * FROM trade_order WHERE order_no = ?' + lock, [orderNo]);
}

app.post('/api/v1/orders/:orderNo/checkout', authMiddleware, handleAsync(async (req, res) => {
  if (!payment) throw new CommerceError(503, '支付尚未配置');
  const order = await transaction(async (db) => {
    const current = await lockOrder(db, req.params.orderNo);
    if (!current || current.user_id !== req.authUser.id) throw new CommerceError(404, '订单不存在');
    if (current.status !== 'AWAITING_PAYMENT' || current.payment_due_at <= Date.now()) {
      throw new CommerceError(409, '订单已支付或支付时间已结束');
    }
    if (current.payment_code_url) return current;
    const spu = await db.get('SELECT title FROM nft_spu WHERE id = ?', [current.spu_id]);
    const url = await payment.create(current, spu.title);
    return db.get('UPDATE trade_order SET payment_code_url = ? WHERE id = ? RETURNING *', [url, current.id]);
  });
  const qrCode = await QRCode.toDataURL(order.payment_code_url, { width: 280, margin: 2 });
  res.json({ code: 200, data: { ...orderPaymentData(order), qrCode } });
}));

async function confirmPayment(db, order, receipt) {
  if (!order || receipt.orderNo !== order.order_no || receipt.state !== 'SUCCESS' ||
      !receipt.transactionId || receipt.amount !== order.amount_minor || receipt.currency !== 'CNY') {
    throw new CommerceError(400, '支付状态、订单或金额不匹配');
  }
  if (order.payment_tx_id === receipt.transactionId) return order;
  if (order.status !== 'AWAITING_PAYMENT') throw new CommerceError(409, '订单无法确认支付');

  const queued = await db.get(`
    UPDATE trade_order SET payment_tx_id = ?, status = 'QUEUED_FOR_MINT'
    WHERE id = ? AND status = 'AWAITING_PAYMENT' AND payment_tx_id IS NULL RETURNING *
  `, [receipt.transactionId, order.id]);
  if (!queued) throw new CommerceError(409, '订单无法确认支付');
  return queued;
}

app.post('/api/v1/payments/wechat/notify', handleAsync(async (req, res) => {
  if (!payment) throw new CommerceError(503, '支付尚未配置');
  const receipt = payment.notification(req.headers, req.rawBody);
  if (receipt) {
    await transaction(async (db) => confirmPayment(db, await lockOrder(db, receipt.orderNo), receipt));
    (redisDeployment || mintQueue).kick();
  }
  res.status(204).end();
}));

async function reconcilePayment(db, order, cancel = false) {
  if (order.status !== 'AWAITING_PAYMENT' || (!cancel && order.payment_retry_at > Date.now())) return order;
  const now = Date.now();
  const receipt = await payment.lookup(order.order_no);
  if (receipt.state === 'SUCCESS') return confirmPayment(db, order, receipt);

  if (cancel || order.payment_due_at <= now) {
    let state = receipt.state;
    if (state === 'NOTPAY' || state === 'USERPAYING') {
      await payment.close(order.order_no);
      const final = await payment.lookup(order.order_no);
      if (final.state === 'SUCCESS') return confirmPayment(db, order, final);
      state = final.state;
    }
    if (state === 'CLOSED' || state === 'MISSING') {
      const status = order.payment_due_at <= now ? 'PAYMENT_EXPIRED' : 'CANCELLED';
      const cancelled = await db.get('UPDATE trade_order SET status = ? WHERE id = ? RETURNING *', [status, order.id]);
      const stock = await db.get('UPDATE nft_spu SET available_stock = available_stock + 1 WHERE id = ? RETURNING available_stock, release_state', [order.spu_id]);
      if (stock.available_stock === 1 && stock.release_state === 'LIVE') {
        await notifyFollowers(db, order.spu_id, 'PRODUCT_RESTOCKED');
      }
      return cancelled;
    }
  }
  if (cancel) throw new CommerceError(409, '支付状态尚未确认，库存暂保留，请稍后重试');
  await db.run('UPDATE trade_order SET payment_retry_at = ? WHERE id = ?', [now + 10000, order.id]);
  return order;
}

app.post('/api/v1/orders/:orderNo/cancel', authMiddleware, handleAsync(async (req, res) => {
  if (!payment) throw new CommerceError(503, '支付尚未配置');
  const order = await transaction(async (db) => {
    const current = await lockOrder(db, req.params.orderNo);
    if (!current || current.user_id !== req.authUser.id) throw new CommerceError(404, '订单不存在');
    return reconcilePayment(db, current, true);
  });
  if (order.status === 'QUEUED_FOR_MINT') (redisDeployment || mintQueue).kick();
  res.json({ code: 200, data: orderPaymentData(order) });
}));

app.get('/api/v1/orders/:orderNo/payment', authMiddleware, handleAsync(async (req, res) => {
  const { orderNo } = req.params;
  const current = await db.get('SELECT * FROM trade_order WHERE order_no = ? AND user_id = ?', [orderNo, req.authUser.id]);
  if (!current) throw new CommerceError(404, '订单不存在');

  let order = current;
  if (payment && current.status === 'AWAITING_PAYMENT') {
    order = await transaction(async (db) => reconcilePayment(db, await lockOrder(db, orderNo)));
    if (order.status === 'QUEUED_FOR_MINT') (redisDeployment || mintQueue).kick();
  }
  res.json({ code: 200, data: orderPaymentData(order) });
}));

function startPaymentReconciliation() {
  if (!payment) return;
  paymentTimer = setInterval(() => {
    if (paymentReconciliation) return;
    paymentReconciliation = db.all(`
      SELECT order_no FROM trade_order WHERE status = 'AWAITING_PAYMENT'
      AND payment_retry_at <= ? AND payment_due_at <= ? ORDER BY payment_retry_at LIMIT 16
    `, [Date.now(), Date.now()]).then(async (rows) => {
      for (const { order_no: orderNo } of rows) {
        try {
          const result = await transaction(async (db) => reconcilePayment(db, await lockOrder(db, orderNo)));
          if (result.status === 'QUEUED_FOR_MINT') (redisDeployment || mintQueue).kick();
        } catch (err) {
          console.error('[Payment]', orderNo, err.message);
          await db.run("UPDATE trade_order SET payment_retry_at = ? WHERE order_no = ? AND status = 'AWAITING_PAYMENT'", [Date.now() + 30000, orderNo]);
        }
      }
    }).catch((err) => console.error('[Payment]', err.message))
      .finally(() => { paymentReconciliation = null; });
  }, 2000);
  paymentTimer.unref();
}

async function reserveBoxOpening(db, assetId, userId) {
  await lockUser(db, userId);
  const existing = await db.get('SELECT * FROM box_opening WHERE asset_id = ? AND user_id = ?', [assetId, userId]);
  if (existing) return existing;

  const asset = await db.get("SELECT * FROM user_asset WHERE id = ? AND user_id = ? AND status = 'UNOPENED'", [assetId, userId]);
  if (!asset) return { error: '盲盒不存在或已开启', status: 400 };
  const pending = await db.get('SELECT asset_id FROM box_opening WHERE user_id = ? AND tx_hash IS NULL', [userId]);
  if (pending) return { error: '上一件盲盒正在开盒，请先完成该盲盒', status: 409 };

  const nextOpen = await openedBoxCount(db, userId) + 1;
  const isPityTriggered = nextOpen % 5 === 0;
  const pool = await db.all(`
    SELECT s.id, s.rarity, p.probability_bp FROM blind_box_pool p
    JOIN nft_spu s ON p.reward_spu_id = s.id
    WHERE p.box_spu_id = ? AND p.probability_bp > 0 AND s.available_stock > 0
    ORDER BY s.id, p.id
    ${db.dialect === 'postgres' ? 'FOR UPDATE OF s' : ''}
  `, [asset.spu_id]);
  const isHighTier = (item) => item.rarity === 'SSR' || item.rarity === 'SR';
  const eligible = isPityTriggered ? pool.filter(isHighTier) : pool;
  if (!eligible.length) return { error: isPityTriggered ? '保底奖池库存不足' : '奖池已售罄', status: 409 };

  let selected;
  if (isPityTriggered) {
    selected = eligible[crypto.randomInt(eligible.length)];
  } else {
    let ticket = crypto.randomInt(eligible.reduce((sum, item) => sum + item.probability_bp, 0));
    selected = eligible.find((item) => (ticket -= item.probability_bp) < 0);
  }
  const { serialNo } = await reserveStock(db, selected.id);
  return db.get(`
    INSERT INTO box_opening (asset_id, user_id, box_spu_id, reward_spu_id, serial_no, pity_after, pity_triggered, open_number)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
  `, [assetId, userId, asset.spu_id, selected.id, serialNo, nextOpen % 5, Number(isPityTriggered), nextOpen]);
}

async function openedBoxCount(db, userId) {
  return (await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS count FROM box_opening WHERE user_id = ? AND tx_hash IS NOT NULL', [userId])).count;
}

app.post('/api/v1/assets/:assetId/open-box', authMiddleware, handleAsync(async (req, res) => {
  const userId = req.authUser.id;
  const assetId = Number(req.params.assetId);
  if (!Number.isSafeInteger(assetId) || assetId < 1) throw new CommerceError(400, '盲盒编号无效');
  const opening = await transaction((db) => reserveBoxOpening(db, assetId, userId));
  if (opening.error) return res.status(opening.status).json({ code: opening.status, msg: opening.error });

  const user = await db.get('SELECT * FROM sys_user WHERE id = ?', [userId]);
  const spu = await db.get('SELECT * FROM nft_spu WHERE id = ?', [opening.reward_spu_id]);
  const serialNo = opening.serial_no;
  let applied = false;
  let result = opening;
  if (!opening.tx_hash) {
    const receipt = await chainGateway.executeTx('OPEN_BOX', {
      to: user.wallet_address, boxTokenId: opening.box_spu_id, tokenId: spu.id, serialNo, orderNo: 'OPEN_V42_' + assetId
    });
    result = await transaction(async (db) => {
      const updated = await db.get(`
        UPDATE box_opening SET tx_hash = ?, block_height = ?
        WHERE asset_id = ? AND tx_hash IS NULL RETURNING *
      `, [receipt.txHash, receipt.blockHeight, assetId]);
      if (!updated) return db.get('SELECT * FROM box_opening WHERE asset_id = ?', [assetId]);

      await db.run('UPDATE sys_user SET pity_counter = ? WHERE id = ?', [opening.pity_after, userId]);
      await db.run(`
        UPDATE user_asset SET spu_id = ?, serial_no = ?, status = 'NORMAL', tx_hash = ?, block_height = ?
        WHERE id = ?
      `, [spu.id, serialNo, receipt.txHash, receipt.blockHeight, assetId]);
      await writeRecord(db, {
        receipt, action: 'OPEN_BOX', from: user.wallet_address, to: user.wallet_address,
        detail: `销毁盲盒，获得[${spu.rarity}]《${spu.title}》#${serialNo}`, userId, spuId: spu.id, assetId
      });
      applied = true;
      return updated;
    });
  }

  const album = applied ? await refreshAlbum(userId) : { albumMask: user.album_mask, badgeAwarded: false };
  if (applied && spu.rarity === 'SSR') {
    await notifyClients(null, { type: 'RARE_DROP_BROADCAST', text: `🔥 藏家 ${user.real_name} 开启盲盒获得 [SSR]《${spu.title}》#${String(serialNo).padStart(4, '0')}！` });
  }
  res.json({ code: 200, data: {
    assetId, spu, serialNo, txHash: result.tx_hash, blockHeight: result.block_height,
    isPityTriggered: Boolean(opening.pity_triggered), currentPity: opening.pity_after,
    openedBoxCount: opening.open_number ?? await openedBoxCount(db, userId), ...album
  } });
}));

async function applyAssetOperation(db, operation, snapshot, receipt) {
  const { user_id: userId, kind, operation_id: operationId, source_asset_id: assetId } = operation;
  if (receipt.reverted) {
    if (kind === 'SYNTHESIZE') {
      const stock = await db.get('UPDATE nft_spu SET available_stock = available_stock + 1 WHERE id = ? RETURNING available_stock, release_state', [snapshot.spuId]);
      if (stock.available_stock === 1 && stock.release_state === 'LIVE') await notifyFollowers(db, snapshot.spuId, 'PRODUCT_RESTOCKED');
    }
    return { txHash: receipt.txHash, blockHeight: receipt.blockHeight };
  }

  const { spuId, title, serialNo, payload } = snapshot;
  if (kind === 'TRANSFER') {
    const recipient = await db.get('SELECT id, phone FROM sys_user WHERE id = ?', [snapshot.recipientId]);
    const updated = await db.run(`UPDATE user_asset SET user_id = ?, tx_hash = ?, block_height = ?
      WHERE id = ? AND user_id = ? AND status = 'NORMAL'`, [recipient.id, receipt.txHash, receipt.blockHeight, assetId, userId]);
    if (updated.changes !== 1) throw new Error('待转赠资产与预留快照不一致');
    await writeRecord(db, { receipt, action: 'TRANSFER', from: payload.from, to: payload.to, userId, spuId, assetId,
      recipient, detail: `无偿转赠《${title}》#${serialNo}` });
    await transferBenefitHolder(db, assetId, recipient.id);
    await writeMessage(db, { userId: recipient.id, kind: 'TRANSFER_RECEIVED', key: `transfer:${receipt.txHash}:${assetId}`,
      target: assetId, spuId, proofHash: receipt.txHash });
    await saveNotification(db, recipient.id, { type: 'TRANSFER_RECEIVED', title: `🎁 收到转赠的《${title}》#${String(serialNo).padStart(4, '0')}！` });
    return { ...receipt, operationId };
  }

  const { consumedAssetIds, rarity } = snapshot;
  for (const id of consumedAssetIds) {
    const updated = await db.run("UPDATE user_asset SET status = 'BURNED' WHERE id = ? AND user_id = ? AND status = 'NORMAL'", [id, userId]);
    if (updated.changes !== 1) throw new Error('待合成材料与预留快照不一致');
  }
  const asset = await db.get("INSERT INTO user_asset (user_id, spu_id, serial_no, status, tx_hash, block_height) VALUES (?, ?, ?, 'NORMAL', ?, ?) RETURNING id",
    [userId, spuId, serialNo, receipt.txHash, receipt.blockHeight]);
  await writeRecord(db, { receipt, action: 'SYNTHESIZE_BURN', from: payload.user, to: ethers.ZeroAddress, userId, spuId, assetId: asset.id,
    detail: `销毁 ${consumedAssetIds.length} 枚材料并熔铸[${rarity}]《${title}》#${serialNo}` });
  await writeMessage(db, { userId, kind: 'SYNTHESIS_COMPLETED', key: 'synthesis:' + operationId,
    target: asset.id, spuId, proofHash: receipt.txHash });
  if (spuId === 5) {
    const { real_name: name } = await db.get('SELECT real_name FROM sys_user WHERE id = ?', [userId]);
    await saveNotification(db, null, { type: 'RARE_DROP_BROADCAST', text: `⚡ 至尊诞生！藏家 ${name} 成功熔铸 [UR] 乾坤金龙 #${serialNo}！` });
  }
  return { newAssetId: asset.id, serialNo, txHash: receipt.txHash, blockHeight: receipt.blockHeight, consumedAssetIds, operationId };
}

async function refreshOperationAlbums(operation, snapshot) {
  const album = await refreshAlbum(operation.user_id);
  if (snapshot.recipientId) await refreshAlbum(snapshot.recipientId);
  return album;
}

function assetOperationRequestKey(req) {
  const key = req.get('X-Idempotency-Key') || null;
  if (key?.length > 128) throw new CommerceError(400, '幂等键长度无效');
  return key;
}

function checkAssetOperation(operation, fingerprint) {
  if (operation && operation.fingerprint !== fingerprint) throw new CommerceError(409, '幂等键已用于不同的资产操作');
  return operation;
}

function assetOperationStatus(operation) {
  return { operationId: operation.operation_id, state: operation.state, txHash: operation.tx_hash,
    result: operation.result ? JSON.parse(operation.result) : null };
}

function assetOperationIncomplete(res, operation) {
  const status = operation.state === 'FAILED' ? 409 : 503;
  return res.status(status).json({ code: status, data: assetOperationStatus(operation), msg: status === 409
    ? '链上交易已回滚，已释放预留，请重新发起操作' : '操作已受理，正在确认链上结果，请稍后重试' });
}

app.get('/api/v1/me/asset-operations/:operationId', authMiddleware, handleAsync(async (req, res) => {
  const operation = await db.get('SELECT * FROM asset_operation WHERE operation_id = ? AND user_id = ?',
    [req.params.operationId, req.authUser.id]);
  if (!operation) throw new CommerceError(404, '资产操作不存在');
  res.json({ code: 200, data: assetOperationStatus(operation) });
}));

app.post('/api/v1/synthesis/execute', authMiddleware, handleAsync(async (req, res) => {
  const userId = req.authUser.id;
  const targetSpuId = Number(req.body.targetSpuId);
  const recipe = await getActiveRecipe(db, targetSpuId);
  if (!recipe) throw new CommerceError(400, '无效的合成配方');
  const { materialAssetIds } = req.body;
  if (materialAssetIds !== undefined && (!Array.isArray(materialAssetIds) ||
    materialAssetIds.length !== recipe.reduce((sum, rule) => sum + rule.count, 0) ||
    materialAssetIds.some(id => !Number.isSafeInteger(id) || id < 1) ||
    new Set(materialAssetIds).size !== materialAssetIds.length)) {
    throw new CommerceError(400, '合成材料编号无效或重复');
  }
  const key = assetOperationRequestKey(req);
  const fingerprint = JSON.stringify([targetSpuId, materialAssetIds?.slice().sort((a, b) => a - b) ?? null]);
  const requestKey = key ? 'client:' + key : null;
  const claim = crypto.randomUUID();
  const reservation = await transaction(async (db) => {
    await lockUser(db, userId);
    if (key) {
      const previous = await db.get('SELECT fingerprint, result FROM synthesis_request WHERE user_id = ? AND request_key = ?', [userId, key]);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new CommerceError(409, '幂等键已用于另一次合成');
        return { previous: JSON.parse(previous.result) };
      }
    }
    const existing = requestKey ? await db.get(`SELECT * FROM asset_operation WHERE user_id = ? AND kind = 'SYNTHESIZE' AND request_key = ?`,
      [userId, requestKey]) : await db.get(`SELECT * FROM asset_operation
      WHERE user_id = ? AND kind = 'SYNTHESIZE' AND fingerprint = ?
      AND (state = 'PENDING' OR (state = 'COMPLETED' AND ? = 1)) ORDER BY id DESC LIMIT 1`, [userId, fingerprint, Number(Boolean(materialAssetIds))]);
    if (existing) return { operation: checkAssetOperation(existing, fingerprint) };
    const user = await db.get('SELECT * FROM sys_user WHERE id = ?', [userId]);
    const target = await db.get('SELECT * FROM nft_spu WHERE id = ?', [targetSpuId]);
    const available = await db.all(`SELECT a.* FROM user_asset a WHERE user_id = ? AND status = 'NORMAL'
      AND NOT EXISTS (SELECT 1 FROM asset_operation_input i WHERE i.asset_id = a.id) ORDER BY id DESC`, [userId]);
    const candidates = materialAssetIds ? available.filter(asset => materialAssetIds.includes(asset.id)) : available;
    const toBurn = recipe.flatMap(({ spuId, count }) => candidates.filter(asset => asset.spu_id === spuId).slice(0, count));
    if (toBurn.length !== recipe.reduce((sum, rule) => sum + rule.count, 0)) {
      throw new CommerceError(materialAssetIds ? 409 : 400, '合成材料不足或已不可用');
    }
    const { count } = await db.get(`SELECT CAST(
      (SELECT COUNT(*) FROM user_asset WHERE user_id = ? AND spu_id = ? AND status = 'NORMAL') +
      (SELECT COUNT(*) FROM asset_operation WHERE user_id = ? AND kind = 'SYNTHESIZE' AND state = 'PENDING' AND target_spu_id = ?)
      AS INTEGER) AS count`, [userId, targetSpuId, userId, targetSpuId]);
    if (count >= 20) {
      throw new CommerceError(400, '目标典藏卡已售罄或达到持有上限');
    }
    const reserved = await reserveStock(db, targetSpuId);
    if (!reserved) throw new CommerceError(400, '目标典藏卡已售罄或达到持有上限');
    const consumedAssetIds = toBurn.map(item => item.id);
    const payload = {
      user: user.wallet_address, burnIds: toBurn.map(item => item.spu_id), burnAmounts: toBurn.map(() => 1), targetId: targetSpuId
    };
    return { operation: await assetOperations.reserve(db, { userId, kind: 'SYNTHESIZE', key: requestKey, fingerprint, claim,
      inputs: consumedAssetIds, snapshot: { payload, consumedAssetIds, spuId: targetSpuId, title: target.title,
        rarity: target.rarity, serialNo: reserved.serialNo } }) };
  });
  const operation = reservation.operation && await assetOperations.resolve(reservation.operation, claim);
  if (operation && operation.state !== 'COMPLETED') return assetOperationIncomplete(res, operation);
  const albumMask = await readAlbumMask(db, userId);
  res.json({ code: 200, msg: '合成成功', data: { ...(reservation.previous || JSON.parse(operation.result)), albumMask,
    badgeAwarded: operation?.badgeAwarded ?? false } });
}));

app.post('/api/v1/assets/:assetId/transfer', authMiddleware, handleAsync(async (req, res) => {
  const fromUserId = req.authUser.id;
  const assetId = Number(req.params.assetId);
  if (!Number.isSafeInteger(assetId) || assetId < 1) throw new CommerceError(400, '藏品编号无效');
  const targetPhone = String(req.body.targetPhone || '').trim();
  if (!PHONE.test(targetPhone)) throw new CommerceError(400, '请输入有效的11位手机号');
  if (targetPhone === req.authUser.phone) throw new CommerceError(400, '不能转赠给自己');
  const key = assetOperationRequestKey(req);
  const claim = crypto.randomUUID();
  const operation = await transaction(async (db) => {
    await lockUser(db, fromUserId);
    const recipient = await db.get('SELECT id, phone, wallet_address FROM sys_user WHERE phone = ?', [targetPhone]);
    if (!recipient) throw new CommerceError(404, '接收方尚未注册平台账号');
    const fingerprint = JSON.stringify([assetId, recipient.id]);
    if (key) {
      const existing = await db.get(`SELECT * FROM asset_operation WHERE user_id = ? AND kind = 'TRANSFER' AND request_key = ?`,
        [fromUserId, key]);
      if (existing) return checkAssetOperation(existing, fingerprint);
    }
    const asset = await db.get("SELECT * FROM user_asset WHERE id = ? AND user_id = ? AND status = 'NORMAL'", [assetId, fromUserId]);
    if (!asset) {
      const previous = key ? null : await db.get('SELECT * FROM asset_operation WHERE source_asset_id = ? ORDER BY id DESC LIMIT 1', [assetId]);
      if (previous?.user_id === fromUserId && previous.state === 'COMPLETED' && previous.fingerprint === fingerprint) return previous;
      throw new CommerceError(400, '仅支持转赠本人正常持有的藏品');
    }
    const pending = await db.get(`SELECT o.* FROM asset_operation_input i JOIN asset_operation o ON o.operation_id = i.operation_id
      WHERE i.asset_id = ?`, [assetId]);
    if (pending) {
      if (!key && pending.kind === 'TRANSFER' && pending.fingerprint === fingerprint) return pending;
      throw new CommerceError(409, '藏品正在处理，请稍后重试');
    }
    const spu = await db.get('SELECT title FROM nft_spu WHERE id = ?', [asset.spu_id]);
    return assetOperations.reserve(db, { kind: 'TRANSFER', userId: fromUserId, key, claim, fingerprint, sourceAssetId: assetId,
      inputs: [assetId], snapshot: { payload: { from: req.authUser.wallet, to: recipient.wallet_address, tokenId: asset.spu_id },
        recipientId: recipient.id, spuId: asset.spu_id, title: spu.title, serialNo: asset.serial_no } });
  });
  const resolved = await assetOperations.resolve(operation, claim);
  if (resolved.state !== 'COMPLETED') return assetOperationIncomplete(res, resolved);
  res.json({ code: 200, msg: '链上转赠确权成功！', data: JSON.parse(resolved.result) });
}));

app.post('/api/v1/notifications/subscribe', authMiddleware, handleAsync(async (req, res) => {
  await db.run('UPDATE sys_user SET subscribed_drop = 1 WHERE id = ?', [req.authUser.id]);
  res.json({ code: 200, msg: '已开启微信订阅消息及站内实时推送提醒！' });
}));

app.get('/api/v1/me/messages', authMiddleware, handleAsync(async (req, res) => {
  const beforeId = req.query.beforeId === undefined ? null : Number(req.query.beforeId);
  if (beforeId !== null && (!Number.isSafeInteger(beforeId) || beforeId < 1)) {
    throw new CommerceError(400, '消息游标无效');
  }
  res.json({ code: 200, data: await messageHistory(db, req.authUser.id, beforeId) });
}));

app.post('/api/v1/me/messages/read-all', authMiddleware, handleAsync(async (req, res) => {
  const { throughId } = req.body;
  if (!Number.isSafeInteger(throughId) || throughId < 0) throw new CommerceError(400, '消息游标无效');
  await db.run('UPDATE user_message SET read_at = ? WHERE user_id = ? AND id <= ? AND read_at IS NULL',
    [Date.now(), req.authUser.id, throughId]);
  res.json({ code: 200, data: await inboxSummary(db, req.authUser.id) });
}));

app.post('/api/v1/me/messages/:id/read', authMiddleware, handleAsync(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) throw new CommerceError(400, '消息编号无效');
  const result = await db.run('UPDATE user_message SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?',
    [Date.now(), id, req.authUser.id]);
  if (!result.changes) throw new CommerceError(404, '消息不存在');
  res.json({ code: 200, data: await inboxSummary(db, req.authUser.id) });
}));

app.post('/api/v1/me/follows/:spuId', authMiddleware, handleAsync(async (req, res) => {
  const spuId = Number(req.params.spuId);
  if (!Number.isSafeInteger(spuId) || spuId < 1 || typeof req.body.follow !== 'boolean') {
    throw new CommerceError(400, '关注参数无效');
  }
  await transaction(connection => setFollow(connection, req.authUser.id, spuId, req.body.follow));
  res.json({ code: 200, data: await inboxSummary(db, req.authUser.id) });
}));

app.get('/api/v1/me/dashboard', authMiddleware, handleAsync(async (req, res) => {
  const userId = req.authUser.id;
  await evaluateAlbumAndBadge(userId);
  const user = await db.get('SELECT id, phone, real_name, wallet_address, pity_counter, album_mask, sbt_badge_unlocked, sbt_tx_hash, subscribed_drop FROM sys_user WHERE id = ?', [userId]);
  const assets = await db.all(`SELECT a.*, s.title, s.series, s.issuer, s.rarity, s.total_supply, s.bg_color, s.art_url, s.model_3d_config, s.description, s.empowerment FROM user_asset a JOIN nft_spu s ON a.spu_id = s.id WHERE a.user_id = ? ORDER BY a.id DESC`, [userId]);
  const orders = await db.all(`SELECT * FROM trade_order WHERE user_id = ? AND (
    status IN ('AWAITING_PAYMENT', 'QUEUED_FOR_MINT') OR id IN (
      SELECT id FROM trade_order WHERE user_id = ? ORDER BY id DESC LIMIT 10
    )
  ) ORDER BY id DESC`, [userId, userId]);
  const ledger = await db.all('SELECT id, tx_hash, action, from_addr, to_addr, detail, block_height, created_at FROM chain_ledger ORDER BY id DESC LIMIT 30');
  const createdAt = timestampColumn(db.dialect, 'created_at');
  const records = await db.all(`SELECT id, tx_hash, action, spu_id, asset_id, recipient_masked, ${createdAt}
    FROM chain_ledger WHERE record_user_id = ? OR record_recipient_id = ? ORDER BY id DESC LIMIT 100`, [userId, userId]);
  const opened = await openedBoxCount(db, userId);
  const normalizedRecords = records.map(record => ({
    ...record,
    created_at: utcTimestamp(record.created_at)
  }));
  res.json({ code: 200, data: {
    user: { ...user, pity_counter: opened % 5, opened_box_count: opened }, assets, orders, ledger, records: normalizedRecords,
    inbox: await inboxSummary(db, userId),
    benefits: await listUserBenefits(db, userId)
  } });
}));

app.post('/api/v1/me/profile', authMiddleware, handleAsync(async (req, res) => {
  const realName = String(req.body.realName ?? '').trim();
  if (realName.length < 2 || realName.length > 20) {
    throw new CommerceError(400, '藏家昵称需为 2 至 20 个字符');
  }
  const user = await transaction((connection) => connection.get(
    'UPDATE sys_user SET real_name = ? WHERE id = ? RETURNING id, phone, real_name, wallet_address, pity_counter, album_mask, sbt_badge_unlocked, sbt_tx_hash, subscribed_drop',
    [realName, req.authUser.id]
  ));
  if (!user) throw new CommerceError(404, '账号不存在');
  res.json({ code: 200, data: { user } });
}));

app.get('/api/v1/me/benefits', authMiddleware, handleAsync(async (req, res) => {
  res.json({ code: 200, data: { benefits: await listUserBenefits(db, req.authUser.id) } });
}));

app.post('/api/v1/assets/:assetId/benefit/claim', authMiddleware, handleAsync(async (req, res) => {
  const assetId = Number(req.params.assetId);
  if (!Number.isSafeInteger(assetId) || assetId < 1) throw new CommerceError(400, '藏品编号无效');
  const benefit = await transaction((connection) => claimAssetBenefit(connection, req.authUser.id, assetId));
  res.json({ code: 200, data: { benefit } });
}));

app.get('/api/v1/explorer/lookup', explorerLimiter, handleAsync(async (req, res) => {
  const result = await lookupExplorer(db, req.query.q, CONTRACT_ADDRESS, timestampColumn, utcTimestamp);
  res.json({ code: 200, data: result });
}));

app.post('/api/v1/campaigns/redeem', authMiddleware, redeemLimiter, handleAsync(async (req, res) => {
  const userId = req.authUser.id;
  const code = String(req.body.code || '').trim().toUpperCase();
  if (!code || code.length > 32) throw new CommerceError(400, '请输入有效的活动口令');

  const reservation = await transaction(async (connection) => {
    await lockUser(connection, userId);
    const lock = connection.dialect === 'postgres' ? ' FOR UPDATE' : '';
    const campaign = await connection.get('SELECT * FROM airdrop_campaign WHERE code = ?' + lock, [code]);
    if (!campaign) throw new CommerceError(404, '活动口令无效或不存在');
    if (!campaign.active) throw new CommerceError(409, '该口令活动已暂停');

    const already = await connection.get(
      'SELECT 1 FROM airdrop_claim WHERE campaign_id = ? AND user_id = ?',
      [campaign.id, userId]
    );
    if (already) throw new CommerceError(409, '您已领取过该活动口令');
    if (campaign.claimed_count >= campaign.max_claims) throw new CommerceError(409, '该活动口令已领完');

    const spu = await lockProduct(connection, campaign.spu_id);
    if (!spu) throw new CommerceError(404, '空投藏品不存在');
    const reserved = await reserveStock(connection, spu.id);
    if (!reserved) throw new CommerceError(409, '该藏品库存不足');

    await connection.run(
      'UPDATE airdrop_campaign SET claimed_count = claimed_count + 1 WHERE id = ?',
      [campaign.id]
    );
    await connection.run(
      'INSERT INTO airdrop_claim (campaign_id, user_id, asset_id, claimed_at) VALUES (?, ?, 0, ?)',
      [campaign.id, userId, Date.now()]
    );
    const user = await connection.get('SELECT id, wallet_address FROM sys_user WHERE id = ?', [userId]);
    return { campaign, spu, user, serialNo: reserved.serialNo };
  });

  let receipt;
  try {
    receipt = await chainGateway.executeTx('MINT', {
      to: reservation.user.wallet_address,
      tokenId: reservation.spu.id,
      serialNo: reservation.serialNo,
      orderNo: `AIRDROP_${reservation.campaign.id}_${userId}`
    });
  } catch (err) {
    await transaction(async (connection) => {
      await connection.run(
        'DELETE FROM airdrop_claim WHERE campaign_id = ? AND user_id = ? AND asset_id = 0',
        [reservation.campaign.id, userId]
      );
      await connection.run(
        'UPDATE airdrop_campaign SET claimed_count = CASE WHEN claimed_count > 0 THEN claimed_count - 1 ELSE 0 END WHERE id = ?',
        [reservation.campaign.id]
      );
      await connection.run(
        'UPDATE nft_spu SET available_stock = available_stock + 1 WHERE id = ?',
        [reservation.spu.id]
      );
    }).catch(() => {});
    throw err;
  }

  const asset = await transaction(async (connection) => {
    const status = reservation.spu.type === 2 ? 'UNOPENED' : 'NORMAL';
    const created = await connection.get(
      'INSERT INTO user_asset (user_id, spu_id, serial_no, status, tx_hash, block_height) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
      [userId, reservation.spu.id, reservation.serialNo, status, receipt.txHash, receipt.blockHeight]
    );
    await connection.run(
      'UPDATE airdrop_claim SET asset_id = ? WHERE campaign_id = ? AND user_id = ?',
      [created.id, reservation.campaign.id, userId]
    );
    await writeRecord(connection, {
      receipt, action: 'MINT', from: ethers.ZeroAddress, to: reservation.user.wallet_address,
      detail: `口令空投领取《${reservation.spu.title}》#${reservation.serialNo}`,
      userId, spuId: reservation.spu.id, assetId: created.id
    });
    await writeMessage(connection, {
      userId, kind: 'AIRDROP_RECEIVED',
      key: `airdrop:${reservation.campaign.id}:${userId}`,
      target: String(created.id), spuId: reservation.spu.id, proofHash: receipt.txHash
    });
    return created;
  });

  const album = await refreshAlbum(userId);
  res.json({
    code: 200,
    msg: '空投领取成功！',
    data: {
      assetId: asset.id,
      spu: reservation.spu,
      serialNo: reservation.serialNo,
      txHash: receipt.txHash,
      blockHeight: receipt.blockHeight,
      campaignTitle: reservation.campaign.title,
      ...album
    }
  });
}));

app.use('/api/v1/admin', adminLimiter);

app.post('/api/v1/admin/benefits/redeem', adminMiddleware, handleAsync(async (req, res) => {
  const benefit = await transaction(async (connection) => {
    const redeemed = await redeemBenefitCode(connection, req.body.claimCode, writeMessage);
    await writeAuditLog(connection, {
      userId: null,
      eventType: 'ADMIN_BENEFIT_REDEEMED',
      detail: `核销权益凭证 ${redeemed.claimCode} (资产 #${redeemed.assetId})`
    });
    return redeemed;
  });
  res.json({ code: 200, msg: '权益核销成功', data: { benefit } });
}));

app.get('/api/v1/admin/campaigns', adminMiddleware, handleAsync(async (req, res) => {
  res.json({ code: 200, data: { campaigns: await listCampaigns(db) } });
}));

app.post('/api/v1/admin/campaigns', adminMiddleware, handleAsync(async (req, res) => {
  const campaign = await transaction(async (connection) => {
    const created = await createCampaign(connection, req.body);
    await writeAuditLog(connection, {
      eventType: 'ADMIN_CAMPAIGN_CREATED',
      detail: `创建口令空投 ${created.code} (${created.title}, 上限 ${created.maxClaims})`
    });
    return created;
  });
  res.status(201).json({ code: 201, msg: '口令活动已创建', data: { campaign } });
}));

app.post('/api/v1/admin/campaigns/:id/toggle', adminMiddleware, handleAsync(async (req, res) => {
  const id = Number(req.params.id);
  const campaign = await transaction(async (connection) => {
    const toggled = await toggleCampaign(connection, id);
    await writeAuditLog(connection, {
      eventType: 'ADMIN_CAMPAIGN_TOGGLED',
      detail: `${toggled.active ? '启用' : '暂停'}口令活动 ${toggled.code}`
    });
    return toggled;
  });
  res.json({ code: 200, data: { campaign } });
}));

app.post('/api/v1/admin/catalog', adminMiddleware, handleAsync(async (req, res) => {
  const spu = await transaction(async (connection) => {
    const created = await createSpu(connection, req.body, makeSvgArt);
    await writeAuditLog(connection, {
      eventType: 'ADMIN_SPU_CREATED',
      detail: `新增藏品 #${created.id} [${created.rarity}]《${created.title}》(限量 ${created.total_supply}, ¥${created.price})`
    });
    return created;
  });
  res.status(201).json({ code: 201, msg: '新藏品已创建', data: { spu } });
}));

app.post('/api/v1/admin/recipes', adminMiddleware, handleAsync(async (req, res) => {
  const data = await transaction(async (connection) => {
    const recipe = await upsertRecipe(connection, req.body);
    await writeAuditLog(connection, {
      eventType: 'ADMIN_RECIPE_UPDATED',
      detail: `${recipe.active ? '更新' : '停用'}合成配方 SPU #${recipe.targetSpuId}`
    });
    return { recipe, recipes: await loadRecipesMap(connection) };
  });
  res.json({ code: 200, msg: '合成配方已更新', data });
}));

app.post('/api/v1/admin/catalog/:spuId', adminMiddleware, handleAsync(async (req, res) => {
  const spuId = Number(req.params.spuId);
  const { action, heldStock } = req.body;
  if (!Number.isSafeInteger(spuId) || spuId < 1 || !['PREVIEW', 'PUBLISH', 'SET_HELD'].includes(action) ||
    (action === 'SET_HELD' && (!Number.isSafeInteger(heldStock) || heldStock < 0))) {
    throw new CommerceError(400, '发售或补货参数无效');
  }
  const product = await transaction(async (connection) => {
    const updated = await changeRelease(connection, spuId, action, heldStock);
    await writeAuditLog(connection, {
      eventType: 'ADMIN_CATALOG_UPDATED',
      detail: `目录调整 SPU #${spuId} action=${action}${action === 'SET_HELD' ? ' held=' + heldStock : ''}`
    });
    return updated;
  });
  res.json({ code: 200, data: product });
}));

app.post('/api/v1/admin/pool-config', adminMiddleware, handleAsync(async (req, res) => {
  const { configs } = req.body;
  if (!Array.isArray(configs) || configs.some((item) => !item || !Number.isInteger(item.id) ||
    !Number.isInteger(item.probability_bp) || item.probability_bp < 0 || item.probability_bp > 10000)) {
    return res.status(400).json({ code: 400, msg: '奖池权重必须是 0 至 10000 的整数' });
  }
  const weights = new Map(configs.map((item) => [item.id, item.probability_bp]));
  const applied = await transaction(async (db) => {
    const rows = await db.all('SELECT id, box_spu_id FROM blind_box_pool');
    if (weights.size !== configs.length || rows.length !== weights.size || rows.some((row) => !weights.has(row.id))) return false;
    const totals = new Map();
    for (const row of rows) totals.set(row.box_spu_id, (totals.get(row.box_spu_id) || 0) + weights.get(row.id));
    if ([...totals.values()].some((total) => total !== 10000)) return false;
    for (const [id, weight] of weights) await db.run('UPDATE blind_box_pool SET probability_bp = ? WHERE id = ?', [weight, id]);
    await writeAuditLog(db, {
      eventType: 'ADMIN_POOL_UPDATED',
      detail: `调整盲盒奖池权重 (${configs.map((c) => `#${c.id}=${c.probability_bp}`).join(', ')})`
    });
    return true;
  });
  if (!applied) return res.status(400).json({ code: 400, msg: '每个奖池须提交完整配置且总概率等于 10000bp' });
  res.json({ code: 200, msg: '盲盒概率配置已实时生效！' });
}));

app.get('/api/v1/admin/stats', adminMiddleware, handleAsync(async (req, res) => {
  const totalOrders = await db.get('SELECT CAST(COUNT(*) AS INTEGER) as count, COALESCE(SUM(amount), 0) as gmv FROM trade_order WHERE payment_tx_id IS NOT NULL');
  const burnedCount = await db.get("SELECT CAST(COUNT(*) AS INTEGER) as count FROM user_asset WHERE status = 'BURNED'");
  const sbtCount = await db.get('SELECT CAST(COUNT(*) AS INTEGER) as count FROM sys_user WHERE sbt_badge_unlocked = 1');
  res.json({ code: 200, data: { totalOrders: totalOrders.count, gmv: totalOrders.gmv, burnedCount: burnedCount.count, sbtCount: sbtCount.count, wsOnline: wss.clients.size, contractAddress: CONTRACT_ADDRESS } });
}));

app.get('/api/v1/admin/ops', adminMiddleware, handleAsync(async (req, res) => {
  const ops = await getOpsSnapshot(db, {
    chainGateway,
    wss,
    redisDeployment,
    startedAt,
    timestampColumn,
    utcTimestamp
  });
  res.json({ code: 200, data: ops });
}));

app.post('/api/v1/admin/orders/:orderNo/resolve-review', adminMiddleware, handleAsync(async (req, res) => {
  const updated = await transaction((connection) => resolvePaymentReview(
    connection,
    req.params.orderNo,
    req.body || {},
    { lockOrder, notifyFollowers }
  ));
  if (updated.status === 'QUEUED_FOR_MINT') (redisDeployment || mintQueue).kick();
  res.json({ code: 200, msg: '人工对账处理已完成', data: { order: orderPaymentData(updated) } });
}));

app.get('/api/v1/admin/audit-logs', adminMiddleware, handleAsync(async (req, res) => {
  const limit = Number(req.query.limit) || 50;
  res.json({ code: 200, data: { logs: await listAuditLogs(db, timestampColumn, utcTimestamp, limit) } });
}));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  logger.error('api_error', { requestId: req.requestId, path: req.path, status, msg: err.message });
  res.status(status).json({ code: status, msg: status === 500 ? '服务暂不可用' : err.message });
});

async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('shutdown_start', { signal });
  const timer = setTimeout(() => {
    logger.error('shutdown_timeout', { signal });
    process.exit(1);
  }, 10_000);
  timer.unref();
  try {
    const serverClosed = new Promise((resolve) => server.close(resolve));
    for (const client of wss.clients) {
      try { client.close(1001, 'Server shutting down'); } catch {}
    }
    wss.close();
    server.closeIdleConnections?.();
    await serverClosed;
    await closeDB();
    clearTimeout(timer);
    logger.info('shutdown_complete', { signal });
    process.exit(0);
  } catch (err) {
    logger.error('shutdown_error', { signal, msg: err.message });
    process.exit(1);
  }
}

if (require.main === module) {
  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
  initDB().then(() => {
    const PORT = process.env.PORT || 3000;
    server.listen(PORT, () => logger.info('server_started', { port: Number(PORT), version: '4.6.0' }));
  }).catch((err) => {
    logger.error('server_start_failed', { msg: err.message });
    process.exitCode = 1;
  });
}

module.exports = { app, server, initDB, closeDB, evaluateAlbumAndBadge, signJwt };
