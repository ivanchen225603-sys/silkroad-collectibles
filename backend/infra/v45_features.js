const crypto = require('node:crypto');
const { CommerceError } = require('./commerce_providers');

function maskWallet(addr) {
  if (!addr || addr === '0x0000000000000000000000000000000000000000') return '0x0000…0000';
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

function generateClaimCode() {
  return 'SRB-' + crypto.randomBytes(4).toString('hex').toUpperCase();
}

function lockClause(db) {
  return db.dialect === 'postgres' ? ' FOR UPDATE' : '';
}

function formatBenefitRow(row) {
  return {
    assetId: row.asset_id,
    spuId: row.spu_id,
    serialNo: row.serial_no,
    spuTitle: row.spu_title,
    rarity: row.rarity,
    benefitTitle: row.benefit_title,
    claimCode: row.claim_code,
    status: row.status,
    claimedAt: Number(row.claimed_at),
    redeemedAt: row.redeemed_at === null ? null : Number(row.redeemed_at),
  };
}

function formatCampaignRow(row) {
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    spuId: row.spu_id,
    spuTitle: row.spu_title,
    maxClaims: Number(row.max_claims),
    claimedCount: Number(row.claimed_count),
    active: Boolean(row.active),
    createdAt: Number(row.created_at),
  };
}

