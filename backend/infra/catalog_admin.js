const { CommerceError } = require('./commerce_providers');

const RARITY_PALETTES = {
  BOX: ['#4c1d95', '#1e1b4b', '#f59e0b', 'BOX', 'linear-gradient(135deg, #311042, #1e1b4b)', '{"geometry":"dodecahedron","color":"#a855f7","wireframe":"#fbbf24","metalness":0.85}'],
  SSR: ['#92400e', '#451a03', '#fbbf24', 'SSR', 'linear-gradient(135deg, #78350f, #451a03)', '{"geometry":"torusKnot","color":"#fbbf24","wireframe":"#ffffff","metalness":0.95}'],
  SR: ['#6b21a8', '#3b0764', '#e879f9', 'SR', 'linear-gradient(135deg, #581c87, #3b0764)', '{"geometry":"icosahedron","color":"#e879f9","wireframe":"#38bdf8","metalness":0.8}'],
  N: ['#155e75', '#0f172a', '#38bdf8', 'N', 'linear-gradient(135deg, #164e63, #0f172a)', '{"geometry":"octahedron","color":"#38bdf8","wireframe":"#94a3b8","metalness":0.7}'],
  UR: ['#991b1b', '#450a0a', '#facc15', 'UR', 'linear-gradient(135deg, #7f1d1d, #450a0a)', '{"geometry":"torusKnotDragon","color":"#ef4444","wireframe":"#facc15","metalness":1.0}'],
};

const DEFAULT_RECIPES = [
  [3, [{ spuId: 4, count: 3 }]],
  [5, [{ spuId: 4, count: 2 }, { spuId: 3, count: 1 }]],
];

