export type ItemId = number;
export type RarityCode = "BOX" | "SSR" | "SR" | "N" | "UR";
export type OrderStatus = "AWAITING_PAYMENT" | "QUEUED_FOR_MINT" | "COMPLETED" | "PAYMENT_EXPIRED" | "CANCELLED" | "PAYMENT_REVIEW";
export type AssetStatus = "UNOPENED" | "NORMAL" | "BURNED";
export type LedgerAction = "MINT" | "OPEN_BOX" | "SYNTHESIZE_BURN" | "TRANSFER";

export type Spu = {
  id: ItemId; title: string; rarity: RarityCode; price: number; total_supply: number; available_stock: number;
  release_state: "PREVIEW" | "LIVE"; held_stock: number; type?: number; art_url?: string; bg_color?: string;
  series?: string; issuer?: string; description?: string; empowerment?: string;
};
export type CatalogAction = { action: "PREVIEW" | "PUBLISH" } | { action: "SET_HELD"; heldStock: number };
export type Recipe = { spuId: ItemId; count: number }[];
export type PoolWeight = { id: number; probability_bp: number };
export type PoolEntry = PoolWeight & { box_spu_id: ItemId; reward_spu_id: ItemId };
export type Catalog = {
  spus: Spu[];
  pools: PoolEntry[];
  recipes: Record<number, Recipe>;
};
export type Order = {
  orderNo: string; spuId: ItemId; serialNo: number | null; status: OrderStatus; amountMinor: number; expiresAt: number | null;
};
export type HistoricalOrder = Order & { createdAt: string };
export type AdminStats = {
  totalOrders: number; gmv: number; burnedCount: number; sbtCount: number; wsOnline: number; contractAddress: string;
};
export type ReviewOrderItem = {
  orderNo: string; userId: number; spuId: ItemId; spuTitle: string; serialNo: number | null; amount: number; createdAt: string;
};
export type PendingAssetOp = {
  operationId: string; kind: string; userId: number; targetSpuId: ItemId; state: AssetOperationState; txHash: string | null; retryAt: number;
};
export type AdminOpsSnapshot = {
  summary: {
    awaitingPayment: number; queuedForMint: number; paymentReview: number;
    pendingAssetOps: number; failedAssetOps: number; uptimeSec: number;
    memoryRssMb: number; wsOnline: number; storage: string; chainLive: boolean;
  };
  reviewOrders: ReviewOrderItem[];
  assetOperations: PendingAssetOp[];
};
export type AuditLogEntry = {
  id: number; userId: number | null; eventType: string; detail: string; createdAt: string;
};
export type CreateSpuPayload = {
  title: string; series?: string; issuer?: string; rarity: RarityCode;
  type?: number; totalSupply: number; price: number; releaseState?: "PREVIEW" | "LIVE";
  description?: string; empowerment?: string; artUrl?: string;
};
export type UpsertRecipePayload = {
  targetSpuId: ItemId; materials: { spuId: ItemId; count: number }[]; active?: boolean;
};
export type DashboardOrder = {
  order_no: string; spu_id: ItemId; serial_no: number | null; status: OrderStatus; amount: number; amount_minor: number | null;
  payment_due_at: number | string | null;
};
export type Asset = { id: number; spu_id: ItemId; serial_no: number; status: AssetStatus; tx_hash?: string | null };
export type RecordEntry = {
  id: number; action: LedgerAction; spu_id: ItemId; asset_id: number; tx_hash: string; created_at: string; recipient_masked: string | null;
};
export type User = {
  id: number; phone: string; real_name?: string; wallet_address?: string;
  pity_counter: number; opened_box_count: number; album_mask: number; sbt_badge_unlocked: number; sbt_tx_hash?: string;
};
export type MessageKind = "ORDER_RECEIVED" | "TRANSFER_RECEIVED" | "SYNTHESIS_COMPLETED" | "BADGE_UNLOCKED" | "PRODUCT_LAUNCHED" | "PRODUCT_RESTOCKED" | "AIRDROP_RECEIVED" | "BENEFIT_REDEEMED";
export type InboxMessage = {
  id: number; kind: MessageKind; target: string; spuId: ItemId | null;
  proofHash: string | null; createdAt: number; readAt: number | null;
};
export type InboxPage = { messages: InboxMessage[]; nextBeforeId: number | null; throughId: number };
export type InboxSummary = { unreadCount: number; followedSpuIds: ItemId[] };
export type BenefitStatus = "CLAIMED" | "REDEEMED";
export type AssetBenefit = {
  assetId: number; spuId: ItemId; serialNo: number; spuTitle: string; rarity: RarityCode;
  benefitTitle: string; claimCode: string; status: BenefitStatus; claimedAt: number; redeemedAt: number | null;
};
export type AirdropCampaign = {
  id: number; code: string; title: string; spuId: ItemId; spuTitle?: string;
  maxClaims: number; claimedCount: number; active: boolean; createdAt: number;
};
export type ExplorerTxRecord = {
  txHash: string; action: string; blockHeight: number; detail: string; createdAt: string;
  fromMasked: string; toMasked: string; spuId: ItemId | null; spuTitle: string | null;
  rarity?: RarityCode; series?: string; issuer?: string; serialNo?: number | null;
};
export type ExplorerAssetMatch = {
  assetId: number; serialNo: number; status: AssetStatus; txHash: string | null; blockHeight: number | null;
  holderName: string; holderWalletMasked: string;
  spu: { id: ItemId; title: string; series?: string; issuer?: string; rarity: RarityCode; total_supply: number; empowerment?: string };
  history: ExplorerTxRecord[];
};
export type ExplorerLookupResult = {
  mode: "recent" | "tx" | "asset"; verified?: boolean; contractAddress: string;
  recent?: ExplorerTxRecord[]; records?: ExplorerTxRecord[]; matches?: ExplorerAssetMatch[];
};
export type Dashboard = { user: User; assets: Asset[]; orders: DashboardOrder[]; records: RecordEntry[]; inbox: InboxSummary; benefits?: AssetBenefit[] };
export type Session = { token: string; user: Pick<User, "id" | "phone"> };
export type LoginChallenge = { resendAt: number; expiresAt: number };
type ChainReceipt = { txHash: string; blockHeight: number };
type AlbumResult = { albumMask: number; badgeAwarded: boolean };
export type OpenResult = ChainReceipt & AlbumResult & {
  assetId: number; spu: Spu; serialNo: number; isPityTriggered: boolean; currentPity: number; openedBoxCount: number;
};
export type SynthesisResult = ChainReceipt & AlbumResult & { newAssetId: number; serialNo: number; consumedAssetIds: number[]; operationId?: string };
export type RedeemResult = ChainReceipt & AlbumResult & { assetId: number; spu: Spu; serialNo: number; campaignTitle: string };
export type AssetOperationState = "PENDING" | "COMPLETED" | "FAILED";
export type AssetOperationStatus = { operationId: string; state: AssetOperationState; txHash: string | null; result: unknown };
export type ApiRequest = { token?: string; body?: object; key?: string; adminKey?: string; signal?: AbortSignal };
export type ApiEnvelope = { code: number; msg?: string; data?: unknown };