async function initializeV45(db, identity) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS asset_benefit (
      asset_id INTEGER PRIMARY KEY,
      spu_id INTEGER NOT NULL,
      holder_user_id INTEGER NOT NULL,
      benefit_title TEXT NOT NULL,
      claim_code TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'CLAIMED',
      claimed_at BIGINT NOT NULL,
      redeemed_at BIGINT
    );
    CREATE INDEX IF NOT EXISTS asset_benefit_holder ON asset_benefit (holder_user_id, claimed_at DESC);
    CREATE TABLE IF NOT EXISTS airdrop_campaign (
      id ${identity},
      code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      spu_id INTEGER NOT NULL,
      max_claims INTEGER NOT NULL,
      claimed_count INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS airdrop_claim (
      campaign_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      asset_id INTEGER NOT NULL,
      claimed_at BIGINT NOT NULL,
      PRIMARY KEY (campaign_id, user_id)
    );
  `);

  const existing = await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS count FROM airdrop_campaign');
  if (existing.count === 0) {
    await db.run(
      `INSERT INTO airdrop_campaign (code, title, spu_id, max_claims, claimed_count, active, created_at)
       VALUES (?, ?, ?, ?, 0, 1, ?)`,
      ['DUNHUANG2026', '丝路敦煌展馆纪念空投', 4, 100, Date.now()]
    );
  }
}

async function transferBenefitHolder(db, assetId, newUserId) {
  const existing = await db.get('SELECT asset_id, status FROM asset_benefit WHERE asset_id = ?', [assetId]);
  if (!existing || existing.status !== 'CLAIMED') return;
  await db.run(
    'UPDATE asset_benefit SET holder_user_id = ?, claim_code = ? WHERE asset_id = ? AND status = ?',
    [newUserId, generateClaimCode(), assetId, 'CLAIMED']
  );
}

async function listUserBenefits(db, userId) {
  const rows = await db.all(`
    SELECT b.asset_id, b.spu_id, b.benefit_title, b.claim_code, b.status, b.claimed_at, b.redeemed_at,
      a.serial_no, a.status AS asset_status, s.title AS spu_title, s.rarity
    FROM asset_benefit b
    JOIN user_asset a ON a.id = b.asset_id
    JOIN nft_spu s ON s.id = b.spu_id
    WHERE b.holder_user_id = ? AND a.user_id = ? AND a.status = 'NORMAL'
    ORDER BY b.claimed_at DESC, b.asset_id DESC
  `, [userId, userId]);
  return rows.map(formatBenefitRow);
}

async function readBenefitByAsset(db, assetId) {
  const row = await db.get(`
    SELECT b.asset_id, b.spu_id, b.benefit_title, b.claim_code, b.status, b.claimed_at, b.redeemed_at,
      a.serial_no, s.title AS spu_title, s.rarity
    FROM asset_benefit b
    JOIN user_asset a ON a.id = b.asset_id
    JOIN nft_spu s ON s.id = b.spu_id
    WHERE b.asset_id = ?
  `, [assetId]);
  return row ? formatBenefitRow(row) : null;
}

async function claimAssetBenefit(db, userId, assetId) {
  const asset = await db.get(
    `SELECT a.*, s.title AS spu_title, s.rarity, s.empowerment
     FROM user_asset a JOIN nft_spu s ON s.id = a.spu_id
     WHERE a.id = ? AND a.user_id = ? AND a.status = 'NORMAL'`,
    [assetId, userId]
  );
  if (!asset) throw new CommerceError(400, '仅支持为本人持有的已开启藏品领取权益');
  if (!asset.empowerment) throw new CommerceError(400, '该藏品暂无可领取的实体权益');

  const existing = await db.get('SELECT * FROM asset_benefit WHERE asset_id = ?' + lockClause(db), [assetId]);
  if (existing) {
    if (existing.status === 'REDEEMED') {
      if (existing.holder_user_id === userId) return readBenefitByAsset(db, assetId);
      throw new CommerceError(409, '该藏品的线下权益已被核销，不可重复领取');
    }
    if (existing.holder_user_id !== userId) {
      await db.run(
        'UPDATE asset_benefit SET holder_user_id = ?, claim_code = ? WHERE asset_id = ?',
        [userId, generateClaimCode(), assetId]
      );
    }
    return readBenefitByAsset(db, assetId);
  }

  await db.run(
    `INSERT INTO asset_benefit (asset_id, spu_id, holder_user_id, benefit_title, claim_code, status, claimed_at)
     VALUES (?, ?, ?, ?, ?, 'CLAIMED', ?)`,
    [assetId, asset.spu_id, userId, asset.empowerment, generateClaimCode(), Date.now()]
  );
  return readBenefitByAsset(db, assetId);
}

async function redeemBenefitCode(db, rawCode, writeMessage) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code || code.length > 32) throw new CommerceError(400, '请输入有效的权益核销码');

  const row = await db.get('SELECT * FROM asset_benefit WHERE claim_code = ?' + lockClause(db), [code]);
  if (!row) throw new CommerceError(404, '核销码不存在');
  if (row.status === 'REDEEMED') throw new CommerceError(409, '该权益核销码已使用');

  const now = Date.now();
  await db.run(
    "UPDATE asset_benefit SET status = 'REDEEMED', redeemed_at = ? WHERE asset_id = ? AND status = 'CLAIMED'",
    [now, row.asset_id]
  );
  await writeMessage(db, {
    userId: row.holder_user_id,
    kind: 'BENEFIT_REDEEMED',
    key: `benefit:${row.asset_id}`,
    target: String(row.asset_id),
    spuId: row.spu_id,
  });
  return readBenefitByAsset(db, row.asset_id);
}

async function lookupExplorer(db, rawQuery, contractAddress, timestampColumn, utcTimestamp) {
  const q = String(rawQuery || '').trim();
  const createdAt = timestampColumn(db.dialect, 'l.created_at');
  const mapLedger = (row) => ({
    txHash: row.tx_hash,
    action: row.action,
    blockHeight: Number(row.block_height || 0),
    detail: row.detail,
    createdAt: utcTimestamp(row.created_at),
    fromMasked: maskWallet(row.from_addr),
    toMasked: maskWallet(row.to_addr),
    spuId: row.spu_id ?? null,
    spuTitle: row.spu_title ?? null,
    rarity: row.rarity ?? undefined,
    series: row.series ?? undefined,
    issuer: row.issuer ?? undefined,
    serialNo: row.serial_no ?? null,
  });

  if (!q) {
    const rows = await db.all(`
      SELECT l.tx_hash, l.action, l.from_addr, l.to_addr, l.detail, l.block_height, l.spu_id, ${createdAt},
        s.title AS spu_title, s.rarity, s.series, s.issuer, a.serial_no
      FROM chain_ledger l
      LEFT JOIN nft_spu s ON s.id = l.spu_id
      LEFT JOIN user_asset a ON a.id = l.asset_id
      ORDER BY l.id DESC LIMIT 20
    `);
    return { mode: 'recent', contractAddress, recent: rows.map(mapLedger) };
  }

  if (/^0x[0-9a-fA-F]{8,66}$/.test(q)) {
    const exact = q.length === 66;
    const rows = await db.all(`
      SELECT l.tx_hash, l.action, l.from_addr, l.to_addr, l.detail, l.block_height, l.spu_id, ${createdAt},
        s.title AS spu_title, s.rarity, s.series, s.issuer, a.serial_no
      FROM chain_ledger l
      LEFT JOIN nft_spu s ON s.id = l.spu_id
      LEFT JOIN user_asset a ON a.id = l.asset_id
      WHERE ${exact ? 'LOWER(l.tx_hash) = LOWER(?)' : 'LOWER(l.tx_hash) LIKE LOWER(?)'}
      ORDER BY l.id DESC LIMIT 10
    `, [exact ? q : `${q}%`]);
    return { mode: 'tx', verified: rows.length > 0, contractAddress, records: rows.map(mapLedger) };
  }

  const spuSerial = /^(\d+)\s*[:#-]\s*#?(\d+)$/.exec(q);
  const pureSerial = /^#?(\d+)$/.exec(q);
  let assetRows = [];
  if (spuSerial) {
    assetRows = await db.all(`
      SELECT a.id AS asset_id, a.serial_no, a.status, a.tx_hash, a.block_height,
        u.real_name AS holder_name, u.wallet_address AS holder_wallet,
        s.id AS spu_id, s.title, s.series, s.issuer, s.rarity, s.total_supply, s.empowerment
      FROM user_asset a
      JOIN nft_spu s ON s.id = a.spu_id
      JOIN sys_user u ON u.id = a.user_id
      WHERE a.spu_id = ? AND a.serial_no = ?
      ORDER BY a.id DESC LIMIT 10
    `, [Number(spuSerial[1]), Number(spuSerial[2])]);
  } else if (pureSerial) {
    assetRows = await db.all(`
      SELECT a.id AS asset_id, a.serial_no, a.status, a.tx_hash, a.block_height,
        u.real_name AS holder_name, u.wallet_address AS holder_wallet,
        s.id AS spu_id, s.title, s.series, s.issuer, s.rarity, s.total_supply, s.empowerment
      FROM user_asset a
      JOIN nft_spu s ON s.id = a.spu_id
      JOIN sys_user u ON u.id = a.user_id
      WHERE a.serial_no = ?
      ORDER BY a.id DESC LIMIT 10
    `, [Number(pureSerial[1])]);
  } else {
    assetRows = await db.all(`
      SELECT a.id AS asset_id, a.serial_no, a.status, a.tx_hash, a.block_height,
        u.real_name AS holder_name, u.wallet_address AS holder_wallet,
        s.id AS spu_id, s.title, s.series, s.issuer, s.rarity, s.total_supply, s.empowerment
      FROM user_asset a
      JOIN nft_spu s ON s.id = a.spu_id
      JOIN sys_user u ON u.id = a.user_id
      WHERE LOWER(s.title) LIKE LOWER(?)
      ORDER BY a.id DESC LIMIT 10
    `, [`%${q}%`]);
  }

  const matches = [];
  for (const row of assetRows) {
    const historyRows = await db.all(`
      SELECT l.tx_hash, l.action, l.from_addr, l.to_addr, l.detail, l.block_height, l.spu_id, ${createdAt},
        s.title AS spu_title, s.rarity, s.series, s.issuer, a.serial_no
      FROM chain_ledger l
      LEFT JOIN nft_spu s ON s.id = l.spu_id
      LEFT JOIN user_asset a ON a.id = l.asset_id
      WHERE l.asset_id = ? OR (l.tx_hash = ? AND l.tx_hash IS NOT NULL AND l.tx_hash <> '')
      ORDER BY l.id DESC LIMIT 10
    `, [row.asset_id, row.tx_hash || '']);
    matches.push({
      assetId: row.asset_id,
      serialNo: row.serial_no,
      status: row.status,
      txHash: row.tx_hash,
      blockHeight: row.block_height,
      holderName: row.holder_name || '数字藏家',
      holderWalletMasked: maskWallet(row.holder_wallet),
      spu: {
        id: row.spu_id,
        title: row.title,
        series: row.series,
        issuer: row.issuer,
        rarity: row.rarity,
        total_supply: row.total_supply,
        empowerment: row.empowerment,
      },
      history: historyRows.map(mapLedger),
    });
  }

  return { mode: 'asset', verified: matches.length > 0, contractAddress, matches };
}

async function listCampaigns(db) {
  const rows = await db.all(`
    SELECT c.*, s.title AS spu_title
    FROM airdrop_campaign c
    JOIN nft_spu s ON s.id = c.spu_id
    ORDER BY c.id DESC
  `);
  return rows.map(formatCampaignRow);
}

async function createCampaign(db, payload) {
  const code = String(payload?.code || '').trim().toUpperCase();
  const title = String(payload?.title || '').trim();
  const spuId = Number(payload?.spuId);
  const maxClaims = Number(payload?.maxClaims);

  if (!/^[A-Z0-9_-]{3,32}$/.test(code)) throw new CommerceError(400, '活动口令需为 3 至 32 位字母、数字、下划线或连字符');
  if (!title || title.length > 40) throw new CommerceError(400, '活动标题需为 1 至 40 个字符');
  if (!Number.isSafeInteger(spuId) || spuId < 1) throw new CommerceError(400, '藏品编号无效');
  if (!Number.isSafeInteger(maxClaims) || maxClaims < 1 || maxClaims > 100000) {
    throw new CommerceError(400, '发放上限需为 1 至 100000 的整数');
  }

  const spu = await db.get('SELECT id, title FROM nft_spu WHERE id = ?', [spuId]);
  if (!spu) throw new CommerceError(404, '目标藏品不存在');

  const duplicate = await db.get('SELECT id FROM airdrop_campaign WHERE code = ?', [code]);
  if (duplicate) throw new CommerceError(409, '该活动口令已存在');

  const inserted = await db.get(
    `INSERT INTO airdrop_campaign (code, title, spu_id, max_claims, claimed_count, active, created_at)
     VALUES (?, ?, ?, ?, 0, 1, ?) RETURNING *`,
    [code, title, spuId, maxClaims, Date.now()]
  );
  return formatCampaignRow({ ...inserted, spu_title: spu.title });
}

async function toggleCampaign(db, id) {
  if (!Number.isSafeInteger(id) || id < 1) throw new CommerceError(400, '活动编号无效');
  const existing = await db.get('SELECT * FROM airdrop_campaign WHERE id = ?', [id]);
  if (!existing) throw new CommerceError(404, '空投活动不存在');
  const next = existing.active ? 0 : 1;
  await db.run('UPDATE airdrop_campaign SET active = ? WHERE id = ?', [next, id]);
  const updated = await db.get(
    `SELECT c.*, s.title AS spu_title FROM airdrop_campaign c JOIN nft_spu s ON s.id = c.spu_id WHERE c.id = ?`,
    [id]
  );
  return formatCampaignRow(updated);
}

module.exports = {
  initializeV45,
  transferBenefitHolder,
  listUserBenefits,
  claimAssetBenefit,
  redeemBenefitCode,
  lookupExplorer,
  listCampaigns,
  createCampaign,
  toggleCampaign,
};
