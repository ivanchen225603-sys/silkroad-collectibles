import { demoAdminKey, demoCampaignCode, demoCode, maskedPhone, phonePattern } from "./commerce";
import type {
  AirdropCampaign, ApiEnvelope, ApiRequest, Asset, AssetBenefit, AuditLogEntry, Catalog, ExplorerAssetMatch, ExplorerTxRecord,
  InboxMessage, ItemId, LedgerAction, MessageKind, Order, PendingAssetOp, RarityCode, RecordEntry, Spu, User,
} from "./commerce";

type DemoAccount = User & { token: string; assets: Asset[] };
type DemoOrder = Order & { serialNo: number; userId: number; createdAt?: string; dueToMint?: number; paymentTxId?: string };
type DemoBenefit = AssetBenefit & { holderUserId: number };
type DemoState = {
  catalog: Catalog;
  accounts: DemoAccount[];
  orders: DemoOrder[];
  records: (RecordEntry & { owner: number; recipient?: number })[];
  challenges: Record<string, { resendAt: number; expiresAt: number; attempts: number; consumed: boolean }>;
  orderKeys: Record<string, string>;
  openingResults: Record<number, { owner: number; data: unknown }>;
  synthesisKeys: Record<string, { fingerprint: string; data: unknown }>;
  transferKeys: Record<string, { fingerprint: string; data: unknown }>;
  serials: Record<ItemId, number>;
  nextAssetId: number;
  nextSpuId?: number;
  messages: (InboxMessage & { userId: number })[];
  follows: { userId: number; spuId: ItemId }[];
  benefits: DemoBenefit[];
  campaigns: AirdropCampaign[];
  campaignClaims: { campaignId: number; userId: number; assetId: number; claimedAt: number }[];
  auditLogs?: AuditLogEntry[];
  assetOperations?: PendingAssetOp[];
};

const storageKey = "silkroad-demo-commerce-v1";
const demoContractAddress = "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0";
const products: Omit<Spu, "release_state" | "held_stock">[] = [
  { id: 1, title: "赛博敦煌·创世盲盒", rarity: "BOX", price: 29.9, total_supply: 500, available_stock: 128,
    series: "丝路幻境第一季", issuer: "敦煌数字文创实验室",
    description: "内含赛博敦煌系列3D数字藏品，10%概率开出SSR九色神鹿，满5抽必出SR及以上！",
    empowerment: "开启必得3D链上确权藏品 + 图鉴点亮进度" },
  { id: 2, title: "九色神鹿·流光典藏", rarity: "SSR", price: 99, total_supply: 50, available_stock: 18,
    series: "丝路幻境第一季", issuer: "敦煌数字文创实验室",
    description: "敦煌壁画九色鹿3D数字重塑，配备物理级金属光影反射，享线下艺术馆终身免票。",
    empowerment: "线下艺术展VIP通行证 + 图鉴核心拼图" },
  { id: 3, title: "飞天乐伎·霓裳羽衣", rarity: "SR", price: 49, total_supply: 150, available_stock: 52,
    series: "丝路幻境第一季", issuer: "敦煌数字文创实验室",
    description: "反弹琵琶赛博3D光影版，可作为终极UR典藏卡的核心合成材料。",
    empowerment: "合成工坊核心材料 + 图鉴SR拼图" },
  { id: 4, title: "大漠驼铃·星辰行者", rarity: "N", price: 19.9, total_supply: 300, available_stock: 104,
    series: "丝路幻境第一季", issuer: "敦煌数字文创实验室",
    description: "基础款3D丝路晶石徽章，集齐3枚可在合成工坊熔铸为SR级飞天乐伎。",
    empowerment: "合成工坊基础通缩材料 + 丝路文化纪念卡" },
  { id: 5, title: "乾坤金龙·至尊图腾", rarity: "UR", price: 0, total_supply: 20, available_stock: 11,
    series: "创世合成限定", issuer: "丝路幻境元宇宙联盟",
    description: "【非卖品】全网限量20枚！消耗 2枚N卡 + 1枚SR卡 链上熔铸诞生，点亮图鉴终极格！",
    empowerment: "全平台最高荣誉图腾 + 实体典藏版画兑换权" },
];
const ok = (data: unknown, code = 200): ApiEnvelope => ({ code, data });
const fail = (code: number, msg: string): ApiEnvelope => ({ code, msg });

function demoWallet(phone: string) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < phone.length; i++) hash = Math.imul(hash ^ phone.charCodeAt(i), 0x01000193);
  const block = (hash >>> 0).toString(16).padStart(8, "0");
  return "0x" + block.repeat(5);
}

function maskWallet(addr?: string) {
  if (!addr) return "0x0000…0000";
  return addr.length > 12 ? addr.slice(0, 6) + "…" + addr.slice(-4) : addr;
}

function claimCode() {
  return "SRB-" + crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase();
}