export const phonePattern = /^1[3-9]\d{9}$/;
export const demoCode = "246810";
export const demoAdminKey = "silkroad-v43-demo";
export const demoCampaignCode = "DUNHUANG2026";
export const maskedPhone = (phone: string) => phone.slice(0, 3) + " **** " + phone.slice(-4);
export const compactHash = (hash: string) => (hash.length > 22 ? hash.slice(0, 12) + "…" + hash.slice(-8) : hash);
const apiBase = import.meta.env.VITE_SILKROAD_API_URL?.replace(/\/+$/, "");
export const isMock = !apiBase;
const sessionKey = "silkroad-session:" + (apiBase || "demo");

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly data?: unknown) { super(message); }
}

export function loadSession(): Session | null {
  try { return JSON.parse(sessionStorage.getItem(sessionKey) ?? "null") as Session | null; }
  catch { return null; }
}

export function saveSession(session: Session | null) {
  if (session) sessionStorage.setItem(sessionKey, JSON.stringify(session));
  else sessionStorage.removeItem(sessionKey);
}

async function request<T>(path: string, options: ApiRequest = {}): Promise<T> {
  let result: ApiEnvelope;
  if (isMock) {
    result = (await import("./mockCommerce")).mockRequest(path, options);
  } else {
    const headers = new Headers({ Accept: "application/json" });
    if (options.token) headers.set("Authorization", "Bearer " + options.token);
    if (options.key) headers.set("X-Idempotency-Key", options.key);
    if (options.adminKey) headers.set("X-Admin-Key", options.adminKey);
    if (options.body) headers.set("Content-Type", "application/json");
    const response = await fetch(apiBase + "/api/v1" + path, {
      headers, method: options.body ? "POST" : "GET", body: options.body && JSON.stringify(options.body), signal: options.signal,
    });
    if (!response.headers.get("Content-Type")?.includes("application/json")) {
      throw new ApiError(response.status, "服务未返回有效数据");
    }
    result = await response.json() as ApiEnvelope;
    if (!response.ok) throw new ApiError(response.status, result.msg ?? "请求失败，请稍后重试", result.data);
  }
  if (result.code >= 400) throw new ApiError(result.code, result.msg ?? "请求失败，请稍后重试", result.data);
  return result.data as T;
}

