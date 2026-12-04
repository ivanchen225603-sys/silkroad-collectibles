const { randomUUID } = require('node:crypto');
const { CommerceError } = require('./commerce_providers');

async function initializeInbox(db, identity) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS user_message (
      id ${identity}, user_id INTEGER NOT NULL, kind TEXT NOT NULL, event_key TEXT NOT NULL,
      target TEXT NOT NULL, spu_id INTEGER, proof_hash TEXT, created_at BIGINT NOT NULL, read_at BIGINT,
      UNIQUE (user_id, event_key)
    );
    CREATE INDEX IF NOT EXISTS user_message_history ON user_message (user_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS user_message_unread ON user_message (user_id) WHERE read_at IS NULL;
    CREATE TABLE IF NOT EXISTS product_follow (
      user_id INTEGER NOT NULL, spu_id INTEGER NOT NULL, PRIMARY KEY (user_id, spu_id)
    );
    CREATE INDEX IF NOT EXISTS product_follow_spu ON product_follow (spu_id, user_id);
    CREATE TABLE IF NOT EXISTS app_migration (name TEXT PRIMARY KEY);
  `);
  const marker = await db.run("INSERT INTO app_migration (name) VALUES ('v44-message-history') ON CONFLICT DO NOTHING");
  if (!marker.changes) return;
  const millis = column => db.dialect === 'postgres'
    ? `CAST(EXTRACT(EPOCH FROM (${column} AT TIME ZONE current_setting('TIMEZONE'))) * 1000 AS BIGINT)`
    : `CAST(strftime('%s', ${column}) AS BIGINT) * 1000`;
  await db.exec(`
    INSERT INTO user_message (user_id, kind, event_key, target, spu_id, created_at)
    SELECT o.user_id, 'ORDER_RECEIVED', 'order:' || o.order_no, o.order_no, o.spu_id,
      COALESCE(${millis('l.created_at')}, ${millis('o.created_at')}, 0)
    FROM trade_order o LEFT JOIN chain_ledger l ON l.tx_hash = o.tx_hash AND l.action = 'MINT'
    WHERE o.status = 'COMPLETED'
    ON CONFLICT DO NOTHING;
    INSERT INTO user_message (user_id, kind, event_key, target, spu_id, proof_hash, created_at)
    SELECT record_recipient_id, 'TRANSFER_RECEIVED', 'transfer:' || tx_hash || ':' || asset_id,
      CAST(asset_id AS TEXT), spu_id, tx_hash, COALESCE(${millis('created_at')}, 0)
    FROM chain_ledger WHERE action = 'TRANSFER' AND record_recipient_id IS NOT NULL AND asset_id IS NOT NULL
    ON CONFLICT DO NOTHING;
    INSERT INTO user_message (user_id, kind, event_key, target, proof_hash, created_at)
    SELECT u.id, 'BADGE_UNLOCKED', 'badge:101', '101', u.sbt_tx_hash,
      COALESCE(${millis('l.created_at')}, ${millis('u.created_at')}, 0)
    FROM sys_user u LEFT JOIN chain_ledger l ON l.tx_hash = u.sbt_tx_hash AND l.action = 'SBT_BADGE'
    WHERE u.sbt_badge_unlocked = 1
    ON CONFLICT DO NOTHING;
  `);
}

function writeMessage(db, { userId, kind, key, target, spuId = null, proofHash = null }) {
  return db.run(`INSERT INTO user_message (user_id, kind, event_key, target, spu_id, proof_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
  [userId, kind, key, String(target), spuId, proofHash, Date.now()]);
}

function notifyFollowers(db, spuId, kind) {
  return db.run(`INSERT INTO user_message (user_id, kind, event_key, target, spu_id, created_at)
    SELECT user_id, ?, ?, ?, spu_id, ? FROM product_follow WHERE spu_id = ?`,
  [kind, randomUUID(), String(spuId), Date.now(), spuId]);
}

async function inboxSummary(db, userId) {
  const [{ count }, follows] = await Promise.all([
    db.get('SELECT CAST(COUNT(*) AS INTEGER) AS count FROM user_message WHERE user_id = ? AND read_at IS NULL', [userId]),
    db.all('SELECT spu_id FROM product_follow WHERE user_id = ? ORDER BY spu_id', [userId]),
  ]);
  return { unreadCount: count, followedSpuIds: follows.map(row => row.spu_id) };
}

async function messageHistory(db, userId, beforeId) {
  const pageSize = 30;
  const { throughId } = await db.get('SELECT COALESCE(MAX(id), 0) AS "throughId" FROM user_message WHERE user_id = ?', [userId]);
  let before = '';
  const parameters = [userId, throughId];
  if (beforeId) {
    const anchor = await db.get('SELECT id, created_at FROM user_message WHERE id = ? AND user_id = ?', [beforeId, userId]);
    if (!anchor) throw new CommerceError(404, '消息不存在');
    before = 'AND (created_at < ? OR (created_at = ? AND id < ?))';
    parameters.push(anchor.created_at, anchor.created_at, anchor.id);
  }
  const rows = await db.all(`SELECT id, kind, target, spu_id, proof_hash, created_at, read_at
    FROM user_message WHERE user_id = ? AND id <= ? ${before} ORDER BY created_at DESC, id DESC LIMIT ?`, [...parameters, pageSize + 1]);
  const messages = rows.slice(0, pageSize).map(row => ({
    id: row.id, kind: row.kind, target: row.target, spuId: row.spu_id,
    proofHash: row.proof_hash, createdAt: Number(row.created_at), readAt: row.read_at === null ? null : Number(row.read_at),
  }));
  return { messages, nextBeforeId: rows.length > pageSize ? messages.at(-1).id : null, throughId };
}

function lockProduct(db, id) {
  const lock = db.dialect === 'postgres' ? ' FOR UPDATE' : '';
  return db.get('SELECT * FROM nft_spu WHERE id = ?' + lock, [id]);
}

async function setFollow(db, userId, spuId, follow) {
  if (!await lockProduct(db, spuId)) throw new CommerceError(404, '藏品不存在');
  if (follow) {
    await db.run('INSERT INTO product_follow (user_id, spu_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [userId, spuId]);
  } else {
    await db.run('DELETE FROM product_follow WHERE user_id = ? AND spu_id = ?', [userId, spuId]);
  }
}

async function changeRelease(db, spuId, action, heldStock) {
  const product = await lockProduct(db, spuId);
  if (!product) throw new CommerceError(404, '藏品不存在');
  if (action === 'PREVIEW' || action === 'PUBLISH') {
    const next = action === 'PREVIEW' ? 'PREVIEW' : 'LIVE';
    if (next === product.release_state) return product;
    const updated = await db.get('UPDATE nft_spu SET release_state = ? WHERE id = ? RETURNING *', [next, spuId]);
    if (next === 'LIVE') await notifyFollowers(db, spuId, 'PRODUCT_LAUNCHED');
    return updated;
  }
  const balance = product.available_stock + product.held_stock;
  if (heldStock > balance) throw new CommerceError(409, '预留库存不能超过当前可分配库存');
  if (heldStock === product.held_stock) return product;
  const updated = await db.get('UPDATE nft_spu SET available_stock = ?, held_stock = ? WHERE id = ? RETURNING *',
    [balance - heldStock, heldStock, spuId]);
  if (heldStock < product.held_stock && product.release_state === 'LIVE') {
    await notifyFollowers(db, spuId, 'PRODUCT_RESTOCKED');
  }
  return updated;
}

module.exports = { initializeInbox, writeMessage, notifyFollowers, inboxSummary, messageHistory, lockProduct, setFollow, changeRelease };