async function initializeCatalogAdmin(db) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS synthesis_recipe (
      target_spu_id INTEGER PRIMARY KEY,
      materials_json TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      updated_at BIGINT NOT NULL
    );
  `);

  const existing = await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS count FROM synthesis_recipe');
  if (existing.count === 0) {
    const now = Date.now();
    for (const [targetSpuId, materials] of DEFAULT_RECIPES) {
      await db.run(
        'INSERT INTO synthesis_recipe (target_spu_id, materials_json, active, updated_at) VALUES (?, ?, 1, ?)',
        [targetSpuId, JSON.stringify(materials), now]
      );
    }
  }
}

async function loadRecipesMap(db) {
  const rows = await db.all('SELECT target_spu_id, materials_json FROM synthesis_recipe WHERE active = 1 ORDER BY target_spu_id ASC');
  const map = {};
  for (const row of rows) {
    try {
      map[row.target_spu_id] = JSON.parse(row.materials_json);
    } catch {
      map[row.target_spu_id] = [];
    }
  }
  return map;
}

async function getActiveRecipe(db, targetSpuId) {
  if (!Number.isSafeInteger(targetSpuId) || targetSpuId < 1) return null;
  const row = await db.get('SELECT materials_json FROM synthesis_recipe WHERE target_spu_id = ? AND active = 1', [targetSpuId]);
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.materials_json);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function isSafeArtUrl(url) {
  return url.startsWith('/assets/') || url.startsWith('https://') || url.startsWith('data:image/svg+xml');
}

async function createSpu(db, payload, makeSvgArt) {
  const title = String(payload?.title ?? '').trim();
  const series = String(payload?.series ?? '丝路幻境新季').trim() || '丝路幻境新季';
  const issuer = String(payload?.issuer ?? '敦煌数字文创实验室').trim() || '敦煌数字文创实验室';
  const rarity = String(payload?.rarity ?? 'N').trim().toUpperCase();
  const type = payload?.type === undefined ? (rarity === 'BOX' ? 2 : 1) : Number(payload.type);
  const totalSupply = Number(payload?.totalSupply);
  const price = Number(payload?.price);
  const releaseState = String(payload?.releaseState ?? 'PREVIEW').trim().toUpperCase();
  const description = String(payload?.description ?? `${series}限定链上数字藏品。`).trim();
  const empowerment = String(payload?.empowerment ?? '').trim();
  const customArt = payload?.artUrl !== undefined && payload?.artUrl !== null ? String(payload.artUrl).trim() : '';

  if (title.length < 2 || title.length > 40) throw new CommerceError(400, '藏品标题需为 2 至 40 个字符');
  if (series.length > 30 || issuer.length > 30) throw new CommerceError(400, '系列或发行方名称过长');
  if (![1, 2].includes(type)) throw new CommerceError(400, '藏品类型必须为 1（藏品）或 2（盲盒）');
  if (!['BOX', 'N', 'SR', 'SSR', 'UR'].includes(rarity)) throw new CommerceError(400, '稀有度必须为 BOX / N / SR / SSR / UR');
  if (!Number.isSafeInteger(totalSupply) || totalSupply < 1 || totalSupply > 100000) {
    throw new CommerceError(400, '发行总量须为 1 至 100000 的整数');
  }
  if (!Number.isFinite(price) || price < 0 || (price > 0 && price < 0.01) || price > 99999) {
    throw new CommerceError(400, '发售价格无效（非卖品填 0，付费藏品须 ≥ 0.01 元）');
  }
  if (!['PREVIEW', 'LIVE'].includes(releaseState)) throw new CommerceError(400, '发售状态无效');
  if (description.length > 300 || empowerment.length > 200) throw new CommerceError(400, '简介或权益说明过长');
  if (customArt && !isSafeArtUrl(customArt)) {
    throw new CommerceError(400, '图片地址仅支持 /assets/、https:// 或 SVG Data URI');
  }

  const palette = RARITY_PALETTES[rarity] || RARITY_PALETTES.N;
  const artUrl = customArt || makeSvgArt(palette[0], palette[1], palette[2], palette[3]);
  const normalizedPrice = Math.round(price * 100) / 100;

  return db.get(`
    INSERT INTO nft_spu (
      title, series, issuer, type, rarity, total_supply, available_stock, price,
      bg_color, art_url, model_3d_config, description, empowerment, release_state, held_stock, last_serial
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
    RETURNING *
  `, [
    title, series, issuer, type, rarity, totalSupply, totalSupply, normalizedPrice,
    palette[4], artUrl, palette[5], description, empowerment, releaseState,
  ]);
}

async function upsertRecipe(db, payload) {
  const targetSpuId = Number(payload?.targetSpuId);
  const active = payload?.active === undefined ? true : Boolean(payload.active);
  const materials = payload?.materials;

  if (!Number.isSafeInteger(targetSpuId) || targetSpuId < 1) throw new CommerceError(400, '目标藏品编号无效');
  const targetSpu = await db.get('SELECT id FROM nft_spu WHERE id = ?', [targetSpuId]);
  if (!targetSpu) throw new CommerceError(404, '目标藏品不存在');

  if (!Array.isArray(materials) || materials.length < 1 || materials.length > 5) {
    throw new CommerceError(400, '合成配方需包含 1 至 5 种材料');
  }

  const seen = new Set();
  const normalized = [];
  let totalCount = 0;
  for (const entry of materials) {
    const spuId = Number(entry?.spuId);
    const count = Number(entry?.count);
    if (!Number.isSafeInteger(spuId) || spuId < 1 || spuId === targetSpuId || seen.has(spuId)) {
      throw new CommerceError(400, '配方材料藏品无效、重复或包含目标自身');
    }
    if (!Number.isSafeInteger(count) || count < 1 || count > 10) {
      throw new CommerceError(400, '单项材料需求数量须为 1 至 10 的整数');
    }
    const materialSpu = await db.get('SELECT id FROM nft_spu WHERE id = ?', [spuId]);
    if (!materialSpu) throw new CommerceError(404, `材料藏品 #${spuId} 不存在`);
    seen.add(spuId);
    totalCount += count;
    normalized.push({ spuId, count });
  }
  if (totalCount > 10) throw new CommerceError(400, '单次合成消耗材料总数不能超过 10 件');

  await db.run(`
    INSERT INTO synthesis_recipe (target_spu_id, materials_json, active, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (target_spu_id) DO UPDATE SET
      materials_json = excluded.materials_json,
      active = excluded.active,
      updated_at = excluded.updated_at
  `, [targetSpuId, JSON.stringify(normalized), active ? 1 : 0, Date.now()]);

  return { targetSpuId, materials: normalized, active };
}

module.exports = {
  initializeCatalogAdmin,
  loadRecipesMap,
  getActiveRecipe,
  createSpu,
  upsertRecipe,
};
