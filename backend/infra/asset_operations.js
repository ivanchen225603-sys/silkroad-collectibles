const { randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

function initializeAssetOperations(db, identity) {
  return db.exec(`
    CREATE TABLE IF NOT EXISTS asset_operation (
      id ${identity}, operation_id TEXT NOT NULL UNIQUE, chain_ref TEXT NOT NULL, kind TEXT NOT NULL,
      user_id INTEGER NOT NULL, request_key TEXT, fingerprint TEXT NOT NULL, source_asset_id INTEGER, target_spu_id INTEGER NOT NULL,
      snapshot TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'PENDING', claim TEXT, retry_at BIGINT NOT NULL,
      raw_tx TEXT, tx_hash TEXT, tx_nonce BIGINT, result TEXT,
      UNIQUE (user_id, kind, request_key)
    );
    CREATE INDEX IF NOT EXISTS asset_operation_pending ON asset_operation (chain_ref, retry_at, id) WHERE state = 'PENDING';
    CREATE INDEX IF NOT EXISTS asset_operation_transfer ON asset_operation (source_asset_id, id DESC);
    CREATE TABLE IF NOT EXISTS asset_operation_input (asset_id INTEGER PRIMARY KEY, operation_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS asset_operation_inputs ON asset_operation_input (operation_id);
  `);
}

const clock = db => db.dialect === 'postgres' ? 'CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT)'
  : "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";

class AssetOperations {
  constructor({ db, transaction, submit, gateway, chainRef, apply, afterApplied, leaseMs = 30000 }) {
    Object.assign(this, { db, transaction, submit, gateway, chainRef, apply, afterApplied, leaseMs });
  }

  async reserve(db, { userId, kind, key, fingerprint, sourceAssetId, snapshot, inputs, claim }) {
    const operationId = '0x' + randomBytes(32).toString('hex');
    const operation = await db.get(`INSERT INTO asset_operation
      (operation_id, chain_ref, kind, user_id, request_key, fingerprint, source_asset_id, target_spu_id, snapshot, claim, retry_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${clock(db)} + ?) RETURNING *`,
    [operationId, this.chainRef, kind, userId, key, fingerprint, sourceAssetId ?? null, snapshot.spuId, JSON.stringify(snapshot), claim, this.leaseMs]);
    for (const assetId of inputs) {
      await db.run('INSERT INTO asset_operation_input (asset_id, operation_id) VALUES (?, ?)', [assetId, operationId]);
    }
    return operation;
  }

  start() {
    this.timer = setInterval(() => this.kick(), 500);
    this.timer.unref();
    this.kick();
  }

  kick() {
    if (this.active) return;
    this.active = this.drain().catch(err => console.error('[AssetOperations]', err.code || err.message))
      .finally(() => { this.active = null; });
  }

  async stop() {
    clearInterval(this.timer);
    await this.active;
  }

  read(id) {
    return this.db.get('SELECT * FROM asset_operation WHERE id = ?', [id]);
  }

  claim(id, claim) {
    return this.transaction(db => db.get(`UPDATE asset_operation SET claim = ?, retry_at = ${clock(db)} + ?
      WHERE id = ? AND chain_ref = ? AND state = 'PENDING' AND retry_at <= ${clock(db)} RETURNING *`,
    [claim, this.leaseMs, id, this.chainRef]));
  }

  async drain() {
    const due = await this.db.all(`SELECT id FROM asset_operation WHERE state = 'PENDING' AND chain_ref = ?
      AND retry_at <= ${clock(this.db)} ORDER BY retry_at, id LIMIT 16`, [this.chainRef]);
    for (const { id } of due) {
      const operation = await this.claim(id, randomUUID());
      if (operation) await this.tryProcess(operation);
    }
  }

  async resolve(operation, claim) {
    if (operation.state !== 'PENDING') return operation;
    const owned = operation.claim === claim ? operation : await this.claim(operation.id, claim);
    const effects = owned && await this.tryProcess(owned);
    // A concurrent request can already be submitting this exact operation.
    // Workers keep reconciling even if the caller disconnects or stops polling.
    for (let attempt = 0; attempt < (owned ? 1 : 30); attempt++) {
      const latest = await this.read(operation.id);
      if (latest.state !== 'PENDING' || !latest.claim || owned) return { ...latest, badgeAwarded: effects?.badgeAwarded ?? false };
      await delay(100);
    }
    return this.read(operation.id);
  }

  async tryProcess(operation) {
    let finished = false;
    try {
      const snapshot = JSON.parse(operation.snapshot);
      const receipt = this.gateway.isLive ? await this.liveReceipt(operation, snapshot.payload)
        : await this.gateway.executeTx(operation.kind, { ...snapshot.payload, orderNo: operation.operation_id });
      if (receipt) {
        const applied = await this.transaction(async db => {
          // Match the current lease before applying any asset, stock or message changes.
          const owned = await db.get(`UPDATE asset_operation SET state = ? WHERE id = ?
            AND state = 'PENDING' AND claim = ? RETURNING id`,
          [receipt.reverted ? 'FAILED' : 'COMPLETED', operation.id, operation.claim]);
          if (!owned) return;
          const result = await this.apply(db, operation, snapshot, receipt);
          await db.run('DELETE FROM asset_operation_input WHERE operation_id = ?', [operation.operation_id]);
          await db.run('UPDATE asset_operation SET raw_tx = NULL, claim = NULL, tx_hash = ?, result = ? WHERE id = ?',
            [receipt.txHash, JSON.stringify(result), operation.id]);
          return true;
        });
        finished = true;
        if (applied && !receipt.reverted) return await this.afterApplied(operation, snapshot);
      }
    } catch (err) {
      // RPC errors can contain the signed transaction. Log only a safe error code.
      console.error('[AssetOperations]', operation.operation_id, err.code || err.name);
    } finally {
      if (!finished) await this.transaction(db => db.run(`UPDATE asset_operation SET claim = NULL, retry_at = ${clock(db)} + 1000
        WHERE id = ? AND state = 'PENDING' AND claim = ?`, [operation.id, operation.claim]));
    }
  }

  async liveReceipt(operation, payload) {
    if (operation.tx_hash) {
      const receipt = await this.gateway.assetReceipt(operation.operation_id, operation.tx_hash);
      if (receipt) return receipt;
    }
    const hash = operation.tx_hash ?? await this.submit(async db => {
      const current = await db.get('SELECT state, claim, tx_hash FROM asset_operation WHERE id = ?', [operation.id]);
      if (current.state !== 'PENDING' || current.claim !== operation.claim) return null;
      if (current.tx_hash) return current.tx_hash;
      const signed = await this.gateway.signAssetOperation(operation.kind, operation.operation_id, payload);
      const stored = await db.run(`UPDATE asset_operation SET raw_tx = ?, tx_hash = ?, tx_nonce = ?
        WHERE id = ? AND state = 'PENDING' AND claim = ?`, [signed.raw, signed.hash, signed.nonce, operation.id, operation.claim]);
      return stored.changes ? signed.hash : null;
    });
    if (!hash) return null;
    // The signed bytes and hash have committed before any node can broadcast.
    await this.submit(() => null);
    return this.gateway.assetReceipt(operation.operation_id, hash);
  }
}

module.exports = { AssetOperations, initializeAssetOperations };