const demoStartTime = Date.now();
function makeDemoSvgArt(rarity: RarityCode) {
  const palette: Record<RarityCode, [string, string, string]> = {
    BOX: ["#4c1d95", "#1e1b4b", "#f59e0b"],
    SSR: ["#92400e", "#451a03", "#fbbf24"],
    SR: ["#6b21a8", "#3b0764", "#e879f9"],
    N: ["#155e75", "#0f172a", "#38bdf8"],
    UR: ["#991b1b", "#450a0a", "#facc15"],
  };
  const [p, s, a] = palette[rarity] ?? palette.N;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><defs><linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${p}"/><stop offset="100%" stop-color="${s}"/></linearGradient></defs><rect width="200" height="200" rx="24" fill="url(#g)"/><circle cx="100" cy="100" r="56" fill="none" stroke="${a}" stroke-width="3"/><polygon points="100,42 152,100 100,158 48,100" fill="${a}" fill-opacity="0.72"/></svg>`;
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
}

function pushAudit(db: DemoState, eventType: string, detail: string, now = Date.now(), userId: number | null = null) {
  db.auditLogs ??= [];
  const nextId = (db.auditLogs[0]?.id ?? 0) + 1;
  db.auditLogs.unshift({ id: nextId, userId, eventType, detail, createdAt: new Date(now).toISOString() });
  if (db.auditLogs.length > 100) db.auditLogs.length = 100;
}

function newState(): DemoState {
  return {
    catalog: {
      spus: products.map(spu => ({ ...spu, release_state: "LIVE", held_stock: 0 })),
      pools: [
        { id: 1, box_spu_id: 1, reward_spu_id: 2, probability_bp: 1000 },
        { id: 2, box_spu_id: 1, reward_spu_id: 3, probability_bp: 3000 },
        { id: 3, box_spu_id: 1, reward_spu_id: 4, probability_bp: 6000 },
      ],
      recipes: { 3: [{ spuId: 4, count: 3 }], 5: [{ spuId: 4, count: 2 }, { spuId: 3, count: 1 }] },
    },
    accounts: [{ id: 1, phone: "13900000000", real_name: "数字藏家_0000", wallet_address: demoWallet("13900000000"),
      token: "", assets: [], pity_counter: 0, opened_box_count: 0, album_mask: 0, sbt_badge_unlocked: 0 }],
    orders: [], records: [], challenges: {}, orderKeys: {}, openingResults: {}, synthesisKeys: {}, transferKeys: {},
    serials: { 1: 86, 2: 86, 3: 86, 4: 86, 5: 86 }, nextAssetId: 87, nextSpuId: 6, messages: [], follows: [],
    benefits: [],
    campaigns: [{ id: 1, code: demoCampaignCode, title: "丝路敦煌展馆纪念空投", spuId: 4, spuTitle: "大漠驼铃·星辰行者",
      maxClaims: 100, claimedCount: 0, active: true, createdAt: Date.now() }],
    campaignClaims: [],
    auditLogs: [],
    assetOperations: [],
  };
}

function orderData({ orderNo, spuId, serialNo, status, amountMinor, expiresAt }: Order): Order {
  return { orderNo, spuId, serialNo, status, amountMinor, expiresAt };
}

function updateAlbum(db: DemoState, account: DemoAccount) {
  account.album_mask = account.assets.reduce((mask, asset) =>
    asset.status === "NORMAL" && asset.spu_id !== 1 ? mask | (1 << (asset.spu_id - 2)) : mask, 0);
  const badgeAwarded = account.album_mask === 15 && !account.sbt_badge_unlocked;
  if (badgeAwarded) {
    account.sbt_badge_unlocked = 1;
    account.sbt_tx_hash = demoHash();
    addMessage(db, account.id, "BADGE_UNLOCKED", "101", null, account.sbt_tx_hash);
  }
  return { albumMask: account.album_mask, badgeAwarded };
}

function demoHash() {
  return "0x" + crypto.randomUUID().replaceAll("-", "").repeat(2);
}

function addMessage(db: DemoState, userId: number, kind: MessageKind, target: string,
  spuId: ItemId | null, proofHash: string | null = null, createdAt = Date.now()) {
  db.messages.unshift({ id: (db.messages[0]?.id ?? 0) + 1, userId, kind, target, spuId, proofHash, createdAt, readAt: null });
}

function notifyFollowers(db: DemoState, product: Spu, kind: "PRODUCT_LAUNCHED" | "PRODUCT_RESTOCKED") {
  for (const { userId, spuId } of db.follows) {
    if (spuId === product.id) addMessage(db, userId, kind, String(spuId), spuId);
  }
}

function returnStock(db: DemoState, spuId: ItemId) {
  const product = db.catalog.spus.find(spu => spu.id === spuId)!;
  if (++product.available_stock === 1 && product.release_state === "LIVE") notifyFollowers(db, product, "PRODUCT_RESTOCKED");
}

function inboxSummary(db: DemoState, userId: number) {
  return {
    unreadCount: db.messages.filter(message => message.userId === userId && message.readAt === null).length,
    followedSpuIds: db.follows.filter(value => value.userId === userId).map(value => value.spuId).sort((a, b) => a - b),
  };
}

function upgradeStoredDemo(db: DemoState, now: number) {
  db.catalog.pools.forEach((pool, index) => { pool.id ??= index + 1; });
  for (const product of db.catalog.spus) {
    const meta = products.find(p => p.id === product.id);
    product.release_state ??= "LIVE";
    product.held_stock ??= 0;
    if (meta) {
      product.series ??= meta.series;
      product.issuer ??= meta.issuer;
      product.description ??= meta.description;
      product.empowerment ??= meta.empowerment;
    }
  }
  for (const account of db.accounts) {
    account.real_name ??= "数字藏家_" + account.phone.slice(-4);
    account.wallet_address ??= demoWallet(account.phone);
  }
  db.follows ??= [];
  db.transferKeys ??= {};
  db.benefits ??= [];
  db.campaignClaims ??= [];
  db.auditLogs ??= [];
  db.assetOperations ??= [];
  db.nextSpuId ??= Math.max(6, ...db.catalog.spus.map(s => s.id + 1));
  db.campaigns ??= [{
    id: 1, code: demoCampaignCode, title: "丝路敦煌展馆纪念空投", spuId: 4, spuTitle: "大漠驼铃·星辰行者",
    maxClaims: 100, claimedCount: 0, active: true, createdAt: now,
  }];
  if (db.messages) return;
  db.messages = [];
  for (const order of db.orders) {
    if (order.status === "COMPLETED") addMessage(db, order.userId, "ORDER_RECEIVED", order.orderNo, order.spuId, null,
      order.dueToMint ?? (order.expiresAt ?? now) - 900_000);
  }
  for (const entry of db.records) {
    if (entry.action === "TRANSFER" && entry.recipient) addMessage(db, entry.recipient, "TRANSFER_RECEIVED",
      String(entry.asset_id), entry.spu_id, entry.tx_hash, Date.parse(entry.created_at));
  }
  for (const account of db.accounts) {
    if (account.sbt_badge_unlocked) addMessage(db, account.id, "BADGE_UNLOCKED", "101", null, account.sbt_tx_hash ?? null, now);
  }
}

function addRecord(db: DemoState, owner: number, action: LedgerAction, asset: Asset, recipient?: DemoAccount) {
  const id = (db.records[0]?.id ?? 0) + 1;
  const txHash = asset.tx_hash = demoHash();
  db.records.unshift({ id, action, spu_id: asset.spu_id, asset_id: asset.id, tx_hash: txHash,
    created_at: new Date().toISOString(), owner, recipient: recipient?.id,
    recipient_masked: recipient ? maskedPhone(recipient.phone) : null });
  return { txHash, blockHeight: id };
}

function completeDueOrders(db: DemoState, now: number) {
  for (const order of db.orders) {
    if (order.status === "AWAITING_PAYMENT" && order.expiresAt !== null && order.expiresAt <= now) {
      order.status = "PAYMENT_EXPIRED";
      returnStock(db, order.spuId);
    } else if (order.status === "QUEUED_FOR_MINT" && (order.dueToMint ?? Infinity) <= now) {
      const account = db.accounts.find(entry => entry.id === order.userId)!;
      const asset: Asset = { id: db.nextAssetId++, spu_id: order.spuId, serial_no: order.serialNo,
        status: order.spuId === 1 ? "UNOPENED" : "NORMAL" };
      account.assets.unshift(asset);
      const receipt = addRecord(db, account.id, "MINT", asset);
      addMessage(db, account.id, "ORDER_RECEIVED", order.orderNo, order.spuId, receipt.txHash);
      updateAlbum(db, account);
      order.status = "COMPLETED";
    }
  }
}

export function mockRequest(path: string, options: ApiRequest): ApiEnvelope {
  const saved = sessionStorage.getItem(storageKey);
  const db: DemoState = saved ? JSON.parse(saved) as DemoState : newState();
  const now = Date.now();
  upgradeStoredDemo(db, now);
  completeDueOrders(db, now);
  try { return dispatch(db, path, options, now); }
  finally { sessionStorage.setItem(storageKey, JSON.stringify(db)); }
}

function toPublicBenefit({ holderUserId: _holder, ...benefit }: DemoBenefit): AssetBenefit {
  return benefit;
}

function userBenefits(db: DemoState, userId: number): AssetBenefit[] {
  const account = db.accounts.find(a => a.id === userId);
  if (!account) return [];
  const activeIds = new Set(account.assets.filter(a => a.status === "NORMAL").map(a => a.id));
  return db.benefits
    .filter(b => b.holderUserId === userId && activeIds.has(b.assetId))
    .map(toPublicBenefit)
    .sort((a, b) => b.claimedAt - a.claimedAt || b.assetId - a.assetId);
}

function mapExplorerRecord(db: DemoState, entry: DemoState["records"][number]): ExplorerTxRecord {
  const spu = db.catalog.spus.find(s => s.id === entry.spu_id);
  const owner = db.accounts.find(a => a.id === entry.owner);
  const recipient = entry.recipient ? db.accounts.find(a => a.id === entry.recipient) : undefined;
  const asset = db.accounts.flatMap(a => a.assets).find(a => a.id === entry.asset_id);
  const actionLabels: Record<LedgerAction, string> = {
    MINT: "MINT", OPEN_BOX: "OPEN_BOX", SYNTHESIZE_BURN: "SYNTHESIZE_BURN", TRANSFER: "TRANSFER",
  };
  return {
    txHash: entry.tx_hash,
    action: actionLabels[entry.action],
    blockHeight: entry.id,
    detail: `${spu?.title ?? "藏品"}${asset ? " #" + asset.serial_no : ""}`,
    createdAt: entry.created_at,
    fromMasked: entry.action === "MINT" ? "0x0000…0000" : maskWallet(owner?.wallet_address),
    toMasked: entry.action === "SYNTHESIZE_BURN" ? "0x0000…0000" : maskWallet(recipient?.wallet_address ?? owner?.wallet_address),
    spuId: entry.spu_id,
    spuTitle: spu?.title ?? null,
    rarity: spu?.rarity,
    series: spu?.series,
    issuer: spu?.issuer,
    serialNo: asset?.serial_no ?? null,
  };
}

function lookupMockExplorer(db: DemoState, rawQuery: string) {
  const q = rawQuery.trim();
  if (!q) {
    return ok({
      mode: "recent",
      contractAddress: demoContractAddress,
      recent: db.records.slice(0, 20).map(entry => mapExplorerRecord(db, entry)),
    });
  }
  if (/^0x[0-9a-fA-F]{8,66}$/.test(q)) {
    const exact = q.length === 66;
    const matches = db.records.filter(entry =>
      exact ? entry.tx_hash.toLowerCase() === q.toLowerCase() : entry.tx_hash.toLowerCase().startsWith(q.toLowerCase())
    );
    return ok({
      mode: "tx",
      verified: matches.length > 0,
      contractAddress: demoContractAddress,
      records: matches.slice(0, 10).map(entry => mapExplorerRecord(db, entry)),
    });
  }
  const spuSerial = /^(\d+)\s*[:#-]\s*#?(\d+)$/.exec(q);
  const pureSerial = /^#?(\d+)$/.exec(q);
  const matches: ExplorerAssetMatch[] = [];
  for (const account of db.accounts) {
    for (const asset of account.assets) {
      const spu = db.catalog.spus.find(s => s.id === asset.spu_id);
      if (!spu) continue;
      const hit = spuSerial
        ? asset.spu_id === Number(spuSerial[1]) && asset.serial_no === Number(spuSerial[2])
        : pureSerial
          ? asset.serial_no === Number(pureSerial[1])
          : spu.title.toLowerCase().includes(q.toLowerCase());
      if (!hit) continue;
      const history = db.records
        .filter(r => r.asset_id === asset.id || (asset.tx_hash && r.tx_hash === asset.tx_hash))
        .slice(0, 10)
        .map(r => mapExplorerRecord(db, r));
      matches.push({
        assetId: asset.id,
        serialNo: asset.serial_no,
        status: asset.status,
        txHash: asset.tx_hash ?? null,
        blockHeight: history[0]?.blockHeight ?? null,
        holderName: account.real_name ?? "数字藏家",
        holderWalletMasked: maskWallet(account.wallet_address),
        spu: {
          id: spu.id, title: spu.title, series: spu.series, issuer: spu.issuer,
          rarity: spu.rarity, total_supply: spu.total_supply, empowerment: spu.empowerment,
        },
        history,
      });
    }
  }
  return ok({ mode: "asset", verified: matches.length > 0, contractAddress: demoContractAddress, matches: matches.slice(0, 10) });
}

function dispatch(db: DemoState, path: string, { token, body, key, adminKey }: ApiRequest, now: number): ApiEnvelope {
  const payload = (body ?? {}) as Record<string, unknown>;
  const [route, query] = path.split("?");
  if (path === "/spus") return ok(db.catalog);
  if (route === "/explorer/lookup") {
    return lookupMockExplorer(db, new URLSearchParams(query).get("q") ?? "");
  }
  if (path.startsWith("/admin/")) {
    if (adminKey !== demoAdminKey) {
      pushAudit(db, "ADMIN_AUTH_FAILED", `POST/GET ${route}`, now);
      return fail(403, "Admin 密钥校验失败");
    }
    if (route === "/admin/ops") {
      const reviewOrders = db.orders
        .filter(o => o.status === "PAYMENT_REVIEW")
        .map(o => ({
          orderNo: o.orderNo,
          userId: o.userId,
          spuId: o.spuId,
          spuTitle: db.catalog.spus.find(s => s.id === o.spuId)?.title ?? `SPU #${o.spuId}`,
          serialNo: o.serialNo ?? null,
          amount: o.amountMinor / 100,
          createdAt: o.createdAt ?? new Date(now).toISOString(),
        }));
      const assetOps = db.assetOperations ?? [];
      return ok({
        summary: {
          awaitingPayment: db.orders.filter(o => o.status === "AWAITING_PAYMENT").length,
          queuedForMint: db.orders.filter(o => o.status === "QUEUED_FOR_MINT").length,
          paymentReview: reviewOrders.length,
          pendingAssetOps: assetOps.filter(o => o.state === "PENDING").length,
          failedAssetOps: assetOps.filter(o => o.state === "FAILED").length,
          uptimeSec: Math.max(0, Math.floor((now - demoStartTime) / 1000)),
          memoryRssMb: 64,
          wsOnline: 1,
          storage: "demo-session",
          chainLive: false,
        },
        reviewOrders,
        assetOperations: assetOps,
      });
    }
    const resolveReviewRoute = /^\/admin\/orders\/([^/]+)\/resolve-review$/.exec(route);
    if (resolveReviewRoute) {
      const orderNo = decodeURIComponent(resolveReviewRoute[1]);
      const order = db.orders.find(o => o.orderNo === orderNo);
      if (!order) return fail(404, "订单不存在");
      if (order.status !== "PAYMENT_REVIEW") return fail(409, "该订单不处于支付待核对状态");
      const act = payload.action;
      if (act === "RELEASE_STOCK") {
        order.status = "CANCELLED";
        returnStock(db, order.spuId);
        pushAudit(db, "PAYMENT_REVIEW_RELEASED", `管理员释放支付待核对订单 ${order.orderNo}`, now, order.userId);
        return ok({ order: orderData(order) });
      }
      if (act === "MARK_VERIFIED") {
        const txId = String(payload.paymentTxId ?? "").trim();
        if (!txId || txId.length > 128) return fail(400, "补录核对必须提供有效的第三方支付单号");
        if (db.orders.some(o => o.paymentTxId === txId && o.orderNo !== order.orderNo)) {
          return fail(409, "该第三方支付单号已被其他订单使用");
        }
        order.paymentTxId = txId;
        order.status = "QUEUED_FOR_MINT";
        order.dueToMint = now + 500;
        pushAudit(db, "PAYMENT_REVIEW_VERIFIED", `管理员核对确认订单 ${order.orderNo} (${txId})`, now, order.userId);
        return ok({ order: orderData(order) });
      }
      return fail(400, "对账处理动作无效");
    }
    if (route === "/admin/audit-logs") {
      return ok({ logs: (db.auditLogs ?? []).slice(0, 50) });
    }
    if (route === "/admin/catalog") {
      const title = String(payload.title ?? "").trim();
      const series = String(payload.series ?? "丝路幻境新季").trim() || "丝路幻境新季";
      const issuer = String(payload.issuer ?? "敦煌数字文创实验室").trim() || "敦煌数字文创实验室";
      const rarity = String(payload.rarity ?? "N").trim().toUpperCase() as RarityCode;
      const type = payload.type === undefined ? (rarity === "BOX" ? 2 : 1) : Number(payload.type);
      const totalSupply = Number(payload.totalSupply);
      const price = Number(payload.price);
      const releaseState = String(payload.releaseState ?? "PREVIEW").trim().toUpperCase();
      const description = String(payload.description ?? `${series}限定链上数字藏品。`).trim();
      const empowerment = String(payload.empowerment ?? "").trim();
      if (title.length < 2 || title.length > 40) return fail(400, "藏品标题需为 2 至 40 个字符");
      if (!["BOX", "N", "SR", "SSR", "UR"].includes(rarity)) return fail(400, "稀有度无效");
      if (!Number.isSafeInteger(totalSupply) || totalSupply < 1 || totalSupply > 100000) return fail(400, "发行总量无效");
      if (!Number.isFinite(price) || price < 0 || (price > 0 && price < 0.01)) return fail(400, "发售价格无效");
      if (releaseState !== "PREVIEW" && releaseState !== "LIVE") return fail(400, "发售状态无效");
      const id = db.nextSpuId ?? Math.max(6, ...db.catalog.spus.map(s => s.id + 1));
      db.nextSpuId = id + 1;
      db.serials[id] = 0;
      const spu: Spu = {
        id, title, series, issuer, type, rarity,
        total_supply: totalSupply, available_stock: totalSupply,
        price: Math.round(price * 100) / 100,
        release_state: releaseState, held_stock: 0,
        art_url: typeof payload.artUrl === "string" && payload.artUrl.trim() ? payload.artUrl.trim() : makeDemoSvgArt(rarity),
        description, empowerment,
      };
      db.catalog.spus.push(spu);
      pushAudit(db, "ADMIN_SPU_CREATED", `新增藏品 #${spu.id} [${spu.rarity}]《${spu.title}》`, now);
      return ok({ spu }, 201);
    }
    if (route === "/admin/recipes") {
      const targetSpuId = Number(payload.targetSpuId);
      const materials = payload.materials as { spuId: number; count: number }[];
      const active = payload.active === undefined ? true : Boolean(payload.active);
      if (!db.catalog.spus.some(s => s.id === targetSpuId)) return fail(404, "目标藏品不存在");
      if (!Array.isArray(materials) || !materials.length) return fail(400, "合成配方不能为空");
      if (active) db.catalog.recipes[targetSpuId] = materials;
      else delete db.catalog.recipes[targetSpuId];
      pushAudit(db, "ADMIN_RECIPE_UPDATED", `${active ? "更新" : "停用"}合成配方 SPU #${targetSpuId}`, now);
      return ok({ recipe: { targetSpuId, materials, active }, recipes: db.catalog.recipes });
    }
    if (path === "/admin/benefits/redeem") {
      const code = String(payload.claimCode ?? "").trim().toUpperCase();
      if (!code || code.length > 32) return fail(400, "请输入有效的权益核销码");
      const benefit = db.benefits.find(b => b.claimCode === code);
      if (!benefit) return fail(404, "核销码不存在");
      if (benefit.status === "REDEEMED") return fail(409, "该权益核销码已使用");
      benefit.status = "REDEEMED";
      benefit.redeemedAt = now;
      addMessage(db, benefit.holderUserId, "BENEFIT_REDEEMED", String(benefit.assetId), benefit.spuId);
      pushAudit(db, "ADMIN_BENEFIT_REDEEMED", `核销权益凭证 ${benefit.claimCode}`, now);
      return ok({ benefit: toPublicBenefit(benefit) });
    }
    if (path === "/admin/campaigns") {
      if (body) {
        const code = String(payload.code ?? "").trim().toUpperCase();
        const title = String(payload.title ?? "").trim();
        const spuId = Number(payload.spuId);
        const maxClaims = Number(payload.maxClaims);
        if (!/^[A-Z0-9_-]{3,32}$/.test(code)) return fail(400, "活动口令需为 3 至 32 位字母、数字、下划线或连字符");
        if (!title || title.length > 40) return fail(400, "活动标题需为 1 至 40 个字符");
        const spu = db.catalog.spus.find(s => s.id === spuId);
        if (!spu) return fail(404, "目标藏品不存在");
        if (!Number.isSafeInteger(maxClaims) || maxClaims < 1 || maxClaims > 100000) return fail(400, "发放上限需为 1 至 100000 的整数");
        if (db.campaigns.some(c => c.code === code)) return fail(409, "该活动口令已存在");
        const campaign: AirdropCampaign = {
          id: (db.campaigns[0]?.id ?? 0) + 1,
          code, title, spuId: spu.id, spuTitle: spu.title, maxClaims, claimedCount: 0, active: true, createdAt: now,
        };
        db.campaigns.unshift(campaign);
        pushAudit(db, "ADMIN_CAMPAIGN_CREATED", `创建口令空投 ${campaign.code}`, now);
        return ok({ campaign }, 201);
      }
      return ok({ campaigns: db.campaigns });
    }
    const toggleRoute = /^\/admin\/campaigns\/(\d+)\/toggle$/.exec(path);
    if (toggleRoute) {
      const campaign = db.campaigns.find(c => c.id === Number(toggleRoute[1]));
      if (!campaign) return fail(404, "空投活动不存在");
      campaign.active = !campaign.active;
      pushAudit(db, "ADMIN_CAMPAIGN_TOGGLED", `${campaign.active ? "启用" : "暂停"}口令活动 ${campaign.code}`, now);
      return ok({ campaign });
    }
    const catalogRoute = /^\/admin\/catalog\/(\d+)$/.exec(path);
    if (catalogRoute) {
      const product = db.catalog.spus.find(value => value.id === Number(catalogRoute[1]));
      if (!product) return fail(404, "藏品不存在");
      const { action, heldStock } = payload;
      if (action === "PREVIEW" || action === "PUBLISH") {
        const next = action === "PREVIEW" ? "PREVIEW" : "LIVE";
        if (next !== product.release_state) {
          product.release_state = next;
          if (next === "LIVE") notifyFollowers(db, product, "PRODUCT_LAUNCHED");
        }
      } else if (action === "SET_HELD" && typeof heldStock === "number" && Number.isSafeInteger(heldStock) && heldStock >= 0) {
        const previous = product.held_stock;
        const balance = product.available_stock + previous;
        if (heldStock > balance) return fail(409, "预留库存不能超过当前可分配库存");
        product.available_stock = balance - heldStock;
        product.held_stock = heldStock;
        if (heldStock < previous && product.release_state === "LIVE") notifyFollowers(db, product, "PRODUCT_RESTOCKED");
      } else return fail(400, "发售或补货参数无效");
      pushAudit(db, "ADMIN_CATALOG_UPDATED", `目录调整 SPU #${product.id} action=${String(action)}`, now);
      return ok(product);
    }
    if (path === "/admin/stats") {
      const paid = db.orders.filter(order => order.status === "COMPLETED" || order.status === "QUEUED_FOR_MINT");
      return ok({
        totalOrders: paid.length, gmv: paid.reduce((sum, order) => sum + order.amountMinor, 0) / 100,
        burnedCount: db.accounts.reduce((sum, account) => sum + account.assets.filter(asset => asset.status === "BURNED").length, 0),
        sbtCount: db.accounts.filter(account => account.sbt_badge_unlocked).length,
        wsOnline: 0, contractAddress: "0x0000000000000000000000000000000000000000",
      });
    }
    if (path === "/admin/pool-config") {
      const configs = payload.configs;
      if (!Array.isArray(configs) || configs.some(row => !row || !Number.isInteger(row.id) ||
        !Number.isInteger(row.probability_bp) || row.probability_bp < 0 || row.probability_bp > 10_000)) {
        return fail(400, "奖池权重必须是 0 至 10000 的整数");
      }
      const weights = new Map<number, number>(configs.map(row => [row.id, row.probability_bp]));
      const totals = new Map<ItemId, number>();
      for (const pool of db.catalog.pools) {
        const weight = weights.get(pool.id);
        if (weight === undefined) return fail(400, "每个奖池须提交完整配置且总概率等于 10000bp");
        totals.set(pool.box_spu_id, (totals.get(pool.box_spu_id) ?? 0) + weight);
      }
      if (weights.size !== configs.length || weights.size !== db.catalog.pools.length ||
        [...totals.values()].some(total => total !== 10_000)) {
        return fail(400, "每个奖池须提交完整配置且总概率等于 10000bp");
      }
      db.catalog.pools = db.catalog.pools.map(pool => ({ ...pool, probability_bp: weights.get(pool.id)! }));
      pushAudit(db, "ADMIN_POOL_UPDATED", `调整盲盒奖池权重`, now);
      return { code: 200, msg: "盲盒概率配置已实时生效！" };
    }
    if (/^\/me\/asset-operations\/[^/]+$/.test(route)) {
    return fail(404, "资产操作不存在");
  }
  return fail(404, "接口不存在");
  }
  if (path === "/auth/code" || path === "/auth/login") {
    const phone = String(payload.phone ?? "").trim();
    if (!phonePattern.test(phone)) return fail(400, "请输入有效的11位手机号");
    const challenge = db.challenges[phone];
    if (path === "/auth/code") {
      if (challenge?.resendAt > now) return fail(429, "请在一分钟后重新获取验证码");
      const resendAt = now + 60_000, expiresAt = now + 300_000;
      db.challenges[phone] = { resendAt, expiresAt, attempts: 0, consumed: false };
      return ok({ resendAt, expiresAt });
    }
    if (!challenge || challenge.consumed || challenge.expiresAt <= now || challenge.attempts >= 5) {
      return fail(401, "验证码无效、已使用或已过期");
    }
    challenge.attempts++;
    if (payload.code !== demoCode) return fail(401, "验证码无效、已使用或已过期");
    challenge.consumed = true;
    let account = db.accounts.find(entry => entry.phone === phone);
    if (!account) {
      const id = db.accounts.length + 1;
      const seeds: ItemId[] = [2, 3, 4, 4, 4, 3];
      const assets = seeds.map((spu_id, index): Asset => ({
        id: db.nextAssetId++, spu_id, serial_no: index + 81, status: "NORMAL",
      }));
      account = { id, phone, real_name: "数字藏家_" + phone.slice(-4), wallet_address: demoWallet(phone),
        token: "", assets, pity_counter: 0, opened_box_count: 0, album_mask: 0, sbt_badge_unlocked: 0 };
      db.accounts.push(account);
      addRecord(db, id, "MINT", assets[0]);
      updateAlbum(db, account);
    }
    account.token = crypto.randomUUID();
    return ok({ user: { id: account.id, phone }, token: account.token });
  }

  const account = token && db.accounts.find(entry => entry.token === token);
  if (!account) return fail(401, "登录凭证无效或已过期");
  if (route === "/me/messages") {
    const entries = db.messages.filter(value => value.userId === account.id);
    const throughId = entries[0]?.id ?? 0;
    entries.sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
    const raw = new URLSearchParams(query).get("beforeId");
    const beforeId = raw === null ? null : Number(raw);
    if (beforeId !== null && (!Number.isSafeInteger(beforeId) || beforeId < 1)) return fail(400, "消息游标无效");
    const anchor = beforeId === null ? -1 : entries.findIndex(value => value.id === beforeId);
    if (beforeId !== null && anchor < 0) return fail(404, "消息不存在");
    const page = entries.slice(anchor + 1, anchor + 31);
    return ok({ messages: page.map(({ userId: _user, ...entry }) => entry), throughId,
      nextBeforeId: entries.length > anchor + 31 ? page.at(-1)?.id ?? null : null });
  }
  if (path === "/me/messages/read-all") {
    const throughId = payload.throughId;
    if (typeof throughId !== "number" || !Number.isSafeInteger(throughId) || throughId < 0) return fail(400, "消息游标无效");
    for (const message of db.messages) {
      if (message.userId === account.id && message.id <= throughId) message.readAt ??= now;
    }
    return ok(inboxSummary(db, account.id));
  }
  const messageRoute = /^\/me\/messages\/(\d+)\/read$/.exec(path);
  if (messageRoute) {
    const entry = db.messages.find(value => value.id === Number(messageRoute[1]) && value.userId === account.id);
    if (!entry) return fail(404, "消息不存在");
    entry.readAt ??= now;
    return ok(inboxSummary(db, account.id));
  }
  const followRoute = /^\/me\/follows\/(\d+)$/.exec(path);
  if (followRoute) {
    const product = db.catalog.spus.find(value => value.id === Number(followRoute[1]));
    if (typeof payload.follow !== "boolean") return fail(400, "关注参数无效");
    if (!product) return fail(404, "藏品不存在");
    const matches = (value: DemoState["follows"][number]) => value.userId === account.id && value.spuId === product.id;
    if (payload.follow) {
      if (!db.follows.some(matches)) db.follows.push({ userId: account.id, spuId: product.id });
    } else db.follows = db.follows.filter(value => !matches(value));
    return ok(inboxSummary(db, account.id));
  }
  if (path === "/orders") {
    return ok({ orders: db.orders.filter(order => order.userId === account.id).map(order => ({
      ...orderData(order),
      createdAt: order.createdAt ?? new Date((order.expiresAt ?? now) - 900_000).toISOString(),
    })) });
  }
  if (path === "/me/profile") {
    const realName = String(payload.realName ?? "").trim();
    if (realName.length < 2 || realName.length > 20) return fail(400, "藏家昵称需为 2 至 20 个字符");
    account.real_name = realName;
    const { token: _token, assets: _assets, ...user } = account;
    return ok({ user });
  }
  if (path === "/me/benefits") {
    return ok({ benefits: userBenefits(db, account.id) });
  }
  const benefitClaimRoute = /^\/assets\/(\d+)\/benefit\/claim$/.exec(path);
  if (benefitClaimRoute) {
    const assetId = Number(benefitClaimRoute[1]);
    const asset = account.assets.find(a => a.id === assetId && a.status === "NORMAL");
    if (!asset) return fail(400, "仅支持为本人持有的已开启藏品领取权益");
    const spu = db.catalog.spus.find(s => s.id === asset.spu_id);
    if (!spu?.empowerment) return fail(400, "该藏品暂无可领取的实体权益");
    let existing = db.benefits.find(b => b.assetId === assetId);
    if (existing) {
      if (existing.status === "REDEEMED" && existing.holderUserId !== account.id) {
        return fail(409, "该藏品的线下权益已被核销，不可重复领取");
      }
      if (existing.status === "CLAIMED" && existing.holderUserId !== account.id) {
        existing.holderUserId = account.id;
        existing.claimCode = claimCode();
      }
      return ok({ benefit: toPublicBenefit(existing) });
    }
    existing = {
      assetId, spuId: spu.id, serialNo: asset.serial_no, spuTitle: spu.title, rarity: spu.rarity,
      benefitTitle: spu.empowerment, claimCode: claimCode(), status: "CLAIMED",
      claimedAt: now, redeemedAt: null, holderUserId: account.id,
    };
    db.benefits.unshift(existing);
    return ok({ benefit: toPublicBenefit(existing) });
  }
  if (path === "/campaigns/redeem") {
    const code = String(payload.code ?? "").trim().toUpperCase();
    if (!code || code.length > 32) return fail(400, "请输入有效的活动口令");
    const campaign = db.campaigns.find(c => c.code === code);
    if (!campaign) return fail(404, "活动口令无效或不存在");
    if (!campaign.active) return fail(409, "该口令活动已暂停");
    if (db.campaignClaims.some(c => c.campaignId === campaign.id && c.userId === account.id)) {
      return fail(409, "您已领取过该活动口令");
    }
    if (campaign.claimedCount >= campaign.maxClaims) return fail(409, "该活动口令已领完");
    const spu = db.catalog.spus.find(s => s.id === campaign.spuId);
    if (!spu?.available_stock) return fail(409, "该藏品库存不足");
    spu.available_stock--;
    campaign.claimedCount++;
    const serialNo = db.serials[spu.id] = (db.serials[spu.id] ?? 0) + 1;
    const asset: Asset = { id: db.nextAssetId++, spu_id: spu.id, serial_no: serialNo, status: spu.id === 1 ? "UNOPENED" : "NORMAL" };
    account.assets.unshift(asset);
    const receipt = addRecord(db, account.id, "MINT", asset);
    db.campaignClaims.push({ campaignId: campaign.id, userId: account.id, assetId: asset.id, claimedAt: now });
    addMessage(db, account.id, "AIRDROP_RECEIVED", String(asset.id), spu.id, receipt.txHash);
    return ok({
      assetId: asset.id, spu, serialNo, campaignTitle: campaign.title,
      ...updateAlbum(db, account), ...receipt,
    });
  }
  if (path === "/me/dashboard") {
    const { token: _token, assets, ...user } = account;
    return ok({ user, assets, inbox: inboxSummary(db, user.id), benefits: userBenefits(db, user.id),
      orders: db.orders.filter(order => order.userId === user.id)
      .map(order => ({ order_no: order.orderNo, spu_id: order.spuId, serial_no: order.serialNo,
        status: order.status, amount: order.amountMinor / 100, amount_minor: order.amountMinor, payment_due_at: order.expiresAt })),
    records: db.records.filter(record => record.owner === user.id || record.recipient === user.id)
      .map(({ owner: _owner, recipient: _recipient, ...record }) => record) });
  }
  const scopedKey = key && account.id + ":" + key;
  if (path === "/orders/seckill") {
    const spu = db.catalog.spus.find(item => item.id === payload.spuId);
    const replay = scopedKey && db.orders.find(order => order.orderNo === db.orderKeys[scopedKey]);
    if (replay) return replay.spuId === spu?.id ? ok(orderData(replay), 201) : fail(409, "幂等键已用于另一款藏品");
    if (!spu?.price) return fail(400, "无效藏品或非卖品");
    let order = db.orders.find(entry => entry.userId === account.id && entry.spuId === spu.id && entry.status === "AWAITING_PAYMENT");
    if (!order) {
      if (spu.release_state !== "LIVE") return fail(409, "藏品尚未发售");
      if (!spu.available_stock) return fail(400, "手慢了，本轮限量藏品已全部售罄！");
      if (db.orders.filter(entry => entry.userId === account.id && entry.spuId === spu.id &&
        (entry.status === "QUEUED_FOR_MINT" || entry.status === "COMPLETED")).length >= 50) {
        return fail(400, "已达单账号限购上限");
      }
      spu.available_stock--;
      order = { orderNo: "MOCK-" + crypto.randomUUID(), userId: account.id, spuId: spu.id, serialNo: (db.serials[spu.id] = (db.serials[spu.id] ?? 0) + 1),
        status: "AWAITING_PAYMENT", amountMinor: Math.round(spu.price * 100), expiresAt: now + 900_000,
        createdAt: new Date(now).toISOString() };
      db.orders.unshift(order);
    }
    if (scopedKey) db.orderKeys[scopedKey] = order.orderNo;
    return ok(orderData(order), 201);
  }

  const orderRoute = /^\/orders\/([^/]+)\/(checkout|payment|cancel|simulate-payment)$/.exec(path);
  if (orderRoute) {
    const orderNo = decodeURIComponent(orderRoute[1]);
    const order = db.orders.find(entry => entry.orderNo === orderNo && entry.userId === account.id);
    if (!order) return fail(404, "订单不存在");
    switch (orderRoute[2]) {
      case "checkout": return order.status === "AWAITING_PAYMENT"
        ? ok({ ...orderData(order), qrCode: "/assets/silkroad/demo-payment.png" }) : fail(409, "订单已支付或支付时间已结束");
      case "cancel":
        if (order.status === "AWAITING_PAYMENT") {
          order.status = "CANCELLED";
          returnStock(db, order.spuId);
        }
        break;
      case "simulate-payment":
        if (order.status === "AWAITING_PAYMENT") {
          order.status = "QUEUED_FOR_MINT";
          order.dueToMint = now + 1500;
        }
        break;
    }
    return ok(orderData(order));
  }

  const assetRoute = /^\/assets\/(\d+)\/(open-box|transfer)$/.exec(path);
  if (assetRoute) {
    const assetId = Number(assetRoute[1]);
    const asset = account.assets.find(entry => entry.id === assetId);
    if (assetRoute[2] === "transfer") {
      const phone = String(payload.targetPhone ?? "").trim();
      if (!phonePattern.test(phone)) return fail(400, "请输入有效的11位手机号");
      if (phone === account.phone) return fail(400, "不能转赠给自己");
      const recipient = db.accounts.find(entry => entry.phone === phone);
      if (!recipient) return fail(404, "接收方尚未注册平台账号");
      if (key && key.length > 128) return fail(400, "幂等键长度无效");
      const scopedKey = key ? `${account.id}:${key}` : null;
      const fingerprint = JSON.stringify([assetId, recipient.id]);
      const previous = scopedKey ? db.transferKeys[scopedKey] : null;
      if (previous) return previous.fingerprint === fingerprint ? ok(previous.data) : fail(409, "幂等键已用于不同的资产操作");
      if (asset?.status !== "NORMAL") return fail(400, "仅支持转赠本人正常持有的藏品");
      account.assets = account.assets.filter(entry => entry.id !== asset.id);
      recipient.assets.unshift(asset);
      const benefit = db.benefits.find(b => b.assetId === asset.id && b.status === "CLAIMED");
      if (benefit) {
        benefit.holderUserId = recipient.id;
        benefit.claimCode = claimCode();
      }
      const receipt = addRecord(db, account.id, "TRANSFER", asset, recipient);
      if (scopedKey) db.transferKeys[scopedKey] = { fingerprint, data: receipt };
      addMessage(db, recipient.id, "TRANSFER_RECEIVED", String(asset.id), asset.spu_id, receipt.txHash);
      updateAlbum(db, account);
      updateAlbum(db, recipient);
      return ok(receipt);
    }
    const replay = db.openingResults[assetId];
    if (replay?.owner === account.id) return ok(replay.data);
    if (asset?.status !== "UNOPENED") return fail(400, "盲盒不存在或已开启");
    const openedBoxCount = account.opened_box_count + 1;
    const isPityTriggered = openedBoxCount % 5 === 0;
    const pool = db.catalog.pools.flatMap(row => {
      const spu = db.catalog.spus.find(item => item.id === row.reward_spu_id);
      return spu?.available_stock && row.probability_bp > 0 && (!isPityTriggered || spu.rarity === "SSR" || spu.rarity === "SR")
        ? [{ spu, weight: isPityTriggered ? 1 : row.probability_bp }] : [];
    });
    if (!pool.length) return fail(409, isPityTriggered ? "保底奖池库存不足" : "奖池已售罄");
    let ticket = Math.random() * pool.reduce((sum, reward) => sum + reward.weight, 0);
    const spu = pool.find(reward => (ticket -= reward.weight) < 0)!.spu;
    spu.available_stock--;
    const serialNo = db.serials[spu.id] = (db.serials[spu.id] ?? 0) + 1;
    Object.assign(asset, { spu_id: spu.id, serial_no: serialNo, status: "NORMAL" });
    account.opened_box_count = openedBoxCount;
    const currentPity = account.pity_counter = openedBoxCount % 5;
    const data = { assetId, spu, serialNo, isPityTriggered, currentPity, openedBoxCount,
      ...updateAlbum(db, account), ...addRecord(db, account.id, "OPEN_BOX", asset) };
    db.openingResults[assetId] = { owner: account.id, data };
    return ok(data);
  }
  if (path === "/synthesis/execute") {
    const target = db.catalog.spus.find(item => item.id === payload.targetSpuId);
    const recipe = target ? db.catalog.recipes[target.id] : undefined;
    if (!target || !recipe?.length) return fail(400, "无效的合成配方");
    const expectedCount = recipe.reduce((sum, rule) => sum + rule.count, 0);
    const ids = payload.materialAssetIds;
    if (!Array.isArray(ids) || ids.some(id => !Number.isSafeInteger(id) || id < 1) ||
      new Set(ids).size !== ids.length || ids.length !== expectedCount) {
      return fail(400, "合成材料编号无效或重复");
    }
    const fingerprint = JSON.stringify([target.id, ids.slice().sort((a, b) => a - b)]);
    const previous = scopedKey && db.synthesisKeys[scopedKey];
    if (previous) return previous.fingerprint === fingerprint ? ok(previous.data) : fail(409, "幂等键已用于另一次合成");
    const selected = account.assets.filter(asset => ids.includes(asset.id) && asset.status === "NORMAL");
    if (!recipe.every(rule => selected.filter(asset => asset.spu_id === rule.spuId).length === rule.count)) {
      return fail(409, "合成材料不足或已不可用");
    }
    if (!target.available_stock || account.assets.filter(asset => asset.spu_id === target.id && asset.status === "NORMAL").length >= 20) {
      return fail(400, "目标典藏卡已售罄或达到持有上限");
    }
    target.available_stock--;
    for (const asset of selected) asset.status = "BURNED";
    const serialNo = db.serials[target.id] = (db.serials[target.id] ?? 0) + 1;
    const asset: Asset = { id: db.nextAssetId++, spu_id: target.id, serial_no: serialNo, status: "NORMAL" };
    account.assets.unshift(asset);
    const receipt = addRecord(db, account.id, "SYNTHESIZE_BURN", asset);
    addMessage(db, account.id, "SYNTHESIS_COMPLETED", String(asset.id), asset.spu_id, receipt.txHash);
    const data = { newAssetId: asset.id, serialNo, consumedAssetIds: selected.map(entry => entry.id),
      ...updateAlbum(db, account), ...receipt };
    if (scopedKey) db.synthesisKeys[scopedKey] = { fingerprint, data };
    return ok(data);
  }
  if (/^\/me\/asset-operations\/[^/]+$/.test(route)) {
    return fail(404, "资产操作不存在");
  }
  return fail(404, "接口不存在");
}