export const api = {
  sendCode: (phone: string) => request<LoginChallenge>("/auth/code", { body: { phone } }),
  login: (phone: string, code: string) => request<Session>("/auth/login", { body: { phone, code } }),
  catalog: (signal?: AbortSignal) => request<Catalog>("/spus", { signal }),
  dashboard: (token: string, signal?: AbortSignal) => request<Dashboard>("/me/dashboard", { token, signal }),
  orderHistory: (token: string, signal?: AbortSignal) => request<{ orders: HistoricalOrder[] }>("/orders", { token, signal }),
  purchase: (token: string, spuId: ItemId, key: string) => request<Order>("/orders/seckill", { token, key, body: { spuId } }),
  checkout: (token: string, orderNo: string) => request<Order & { qrCode: string }>(orderPath(orderNo, "checkout"), { token, body: {} }),
  messages: (token: string, beforeId?: number, signal?: AbortSignal) =>
    request<InboxPage>("/me/messages" + (beforeId ? "?beforeId=" + beforeId : ""), { token, signal }),
  readMessage: (token: string, id: number) => request<InboxSummary>("/me/messages/" + id + "/read", { token, body: {} }),
  readMessages: (token: string, throughId: number) => request<InboxSummary>("/me/messages/read-all", { token, body: { throughId } }),
  follow: (token: string, spuId: ItemId, follow: boolean) =>
    request<InboxSummary>("/me/follows/" + spuId, { token, body: { follow } }),
  payment: (token: string, orderNo: string, signal?: AbortSignal) => request<Order>(orderPath(orderNo, "payment"), { token, signal }),
  cancel: (token: string, orderNo: string) => request<Order>(orderPath(orderNo, "cancel"), { token, body: {} }),
  simulatePayment: (token: string, orderNo: string) => {
    if (!isMock) throw new Error("仅支持原型演示支付");
    return request<Order>(orderPath(orderNo, "simulate-payment"), { token, body: {} });
  },
  open: (token: string, assetId: number) => request<OpenResult>("/assets/" + assetId + "/open-box", { token, body: {} }),
  synthesize: (token: string, targetSpuId: ItemId, materialAssetIds: number[], key: string) =>
    request<SynthesisResult>("/synthesis/execute", { token, key, body: { targetSpuId, materialAssetIds } }),
  transfer: (token: string, assetId: number, targetPhone: string, key: string) =>
    request<ChainReceipt>("/assets/" + assetId + "/transfer", { token, key, body: { targetPhone } }),
  assetOperation: (token: string, operationId: string, signal?: AbortSignal) =>
    request<AssetOperationStatus>("/me/asset-operations/" + encodeURIComponent(operationId), { token, signal }),
  updateProfile: (token: string, realName: string) =>
    request<{ user: User }>("/me/profile", { token, body: { realName } }),
  benefits: (token: string, signal?: AbortSignal) =>
    request<{ benefits: AssetBenefit[] }>("/me/benefits", { token, signal }),
  claimBenefit: (token: string, assetId: number) =>
    request<{ benefit: AssetBenefit }>("/assets/" + assetId + "/benefit/claim", { token, body: {} }),
  explorerLookup: (q: string, signal?: AbortSignal) =>
    request<ExplorerLookupResult>("/explorer/lookup?q=" + encodeURIComponent(q), { signal }),
  redeemCampaign: (token: string, code: string) =>
    request<RedeemResult>("/campaigns/redeem", { token, body: { code } }),
  adminStats: (adminKey: string) => request<AdminStats>("/admin/stats", { adminKey }),
  updatePool: (adminKey: string, configs: PoolWeight[]) => request<undefined>("/admin/pool-config", { adminKey, body: { configs } }),
  updateCatalog: (adminKey: string, spuId: ItemId, command: CatalogAction) =>
    request<Spu>("/admin/catalog/" + spuId, { adminKey, body: command }),
  adminRedeemBenefit: (adminKey: string, claimCode: string) =>
    request<{ benefit: AssetBenefit }>("/admin/benefits/redeem", { adminKey, body: { claimCode } }),
  adminCampaigns: (adminKey: string) =>
    request<{ campaigns: AirdropCampaign[] }>("/admin/campaigns", { adminKey }),
  adminCreateCampaign: (adminKey: string, payload: { code: string; title: string; spuId: ItemId; maxClaims: number }) =>
    request<{ campaign: AirdropCampaign }>("/admin/campaigns", { adminKey, body: payload }),
  adminToggleCampaign: (adminKey: string, id: number) =>
    request<{ campaign: AirdropCampaign }>("/admin/campaigns/" + id + "/toggle", { adminKey, body: {} }),
  adminOps: (adminKey: string) =>
    request<AdminOpsSnapshot>("/admin/ops", { adminKey }),
  adminResolveReview: (adminKey: string, orderNo: string, payload: { action: "RELEASE_STOCK" | "MARK_VERIFIED"; paymentTxId?: string; note?: string }) =>
    request<{ order: Order }>("/admin/orders/" + encodeURIComponent(orderNo) + "/resolve-review", { adminKey, body: payload }),
  adminAuditLogs: (adminKey: string, limit = 50) =>
    request<{ logs: AuditLogEntry[] }>("/admin/audit-logs?limit=" + limit, { adminKey }),
  adminCreateSpu: (adminKey: string, payload: CreateSpuPayload) =>
    request<{ spu: Spu }>("/admin/catalog", { adminKey, body: payload }),
  adminUpsertRecipe: (adminKey: string, payload: UpsertRecipePayload) =>
    request<{ recipe: { targetSpuId: ItemId; materials: Recipe; active: boolean }; recipes: Record<number, Recipe> }>("/admin/recipes", { adminKey, body: payload }),
};

function orderPath(orderNo: string, action: string) {
  return "/orders/" + encodeURIComponent(orderNo) + "/" + action;
}

export function normalizeOrder(order: DashboardOrder): Order {
  return { orderNo: order.order_no, spuId: order.spu_id, serialNo: order.serial_no, status: order.status,
    amountMinor: order.amount_minor ?? Math.round(order.amount * 100), expiresAt: Number(order.payment_due_at) || null };
}
