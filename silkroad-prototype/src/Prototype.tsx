import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ArchiveIcon, ArrowRightIcon, BellIcon, BookmarkFilledIcon, BookmarkIcon, BoxIcon, CheckCircledIcon, ChevronLeftIcon, ChevronRightIcon,
  ClockIcon, CopyIcon, Cross1Icon, CubeIcon, DownloadIcon, EnterFullScreenIcon, LayersIcon, ListBulletIcon,
  MagicWandIcon, PaperPlaneIcon, PersonIcon,
} from "@radix-ui/react-icons";
import { BottomSheet, Carousel, KeyboardInput, MobileScroll, useKeyboard, useKeyboardInsets, useScreenPortal } from "./mobile";
import {
  api, ApiError, compactHash, demoCampaignCode, demoCode, isMock, loadSession, maskedPhone, normalizeOrder, phonePattern, saveSession,
  type AssetBenefit, type AssetOperationStatus, type Catalog,
  type Dashboard, type ExplorerLookupResult, type HistoricalOrder, type InboxMessage, type InboxPage, type ItemId,
  type LedgerAction, type LoginChallenge, type Order, type OrderStatus, type Session, type Spu,
  type SynthesisResult,
} from "./commerce";
import type { DisplayCollectible } from "./poster";

const AdminConsole = lazy(() => import("./AdminConsole"));

type Tab = "shop" | "collection" | "album" | "craft" | "ledger";
type Asset = { id: number; serial: number; item: ItemId; unopened: boolean; hash?: string };
type RecordType = "藏品发放" | "盲盒开启" | "藏品合成" | "藏品转赠";
type RecordEntry = { id: number; type: RecordType; item: ItemId; time: number; hash: string; recipient: string | null };
type ShowcaseSource = { type: "asset"; id: number } | { type: "badge" };
type HistoryFilter = "all" | Exclude<OrderStatus, "PAYMENT_REVIEW">;
type InboxTab = "messages" | "follows";
type RarityFilter = "ALL" | "UR" | "SSR" | "SR" | "N";
type AssetSort = "newest" | "serial" | "rarity";
type LedgerView = "mine" | "explorer";
type Panel = (
  | { type: "login"; item?: ItemId; followItem?: ItemId; inbox?: boolean }
  | { type: "product"; item: ItemId }
  | { type: "orders" }
  | { type: "order"; id: string; fromList?: boolean; fromHistory?: Order; messageOrder?: Order }
  | ShowcaseSource
  | { type: "transfer"; id: number; key: string }
  | { type: "craft"; item: ItemId; materials: Asset[]; key: string }
  | { type: "receipt"; id: number; messageReceipt?: RecordEntry }
  | { type: "reward"; reward: Pick<Asset, "item" | "serial">; newDiscovery: boolean; guaranteed?: boolean }
  | { type: "showcase" | "poster"; card: DisplayCollectible; back: ShowcaseSource }
  | { type: "account" | "history" | "admin" | "inbox" | "benefits" | "redeem" }
) & { fromInbox?: boolean };

const art = "/assets/silkroad/";
type StaticItemMeta = {
  title: string; short: string; kind: string; price: number; left: number; edition: number; image: string;
  series: string; issuer: string; empowerment: string; note: string;
};
const items: Record<number, StaticItemMeta> = {
  1: { title: "赛博敦煌·创世盲盒", short: "创世盲盒", kind: "盲盒", price: 29.9, left: 128, edition: 500, image: "blind-box",
    series: "丝路幻境第一季", issuer: "敦煌数字文创实验室", empowerment: "开启必得3D链上确权藏品 + 图鉴点亮进度",
    note: "开启盲盒后，将获得一件敦煌主题数字藏品。奖池包含九色神鹿、飞天乐伎及大漠驼铃。" },
  2: { title: "九色神鹿·流光典藏", short: "九色神鹿", kind: "SSR", price: 99, left: 18, edition: 50, image: "deer",
    series: "丝路幻境第一季", issuer: "敦煌数字文创实验室", empowerment: "线下艺术展VIP通行证 + 图鉴核心拼图",
    note: "灵感取自敦煌壁画中的九色鹿故事，以流金鹿角和矿物青色呈现。" },
  3: { title: "飞天乐伎·霓裳羽衣", short: "飞天乐伎", kind: "SR", price: 49, left: 52, edition: 150, image: "musician",
    series: "丝路幻境第一季", issuer: "敦煌数字文创实验室", empowerment: "合成工坊核心材料 + 图鉴SR拼图",
    note: "飞天反弹琵琶，飘带延展如壁画中的一段乐章。" },
  4: { title: "大漠驼铃·星辰行者", short: "大漠驼铃", kind: "N", price: 19.9, left: 104, edition: 300, image: "camel",
    series: "丝路幻境第一季", issuer: "敦煌数字文创实验室", empowerment: "合成工坊基础通缩材料 + 丝路文化纪念卡",
    note: "循着星光和驼铃穿过大漠，致意往来丝路的旅人。" },
  5: { title: "乾坤金龙·至尊图腾", short: "乾坤金龙", kind: "UR", price: 0, left: 11, edition: 20, image: "dragon",
    series: "创世合成限定", issuer: "丝路幻境元宇宙联盟", empowerment: "全平台最高荣誉图腾 + 实体典藏版画兑换权",
    note: "由两枚大漠驼铃和一枚飞天乐伎合成的限定藏品。" },
};
const fallbackSvgArt = "data:image/svg+xml;utf8," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" rx="24" fill="#171b2e"/><circle cx="100" cy="100" r="56" fill="none" stroke="#f4b743" stroke-width="3"/><polygon points="100,44 150,100 100,156 50,100" fill="#f4b743" fill-opacity="0.6"/></svg>'
);
const rarityRank: Record<string, number> = { UR: 5, SSR: 4, SR: 3, N: 2, BOX: 1, 盲盒: 1 };
const exhibit: ItemId[] = [2, 3, 4, 5];
const tabs = [
  { id: "shop", text: "发售", icon: ArchiveIcon },
  { id: "collection", text: "藏品", icon: LayersIcon },
  { id: "album", text: "图鉴", icon: BookmarkIcon },
  { id: "craft", text: "合成", icon: MagicWandIcon },
  { id: "ledger", text: "账本", icon: ListBulletIcon },
] as const;
const recordTypes = {
  MINT: "藏品发放", OPEN_BOX: "盲盒开启", SYNTHESIZE_BURN: "藏品合成", TRANSFER: "藏品转赠",
} satisfies Record<LedgerAction, RecordType>;
const orderLabels = {
  AWAITING_PAYMENT: "待支付", QUEUED_FOR_MINT: "发放中", COMPLETED: "已到账",
  PAYMENT_EXPIRED: "已过期", CANCELLED: "已取消", PAYMENT_REVIEW: "支付待核对",
} satisfies Record<OrderStatus, string>;
const isActiveOrder = (order: Order) => order.status === "AWAITING_PAYMENT" || order.status === "QUEUED_FOR_MINT";
const recordIcons = {
  藏品发放: CubeIcon, 盲盒开启: BoxIcon, 藏品合成: MagicWandIcon, 藏品转赠: PaperPlaneIcon,
} satisfies Record<RecordType, typeof CubeIcon>;
const panelSnaps: Record<Panel["type"], number> = {
  login: 0.75, product: 0.78, order: 0.75, orders: 0.55, asset: 0.8, transfer: 0.65,
  craft: 0.52, receipt: 0.55, reward: 0.68, badge: 0.5, account: 0.68,
  history: 0.84, showcase: 0.94, poster: 0.87, admin: 0.88, inbox: 0.86, benefits: 0.78, redeem: 0.56,
};
const emptyCollectionTitles = { 全部: "暂无藏品", 藏品: "暂无已开启藏品", 盲盒: "暂无待开启盲盒" };
const currency = (value: number) => `¥${value.toFixed(2)}`;
const serialLabel = (serial: number) => "#" + String(serial).padStart(4, "0");
const dateTime = (timestamp: number) => new Date(timestamp).toLocaleString("zh-CN", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
function countdown(milliseconds: number) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function messageFor(err: unknown) {
  return err instanceof ApiError ? err.message : "网络请求未完成，请稍后重试。";
}

function holdInputUntilClick(event: MouseEvent<HTMLButtonElement>) {
  // Moving the sheet on input blur before mouseup can move the button out from under the pointer.
  event.preventDefault();
}

function artSrc(item: ItemId, spu?: Spu) {
  const staticItem = items[item];
  if (staticItem) return art + staticItem.image + ".webp";
  return spu?.art_url || fallbackSvgArt;
}
function Art({ item, spu, className = "" }: { item: ItemId; spu?: Spu; className?: string }) {
  const label = items[item]?.short ?? spu?.title ?? `藏品 #${item}`;
  return <img className={`exhibit-art ${className}`} src={artSrc(item, spu)} alt={label} draggable={false} />;
}
function Price({ value }: { value?: number }) {
  return <b className="price">{value === undefined ? "—" : currency(value)}</b>;
}
function Rarity({ item, spu }: { item: ItemId; spu?: Spu }) {
  const rarity = spu?.rarity === "BOX" ? "盲盒" : spu?.rarity ?? items[item]?.kind ?? "N";
  return <span className="rarity" data-rarity={rarity}>{rarity}</span>;
}
function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return <div className="empty-state">{icon}<h2>{title}</h2>{children}</div>;
}
function OrderBanner({ order, spu, title, clock, onClick }: { order: Order; spu?: Spu; title: string; clock: number; onClick: () => void }) {
  const waiting = order.status === "AWAITING_PAYMENT";
  return <button className="order-banner" onClick={onClick}>
    <Art item={order.spuId} spu={spu} />
    <span className="order-copy">
      <strong>{title}</strong>
      <small>{orderLabels[order.status]}{waiting && ` · ${countdown((order.expiresAt ?? clock) - clock)}`}</small>
    </span>
    <span className="order-link">{waiting ? "继续支付" : "查看进度"} <ChevronRightIcon /></span>
  </button>;
}

export default function Prototype() {
  const [tab, setTab] = useState<Tab>("shop");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [session, setSession] = useState(loadSession);
  const sessionRef = useRef(session);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [inboxTab, setInboxTab] = useState<InboxTab>("messages");
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>("all");
  const [badgeUnread, setBadgeUnread] = useState(false);
  const [working, setWorking] = useState(false);
  const [opening, setOpening] = useState(false);
  const [loginChallenges, setLoginChallenges] = useState<Record<string, LoginChallenge>>({});
  const [checkout, setCheckout] = useState<{ orderNo: string; qrCode?: string; error?: string } | null>(null);
  const action = useRef<symbol | null>(null);
  const purchaseKeys = useRef<Partial<Record<ItemId, string>>>({});
  const openingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshSequence = useRef(0);
  const appliedSequence = useRef(0);
  const checkoutSequence = useRef(0);
  const lastBadge = useRef<boolean | null>(null);
  const lastOrders = useRef<Order[]>([]);
  const appRef = useRef<HTMLElement>(null);
  const scrollPositions = useRef<Partial<Record<Tab, number>>>({});
  const [notice, setNotice] = useState<{ id: number; text: string } | null>(null);
  const nextNoticeId = useRef(1);
  const noticeId = notice?.id;
  const [filter, setFilter] = useState<"全部" | "藏品" | "盲盒">("全部");
  const [rarityFilter, setRarityFilter] = useState<RarityFilter>("ALL");
  const [assetSort, setAssetSort] = useState<AssetSort>("newest");
  const [assetQuery, setAssetQuery] = useState("");
  const [recordFilter, setRecordFilter] = useState<"全部" | RecordType>("全部");
  const [ledgerView, setLedgerView] = useState<LedgerView>("mine");
  const [clock, setClock] = useState(Date.now());
  const keyboard = useKeyboard();
  const { bottomInset } = useKeyboardInsets();
  const { screenRef } = useScreenPortal();

  const profile = session?.user.phone ?? "";
  const collectorName = dashboard?.user.real_name || (profile ? "数字藏家_" + profile.slice(-4) : "");
  const walletAddress = dashboard?.user.wallet_address ?? "";
  const benefits = dashboard?.benefits ?? [];
  const unreadCount = dashboard?.inbox?.unreadCount ?? 0;
  const followed = dashboard?.inbox?.followedSpuIds ?? [];
  const recipes = catalog?.recipes;
  const assets: Asset[] = (dashboard?.assets ?? []).filter(value => value.status !== "BURNED")
    .map(value => ({
      id: value.id, item: value.spu_id, serial: value.serial_no, unopened: value.status === "UNOPENED",
      hash: value.tx_hash || dashboard?.records.find(record => record.asset_id === value.id)?.tx_hash,
    }));
  const badgeUnlocked = Boolean(dashboard?.user.sbt_badge_unlocked);
  const openedBoxes = dashboard?.user.opened_box_count ?? 0;
  const albumMask = dashboard?.user.album_mask ?? 0;
  const discovered = exhibit.filter(item => albumMask & (1 << (item - 2)));
  const orders = (dashboard?.orders ?? []).map(normalizeOrder);
  const activeOrders = orders.filter(isActiveOrder);
  const highlightedOrder = activeOrders.find(order => order.status === "AWAITING_PAYMENT") ?? activeOrders[0];
  const product = (item: ItemId) => catalog?.spus.find(value => value.id === item);
  const itemTitle = (item: ItemId) => product(item)?.title ?? items[item]?.title ?? `数字藏品 #${item}`;
  const itemShort = (item: ItemId) => items[item]?.short ?? product(item)?.title ?? `藏品 #${item}`;
  const itemRarity = (item: ItemId) => product(item)?.rarity ?? items[item]?.kind ?? "N";
  const itemNote = (item: ItemId) => product(item)?.description ?? items[item]?.note ?? "链上数字文创藏品";
  const itemSeries = (item: ItemId) => product(item)?.series ?? items[item]?.series ?? "丝路幻境";
  const itemIssuer = (item: ItemId) => product(item)?.issuer ?? items[item]?.issuer ?? "敦煌数字文创实验室";
  const itemEmpowerment = (item: ItemId) => product(item)?.empowerment ?? items[item]?.empowerment ?? "";
  const marketList = catalog ? catalog.spus.filter(spu => spu.price > 0 && spu.id !== 1).map(spu => spu.id) : [2, 3, 4];
  const recipeList = catalog ? Object.keys(catalog.recipes).map(Number).filter(id => (catalog.recipes[id]?.length ?? 0) > 0) : [3, 5];
  const normalizedAssetQuery = assetQuery.trim().toLowerCase();
  const visibleAssets = assets
    .filter(value => filter === "全部" || value.unopened === (filter === "盲盒"))
    .filter(value => {
      if (rarityFilter === "ALL") return true;
      return itemRarity(value.item) === rarityFilter;
    })
    .filter(value => {
      if (!normalizedAssetQuery) return true;
      const title = itemTitle(value.item).toLowerCase();
      const serial = serialLabel(value.serial).toLowerCase();
      return title.includes(normalizedAssetQuery) || serial.includes(normalizedAssetQuery) || String(value.serial).includes(normalizedAssetQuery);
    })
    .slice()
    .sort((a, b) => {
      if (assetSort === "serial") return a.serial - b.serial || b.id - a.id;
      if (assetSort === "rarity") {
        const ra = rarityRank[itemRarity(a.item)] ?? 0;
        const rb = rarityRank[itemRarity(b.item)] ?? 0;
        return rb - ra || b.id - a.id;
      }
      return b.id - a.id;
    });
  const records: RecordEntry[] = (dashboard?.records ?? []).map(value => ({
    id: value.id, type: recordTypes[value.action], item: value.spu_id, time: Date.parse(value.created_at),
    hash: value.tx_hash, recipient: value.recipient_masked,
  }));
  const visibleRecords = records.filter(value => recordFilter === "全部" || value.type === recordFilter);
  const order = panel?.type === "order" ? orders.find(value => value.orderNo === panel.id) ?? panel.fromHistory ?? panel.messageOrder : undefined;
  const awaitingOrderNo = order?.status === "AWAITING_PAYMENT" ? order.orderNo : undefined;
  const asset = panel?.type === "asset" || panel?.type === "transfer" ? assets.find(value => value.id === panel.id) : undefined;
  const receipt = panel?.type === "receipt" ? panel.messageReceipt ?? records.find(value => value.id === panel.id) : undefined;

  const showNotice = useCallback((text: string) => {
    setNotice({ id: nextNoticeId.current++, text });
  }, []);

  const resetSession = useCallback(() => {
    sessionRef.current = null;
    saveSession(null);
    action.current = null;
    purchaseKeys.current = {};
    lastBadge.current = null;
    lastOrders.current = [];
    if (openingTimer.current !== null) clearTimeout(openingTimer.current);
    openingTimer.current = null;
    setWorking(false);
    setOpening(false);
    setSession(null);
    setDashboard(null);
    setCheckout(null);
    setBadgeUnread(false);
    setHistoryFilter("all");
    setInboxTab("messages");
    setFilter("全部");
    setRarityFilter("ALL");
    setAssetSort("newest");
    setAssetQuery("");
    setRecordFilter("全部");
    setLedgerView("mine");
    setLoginChallenges({});
    setPanel(null);
  }, []);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const token = sessionRef.current?.token;
    const sequence = ++refreshSequence.current;
    const [sales, account] = await Promise.allSettled([
      api.catalog(signal),
      token ? api.dashboard(token, signal) : Promise.resolve(null),
    ]);
    if (signal?.aborted || token !== sessionRef.current?.token || sequence < appliedSequence.current) return;
    appliedSequence.current = sequence;
    setClock(Date.now());
    if (sales.status === "fulfilled") setCatalog(sales.value);
    if (account.status === "fulfilled") {
      const next = account.value;
      if (next && lastOrders.current.some(previous => previous.status === "QUEUED_FOR_MINT" &&
        next.orders.some(value => value.order_no === previous.orderNo && value.status === "COMPLETED"))) {
        showNotice("藏品已到账");
      }
      lastOrders.current = next?.orders.map(normalizeOrder) ?? [];
      setDashboard(next);
      return next;
    } else if (account.reason instanceof ApiError && account.reason.status === 401) {
      resetSession();
      showNotice("登录凭证无效或已过期，请重新登录");
    }
  }, [resetSession, showNotice]);

  useEffect(() => {
    const controller = new AbortController();
    let syncing = false;
    async function sync() {
      if (syncing) return;
      syncing = true;
      try { await refresh(controller.signal); }
      finally { syncing = false; }
    }
    void sync();
    const timer = setInterval(() => { void sync(); }, isMock ? 500 : 3000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [session?.token, refresh]);

  const fetchCheckout = useCallback(async (token: string, orderNo: string) => {
    const sequence = ++checkoutSequence.current;
    try {
      const checkout = await api.checkout(token, orderNo);
      if (sessionRef.current?.token === token && sequence === checkoutSequence.current) {
        setCheckout({ orderNo, qrCode: checkout.qrCode });
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        try { await api.payment(token, orderNo); } catch { /* Refresh below syncs current state. */ }
        await refresh();
      }
      if (sessionRef.current?.token === token && sequence === checkoutSequence.current) {
        setCheckout({ orderNo, error: messageFor(err) });
      }
    }
  }, [refresh]);

  useEffect(() => {
    if (awaitingOrderNo && session) void fetchCheckout(session.token, awaitingOrderNo);
  }, [awaitingOrderNo, fetchCheckout, session]);

  const hasAwaitingPayment = !isMock && (activeOrders.some(item => item.status === "AWAITING_PAYMENT") || order?.status === "AWAITING_PAYMENT");
  useEffect(() => {
    if (!hasAwaitingPayment) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasAwaitingPayment]);

  const awaitingCheckoutReady = checkout?.orderNo === awaitingOrderNo && Boolean(checkout?.qrCode);
  const awaitingExpired = order?.status === "AWAITING_PAYMENT" && order.expiresAt !== null && order.expiresAt <= clock;
  useEffect(() => {
    const token = session?.token;
    if (isMock || !awaitingOrderNo || !token || (!awaitingCheckoutReady && !awaitingExpired)) return;
    const controller = new AbortController();
    const check = async () => {
      try {
        await api.payment(token, awaitingOrderNo, controller.signal);
        if (!controller.signal.aborted) await refresh(controller.signal);
      } catch { /* The dashboard continues polling while the payment provider is unavailable. */ }
    };
    if (awaitingExpired) void check();
    if (!awaitingCheckoutReady) return () => { controller.abort(); };
    const timer = setInterval(() => { void check(); }, 10_000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [awaitingOrderNo, awaitingCheckoutReady, awaitingExpired, refresh, session]);

  useEffect(() => {
    if (!dashboard) return;
    const previous = lastBadge.current;
    lastBadge.current = badgeUnlocked;
    if (badgeUnlocked && previous === false) {
      setBadgeUnread(tab !== "album");
      showNotice("已解锁「创世大藏家」勋章");
    }
  }, [badgeUnlocked, dashboard, showNotice, tab]);

  useEffect(() => () => {
    action.current = null;
    if (openingTimer.current !== null) clearTimeout(openingTimer.current);
    openingTimer.current = null;
  }, []);

  useLayoutEffect(() => {
    const scroll = appRef.current?.querySelector<HTMLElement>('[data-testid="mobile-scroll"]');
    if (!scroll) return;
    scroll.scrollTop = scrollPositions.current[tab] ?? 0;
    const remember = () => { scrollPositions.current[tab] = scroll.scrollTop; };
    scroll.addEventListener("scroll", remember, { passive: true });
    return () => scroll.removeEventListener("scroll", remember);
  }, [tab]);

  useEffect(() => {
    if (noticeId === undefined) return;
    const timer = setTimeout(() => {
      setNotice(current => current?.id === noticeId ? null : current);
    }, 2400);
    return () => clearTimeout(timer);
  }, [noticeId]);

  function show(next: Panel | null) {
    keyboard.hide();
    setPanel(next);
  }

  function navigate(next: Tab) {
    show(null);
    if (next === "album") setBadgeUnread(false);
    setTab(next);
  }

  function viewCollection() {
    setFilter("全部");
    setRarityFilter("ALL");
    setAssetSort("newest");
    setAssetQuery("");
    scrollPositions.current.collection = 0;
    if (tab === "collection") {
      const scroll = appRef.current?.querySelector<HTMLElement>('[data-testid="mobile-scroll"]');
      if (scroll) scroll.scrollTop = 0;
    }
    navigate("collection");
  }

  const soldOut = (item: ItemId) => product(item)?.available_stock === 0;
  const preview = (item: ItemId) => product(item)?.release_state === "PREVIEW";
  const purchaseDisabled = (item: ItemId) => working || !product(item) || preview(item) || soldOut(item);
  const purchaseLabel = (item: ItemId, available = "立即购买") => preview(item) ? "尚未发售" : soldOut(item) ? "已售罄" : available;
  const medal: DisplayCollectible = {
    title: "创世大藏家", art: art + "medal.webp", rarity: "UR", serial: "SBT #101", edition: "每账户限 1 枚",
    description: "以敦煌藻井同心纹样为灵感。集齐第一季四件藏品后解锁，作为不可转赠的永久纪念。",
    series: "丝路幻境 · 第一季", issuer: "丝路幻境元宇宙联盟",
    hash: dashboard?.user.sbt_tx_hash || undefined, badge: true,
  };
  const assetRarity = asset ? itemRarity(asset.item) : "N";
  const displayRarity: DisplayCollectible["rarity"] =
    assetRarity === "UR" || assetRarity === "SSR" || assetRarity === "SR" ? assetRarity : "N";
  const assetCard: DisplayCollectible | undefined = asset && !asset.unopened ? {
    title: itemTitle(asset.item), art: artSrc(asset.item, product(asset.item)),
    rarity: displayRarity,
    serial: serialLabel(asset.serial), edition: product(asset.item)?.total_supply?.toLocaleString("zh-CN") ?? "—",
    description: itemNote(asset.item),
    series: itemSeries(asset.item),
    issuer: itemIssuer(asset.item),
    hash: asset.hash,
  } : undefined;
  const stockLabel = (item: ItemId) => {
    const spu = product(item);
    if (!spu) return "库存加载中";
    return preview(item) ? `发售预告 · 限量 ${spu.total_supply} 份` : `余 ${spu.available_stock} / ${spu.total_supply}`;
  };

  async function runAction(work: (token: string, current: () => boolean) => Promise<void>) {
    const token = sessionRef.current?.token;
    if (!token || action.current) return;
    const operation = Symbol();
    action.current = operation;
    setWorking(true);
    const current = () => action.current === operation && sessionRef.current?.token === token;
    try {
      await work(token, current);
    } catch (err) {
      if (!current()) return;
      if (err instanceof ApiError && err.status === 401) resetSession();
      else void refresh();
      showNotice(messageFor(err));
    } finally {
      if (current()) {
        action.current = null;
        setWorking(false);
      }
    }
  }

  function purchase(item: ItemId, backToHistory = false) {
    if (!sessionRef.current) return show({ type: "login", item });
    return runAction(async (token, current) => {
      const key = purchaseKeys.current[item] ??= crypto.randomUUID();
      let created: Order;
      try { created = await api.purchase(token, item, key); }
      catch (err) {
        if (current() && err instanceof ApiError && err.status >= 400 && err.status < 500) delete purchaseKeys.current[item];
        throw err;
      }
      if (!current()) return;
      delete purchaseKeys.current[item];
      await refresh();
      if (current()) show({ type: "order", id: created.orderNo, fromHistory: backToHistory ? created : undefined });
    });
  }

  function startInbox() {
    setInboxTab("messages");
    show(sessionRef.current ? { type: "inbox" } : { type: "login", inbox: true });
  }

  function updateFollow(item: ItemId, value: boolean) {
    if (!sessionRef.current) return show({ type: "login", followItem: item });
    return runAction(async (token, current) => {
      await api.follow(token, item, value);
      await refresh();
      if (current()) showNotice(value ? "已关注，将收到上新和补货提醒" : "已取消关注");
    });
  }

  function readThrough(throughId: number) {
    return runAction(async token => {
      await api.readMessages(token, throughId);
      await refresh();
    });
  }

  function openMessage(message: InboxMessage) {
    return runAction(async (token, current) => {
      let latest: Dashboard | null | undefined;
      if (message.readAt === null) {
        await api.readMessage(token, message.id);
        latest = await refresh();
      }
      if (!current()) return;
      if (message.kind === "ORDER_RECEIVED") {
        const latestOrders = latest ? latest.orders.map(normalizeOrder) : orders;
        const target = latestOrders.find(value => value.orderNo === message.target) ?? await api.payment(token, message.target);
        if (current()) show({ type: "order", id: target.orderNo, messageOrder: target, fromInbox: true });
      } else if (message.kind === "TRANSFER_RECEIVED" || message.kind === "SYNTHESIS_COMPLETED" || message.kind === "AIRDROP_RECEIVED") {
        const targetId = Number(message.target);
        const transferMessage = message.kind === "TRANSFER_RECEIVED";
        const recordType = transferMessage ? "藏品转赠" : message.kind === "AIRDROP_RECEIVED" ? "藏品发放" : "藏品合成";
        const recordAction = transferMessage ? "TRANSFER" : message.kind === "AIRDROP_RECEIVED" ? "MINT" : "SYNTHESIZE_BURN";
        const hasAsset = latest ? latest.assets.some(value => value.id === targetId && value.status !== "BURNED")
          : assets.some(value => value.id === targetId);
        const proofId = latest ? latest.records.find(value => value.action === recordAction && value.tx_hash === message.proofHash)?.id
          : records.find(value => value.type === recordType && value.hash === message.proofHash)?.id;
        if (hasAsset) show({ type: "asset", id: targetId, fromInbox: true });
        else if (proofId) show({ type: "receipt", id: proofId, fromInbox: true });
        else if (message.spuId && message.proofHash) show({ type: "receipt", id: message.id, fromInbox: true, messageReceipt: {
          id: message.id, type: recordType, item: message.spuId, time: message.createdAt, hash: message.proofHash,
          recipient: transferMessage ? maskedPhone(sessionRef.current?.user.phone ?? "") : null,
        } });
        else showNotice("这件藏品已不在当前收藏中");
      } else if (message.kind === "BENEFIT_REDEEMED") {
        const targetId = Number(message.target);
        if (assets.some(value => value.id === targetId)) show({ type: "asset", id: targetId, fromInbox: true });
        else show({ type: "benefits", fromInbox: true });
      } else if (message.kind === "BADGE_UNLOCKED") {
        setBadgeUnread(false);
        show({ type: "badge", fromInbox: true });
      } else if (message.spuId) {
        show({ type: "product", item: message.spuId, fromInbox: true });
      }
    });
  }

  function signIn(next: Session) {
    sessionRef.current = next;
    saveSession(next);
    setSession(next);
    if (panel?.type === "login") {
      if (panel.item) { void purchase(panel.item); return; }
      if (panel.inbox) { show({ type: "inbox" }); return; }
      if (panel.followItem) {
        show({ type: "product", item: panel.followItem });
        void updateFollow(panel.followItem, true);
        return;
      }
    }
    show(null);
  }

  function signOut() {
    keyboard.hide();
    resetSession();
    showNotice("已退出登录");
  }

  function cancelOrder(order: Order) {
    return runAction(async (token, current) => {
      const result = await api.cancel(token, order.orderNo);
      await refresh();
      if (!current()) return;
      if (result.status === "CANCELLED") {
        if (panel?.type === "order" && panel.fromHistory) show({ type: "history" });
        else show(panel?.type === "order" && panel.fromList && activeOrders.length > 1 ? { type: "orders" } : null);
        showNotice("订单已取消，库存已释放");
      }
    });
  }

  function settle(order: Order) {
    return runAction(async token => {
      await api.simulatePayment(token, order.orderNo);
      await refresh();
    });
  }

  function ownedAssets(item: ItemId) {
    return assets.filter(value => value.item === item && !value.unopened);
  }

  function canCraft(item: ItemId) {
    const recipe = recipes?.[item];
    return !soldOut(item) && Boolean(recipe?.length && recipe.every(material => ownedAssets(material.spuId).length >= material.count));
  }

  function requestCraft(item: ItemId) {
    if (!profile) return show({ type: "login" });
    const recipe = recipes?.[item];
    if (!recipe || !canCraft(item)) return;
    const materials = recipe.flatMap(material => ownedAssets(material.spuId).slice(0, material.count));
    show({ type: "craft", item, materials, key: crypto.randomUUID() });
  }

  async function pollAssetOperation(token: string, operationId: string, current: () => boolean): Promise<AssetOperationStatus | null> {
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise<void>(resolve => setTimeout(resolve, 1500));
      if (!current()) return null;
      const status = await api.assetOperation(token, operationId);
      if (!current()) return null;
      if (status.state !== "PENDING") return status;
    }
    return null;
  }

  function craft({ item, materials, key }: Extract<Panel, { type: "craft" }>) {
    return runAction(async (token, current) => {
      if (!materials.every(material => ownedAssets(material.item).some(value => value.id === material.id))) {
        throw new ApiError(409, "合成材料不足或已不可用");
      }
      let result: SynthesisResult;
      try {
        result = await api.synthesize(token, item, materials.map(value => value.id), key);
      } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        const op = err.data as AssetOperationStatus | undefined;
        if (err.status === 503 && op?.operationId) {
          showNotice("操作已受理，正在确认链上结果…");
          const settled = await pollAssetOperation(token, op.operationId, current);
          if (!current()) return;
          if (settled?.state === "COMPLETED" && settled.result && typeof (settled.result as Partial<SynthesisResult>).serialNo === "number") {
            result = settled.result as SynthesisResult;
          } else if (settled?.state === "FAILED") {
            setPanel(p => p?.type === "craft" ? { ...p, key: crypto.randomUUID() } : p);
            throw new ApiError(409, "链上交易已回滚，已释放预留，请重新发起操作", settled);
          } else {
            throw err;
          }
        } else {
          if (err.status === 409 && op?.state === "FAILED") {
            setPanel(p => p?.type === "craft" ? { ...p, key: crypto.randomUUID() } : p);
          }
          throw err;
        }
      }
      await refresh();
      if (current()) show({ type: "reward", reward: { item, serial: result.serialNo }, newDiscovery: !discovered.includes(item) });
    });
  }

  function openBox(value: Asset) {
    if (!value.unopened || action.current) return;
    return runAction(async (token, current) => {
      setOpening(true);
      try {
        await new Promise<void>(resolve => {
          openingTimer.current = setTimeout(() => { openingTimer.current = null; resolve(); }, 900);
        });
        if (!current()) return;
        const result = await api.open(token, value.id);
        await refresh();
        if (current()) show({
          type: "reward", reward: { item: result.spu.id, serial: result.serialNo },
          newDiscovery: !discovered.includes(result.spu.id), guaranteed: result.isPityTriggered,
        });
      } finally {
        if (current()) setOpening(false);
      }
    });
  }

  function transfer(value: Asset, recipient: string, key: string) {
    return runAction(async (token, current) => {
      try {
        await api.transfer(token, value.id, recipient, key);
      } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        const op = err.data as AssetOperationStatus | undefined;
        if (err.status === 503 && op?.operationId) {
          showNotice("操作已受理，正在确认链上结果…");
          const settled = await pollAssetOperation(token, op.operationId, current);
          if (!current()) return;
          if (settled?.state === "FAILED") {
            setPanel(p => p?.type === "transfer" ? { ...p, key: crypto.randomUUID() } : p);
            throw new ApiError(409, "链上交易已回滚，已释放预留，请重新发起操作", settled);
          }
          if (settled?.state !== "COMPLETED") throw err;
        } else {
          if (err.status === 409 && op?.state === "FAILED") {
            setPanel(p => p?.type === "transfer" ? { ...p, key: crypto.randomUUID() } : p);
          }
          throw err;
        }
      }
      await refresh();
      if (current()) {
        show(null);
        showNotice("转赠已完成");
      }
    });
  }

  function claimBenefit(assetId: number) {
    return runAction(async (token, current) => {
      await api.claimBenefit(token, assetId);
      await refresh();
      if (current()) showNotice("权益凭证已生成");
    });
  }

  function updateCollectorName(realName: string) {
    return runAction(async (token, current) => {
      await api.updateProfile(token, realName);
      await refresh();
      if (current()) showNotice("藏家昵称已更新");
    });
  }

  function redeemAirdrop(code: string) {
    return runAction(async (token, current) => {
      const res = await api.redeemCampaign(token, code);
      await refresh();
      if (current()) {
        showNotice("空投领取成功！");
        show({ type: "reward", reward: { item: res.spu.id, serial: res.serialNo }, newDiscovery: !discovered.includes(res.spu.id) });
      }
    });
  }

  const title = panel
    ? { login: "手机号登录", product: panel.type === "product" ? itemTitle(panel.item) : "藏品", order: order?.status === "AWAITING_PAYMENT" ? "微信扫码支付" : order ? orderLabels[order.status] : "订单",
        orders: "进行中的订单", asset: asset ? itemTitle(asset.item) : "藏品详情", transfer: "转赠藏品", craft: "确认合成", receipt: "存证详情",
        reward: "获得新藏品", badge: "创世大藏家", account: "我的账号", history: "我的订单", admin: "运营演示台",
        showcase: "全屏鉴赏", poster: "收藏卡预览", inbox: "站内消息", benefits: "我的权益", redeem: "口令空投" }[panel.type]
    : "";

  return (
    <section ref={appRef} className="silkroad" aria-label="丝路幻境" data-active-order={Boolean(highlightedOrder)} data-commerce-mode={isMock ? "mock" : "api"}>
      <header className="app-header">
        <div className="header-caravan" aria-hidden="true" />
        <button className="wordmark" onClick={() => navigate("shop")} aria-label="丝路幻境首页">丝路幻境</button>
        <div className="header-actions">
          <button className="inbox-trigger" aria-label={unreadCount ? `站内消息，${unreadCount} 条未读` : "站内消息"} onClick={startInbox}>
            <BellIcon aria-hidden="true" />
            {unreadCount > 0 && <span className="inbox-dot" aria-hidden="true" />}
          </button>
          <button className="profile-button" onClick={() => show(profile ? { type: "account" } : { type: "login" })}>
            {profile ? <><PersonIcon />我的账号</> : "登录"}
          </button>
        </div>
      </header>

      {highlightedOrder && <aside className="order-strip" aria-label="进行中的订单">
        <OrderBanner order={highlightedOrder} spu={product(highlightedOrder.spuId)} title={itemTitle(highlightedOrder.spuId)} clock={clock} onClick={() => show({ type: "order", id: highlightedOrder.orderNo })} />
        {activeOrders.length > 1 && <button className="order-more" aria-label="查看全部进行中订单" onClick={() => show({ type: "orders" })}>+{activeOrders.length - 1}</button>}
      </aside>}

      <MobileScroll className="exhibit-scroll" key={tab}>
        <main className={`screen-body screen-${tab}`}>
          {tab === "shop" && <>
            <h1 className="show-heading">第一季发售</h1>
            <button className="hero-button" aria-label="查看创世盲盒详情" onClick={() => show({ type: "product", item: 1 })}>
              <Art item={1} spu={product(1)} />
              <span className="hero-series" aria-hidden="true">{itemSeries(1)}</span>
            </button>
            <section className="featured-info">
              <h2>{itemTitle(1)}</h2>
              <p className="muted">{stockLabel(1)}</p>
              {product(1) && !preview(1) && <div className="stock-meter" data-low={product(1)!.available_stock / product(1)!.total_supply <= 0.2} aria-hidden="true">
                <span style={{ width: `${Math.min(100, Math.round((product(1)!.available_stock / product(1)!.total_supply) * 100))}%` }} />
              </div>}
              {profile && <div className="pity-banner">已开盒 {openedBoxes} 次 · 距第 5 抽保底还差 {5 - (openedBoxes % 5)} 次</div>}
              <div className="featured-action">
                <Price value={product(1)?.price} />
                <button className="gold-button" disabled={purchaseDisabled(1)} onClick={() => purchase(1)}>{purchaseLabel(1)}</button>
              </div>
            </section>
            <div className="market-list">
              {marketList.map(item => <button className="market-card" key={item} onClick={() => show({ type: "product", item })}>
                <Art item={item} spu={product(item)} />
                <span className="market-copy">
                  <strong>{itemTitle(item)}</strong>
                  <span className="market-meta">
                    <Rarity item={item} spu={product(item)} />
                    {preview(item) && <span className="preview-pill">即将发售</span>}
                    <small className="muted">{stockLabel(item)}</small>
                  </span>
                  <Price value={product(item)?.price} />
                </span>
              </button>)}
            </div>
            <p className="compliance-note">数字文创藏品基于链上技术确权 · 仅供个人收藏与无偿转赠，严禁二次炒作</p>
          </>}

          {tab === "collection" && <>
            <h1 className="show-heading">我的藏品</h1>
            {profile && <div className="filter-row" aria-label="藏品筛选">
              {(["全部", "藏品", "盲盒"] as const).map(value => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value}</button>)}
            </div>}
            {profile && assets.length > 0 && <div className="collection-tools">
              <div className="collection-search-row">
                <KeyboardInput aria-label="搜索藏品" value={assetQuery} placeholder="搜索藏品名称或编号"
                  onBlur={() => keyboard.hide()} onChange={event => setAssetQuery(event.target.value)} />
                <button type="button" className="sort-chip" onClick={() => setAssetSort(s => s === "newest" ? "serial" : s === "serial" ? "rarity" : "newest")}>
                  排序：{assetSort === "newest" ? "最新" : assetSort === "serial" ? "编号" : "稀有度"}
                </button>
              </div>
              <div className="filter-row rarity-filters" role="group" aria-label="稀有度筛选">
                {(["ALL", "UR", "SSR", "SR", "N"] as const).map(r => (
                  <button key={r} aria-pressed={rarityFilter === r} onClick={() => setRarityFilter(r)}>
                    {r === "ALL" ? "全部稀有度" : r}
                  </button>
                ))}
              </div>
            </div>}
            {!profile ? <Empty icon={<CubeIcon />} title="登录查看藏品">
              <button className="gold-button" onClick={() => show({ type: "login" })}>手机号登录</button>
            </Empty> : visibleAssets.length === 0 ? <Empty icon={<CubeIcon />} title={emptyCollectionTitles[filter]}>
              <button className="quiet-button" onClick={() => {
                if (rarityFilter !== "ALL" || assetQuery) { setRarityFilter("ALL"); setAssetQuery(""); }
                else navigate("shop");
              }}>{rarityFilter !== "ALL" || assetQuery ? "清除筛选条件" : <>查看本期发售 <ArrowRightIcon /></>}</button>
            </Empty> : <div className="card-grid">
              {visibleAssets.map(value => {
                const rarity = itemRarity(value.item) === "BOX" ? "盲盒" : itemRarity(value.item);
                const benefit = !value.unopened ? benefits.find(b => b.assetId === value.id) : undefined;
                return <button className="collection-card" key={value.id} onClick={() => show({ type: "asset", id: value.id })}>
                  <span className="card-rarity" data-rarity={rarity}>{rarity}</span>
                  {benefit && <span className="card-benefit" data-status={benefit.status}>{benefit.status === "REDEEMED" ? "已核销" : "权益码"}</span>}
                  <Art item={value.item} spu={product(value.item)} />
                  <strong>{itemTitle(value.item)}</strong>
                  <small>{value.unopened ? "待开启" : serialLabel(value.serial)} <ChevronRightIcon /></small>
                </button>;
              })}
            </div>}
          </>}

          {tab === "album" && <>
            <h1 className="show-heading">创世图鉴</h1>
            <button className="badge-card" data-unlocked={badgeUnlocked} onClick={() => show({ type: "badge" })}>
              <img src={art + "medal.webp"} alt="创世大藏家勋章" />
              <span>
                <span className="badge-title-row"><strong>创世大藏家</strong><b className="badge-percent">{Math.round((discovered.length / 4) * 100)}%</b></span>
                <small>{badgeUnlocked ? "勋章已解锁" : `已收录 ${discovered.length} / 4 件藏品`}</small>
                <progress value={discovered.length} max={4} aria-label="图鉴收录进度" />
              </span>
              <ChevronRightIcon />
            </button>
            <div className="card-grid">
              {exhibit.map(item => <button key={item} className="collection-card" onClick={() => show({ type: "product", item })}>
                <Art item={item} className={discovered.includes(item) ? "" : "undiscovered"} />
                <strong>{itemTitle(item)}</strong>
                <small>{discovered.includes(item) ? "已收录" : "待收录"} <ChevronRightIcon /></small>
              </button>)}
            </div>
          </>}

          {tab === "craft" && <>
            <h1 className="show-heading">合成工坊</h1>
            <div className="recipe-list">{recipeList.map(item =>
              <section className="recipe-card" key={item}>
                <button type="button" className="recipe-art-btn" aria-label={"查看" + itemTitle(item) + "详情"} onClick={() => show({ type: "product", item })}>
                  <Art item={item} spu={product(item)} />
                </button>
                <div className="recipe-content">
                  <h2>{itemTitle(item)}</h2>
                  <div className="materials">{recipes?.[item]?.map(material => {
                    const count = ownedAssets(material.spuId).length;
                    const ready = Boolean(profile) && count >= material.count;
                    return <span key={material.spuId} data-ready={ready}>
                      <Art item={material.spuId} spu={product(material.spuId)} />
                      <span>{itemShort(material.spuId)}{profile && !ready && <em className="shortage-tag">缺 {material.count - count}</em>}</span>
                      <b>{profile ? count : "-"} / {material.count}</b>
                    </span>;
                  })}</div>
                  <button className={canCraft(item) ? "gold-button" : "secondary-button"} disabled={Boolean(profile) && !canCraft(item)}
                    onClick={() => requestCraft(item)}>
                    {!profile ? "登录查看材料" : soldOut(item) ? "已售罄" : canCraft(item) ? "合成藏品" : "材料不足"}
                  </button>
                </div>
              </section>
            )}</div>
          </>}

          {tab === "ledger" && <>
            <h1 className="show-heading">存证账本</h1>
            <div className="inbox-tabs ledger-view-tabs" role="group" aria-label="账本视图">
              <button aria-pressed={ledgerView === "mine"} onClick={() => setLedgerView("mine")}>我的存证</button>
              <button aria-pressed={ledgerView === "explorer"} onClick={() => setLedgerView("explorer")}>链上验真</button>
            </div>
            {ledgerView === "mine" ? <>
              <div className="filter-row ledger-filters" aria-label="存证类型筛选">
                {(["全部", "藏品发放", "盲盒开启", "藏品合成", "藏品转赠"] as const).map(value =>
                  <button key={value} onClick={() => setRecordFilter(value)} aria-pressed={recordFilter === value}>{value === "全部" ? value : value.slice(2)}</button>
                )}
              </div>
              {visibleRecords.length ? <div className="record-list">
                {visibleRecords.map(value => {
                  const Icon = recordIcons[value.type];
                  return <button className="record" key={value.id} onClick={() => show({ type: "receipt", id: value.id })}>
                    <span className="record-icon" aria-hidden="true"><Icon /></span>
                    <span><strong>{itemTitle(value.item)}</strong><small>{value.type} · {dateTime(value.time)}</small></span>
                    <ChevronRightIcon />
                  </button>;
                })}
              </div> : <Empty icon={<ListBulletIcon />} title="暂无存证记录">
                {!profile && <button className="quiet-button" onClick={() => show({ type: "login" })}>登录查看 <ArrowRightIcon /></button>}
              </Empty>}
            </> : <ExplorerPanel sampleHash={records[0]?.hash} onNotice={showNotice} />}
          </>}
        </main>
      </MobileScroll>

      <nav className="app-tabs" aria-label="主要页面" hidden={keyboard.visible}>
        {tabs.map(({ id, text, icon: Icon }) => <button key={id} aria-current={tab === id ? "page" : undefined}
          aria-label={id === "album" && badgeUnread ? "图鉴，有未读勋章" : undefined} onClick={() => navigate(id)}>
          <span className="tab-icon"><Icon />{id === "album" && badgeUnread && <span className="unread-dot" aria-hidden="true" />}</span>{text}
        </button>)}
      </nav>
      {notice && screenRef.current && createPortal(
        <div key={notice.id} role="status" className="toast" style={{ bottom: bottomInset + (keyboard.visible ? 16 : 64) }}>{notice.text}</div>,
        screenRef.current,
      )}

      <BottomSheet open={Boolean(panel)} onOpenChange={open => { if (!open && !opening) show(null); }}
        title={title} description={isMock ? "丝路幻境演示" : "丝路幻境"} snap={panel ? panelSnaps[panel.type] : undefined}>
        {panel && <div className="panel-body">
          <button aria-label="关闭面板" className="sheet-close" disabled={opening}
            onMouseDown={panel.type === "admin" || panel.type === "account" || panel.type === "redeem" ? holdInputUntilClick : undefined} onClick={() => show(null)}><Cross1Icon /></button>
          {panel.type === "transfer" && <button className="sheet-back" aria-label="返回藏品详情" onClick={() => show({ type: "asset", id: panel.id, fromInbox: panel.fromInbox })}><ChevronLeftIcon /></button>}
          {panel.fromInbox && panel.type !== "transfer" && <button className="sheet-back" aria-label="返回站内消息"
            onClick={() => show({ type: "inbox" })}><ChevronLeftIcon /></button>}
          {panel.type === "order" && panel.fromList && <button className="sheet-back" aria-label="返回进行中的订单" onClick={() => show({ type: "orders" })}><ChevronLeftIcon /></button>}
          {panel.type === "order" && panel.fromHistory && <button className="sheet-back" aria-label="返回我的订单" onClick={() => show({ type: "history" })}><ChevronLeftIcon /></button>}
          {(panel.type === "history" || panel.type === "admin" || panel.type === "benefits" || panel.type === "redeem") && <button className="sheet-back" aria-label="返回我的账号"
            onMouseDown={panel.type === "admin" || panel.type === "redeem" ? holdInputUntilClick : undefined} onClick={() => show({ type: "account" })}><ChevronLeftIcon /></button>}
          {(panel.type === "showcase" || panel.type === "poster") && <button className="sheet-back"
            aria-label={panel.back.type === "asset" ? "返回藏品详情" : "返回勋章面板"} onClick={() => show(panel.back)}><ChevronLeftIcon /></button>}
          {panel.type === "login" && <LoginForm challenges={loginChallenges}
            onSend={(phone, challenge) => setLoginChallenges(current => ({ ...current, [phone]: challenge }))} onSuccess={signIn} />}
          {panel.type === "account" && <AccountPanel
            collectorName={collectorName} phone={profile} walletAddress={walletAddress}
            assetCount={assets.length} discoveredCount={discovered.length} benefitCount={benefits.length}
            busy={working} onSaveName={updateCollectorName} onCopyWallet={() => showNotice("已复制钱包地址")}
            onCollection={viewCollection}
            onHistory={() => { setHistoryFilter("all"); show({ type: "history" }); }}
            onBenefits={() => show({ type: "benefits" })}
            onRedeem={() => show({ type: "redeem" })}
            onAdmin={() => show({ type: "admin" })}
            onSignOut={signOut} />}
          {panel.type === "benefits" && <BenefitsPanel benefits={benefits}
            onCopy={() => showNotice("已复制权益核销码")}
            onInspect={assetId => show({ type: "asset", id: assetId })} />}
          {panel.type === "redeem" && <RedeemPanel busy={working} onSubmit={redeemAirdrop} />}
          {panel.type === "history" && session && <OrderHistory token={session.token} recent={orders} clock={clock}
            filter={historyFilter} onFilter={setHistoryFilter} spuFor={product} titleFor={itemTitle} onCollection={viewCollection}
            onDetail={entry => show({ type: "order", id: entry.orderNo, fromHistory: entry })}
            onRepurchase={item => purchase(item, true)} purchaseDisabled={purchaseDisabled} />}
          {panel.type === "inbox" && session && <InboxPanel token={session.token} tab={inboxTab} setTab={setInboxTab}
            unread={unreadCount} followed={followed} spuFor={product} titleFor={itemTitle} stockFor={stockLabel} busy={working}
            onOpen={openMessage} onReadAll={readThrough} onUnfollow={item => updateFollow(item, false)}
            onProduct={item => show({ type: "product", item, fromInbox: true })} onBrowse={() => navigate("shop")} />}
          {panel.type === "admin" && <Suspense fallback={<p className="muted" role="status">正在加载运营台…</p>}>
            <AdminConsole onUpdated={async () => { await refresh(); }} onNotice={showNotice} />
          </Suspense>}
          {panel.type === "product" && <div className="panel-stack">
            <Art item={panel.item} spu={product(panel.item)} className="detail-art" />
            <div className="issuer-bar">
              <span>{itemSeries(panel.item)}</span>
              <span>{itemIssuer(panel.item)}</span>
            </div>
            <p className="muted">{itemNote(panel.item)}</p>
            {itemEmpowerment(panel.item) && <div className="empowerment-box">
              <strong>藏品权益</strong>
              <p>{itemEmpowerment(panel.item)}</p>
            </div>}
            {panel.item === 1 && catalog && <small className="muted">普通抽取 {catalog.pools.filter(pool => pool.box_spu_id === 1)
              .map(pool => `${pool.probability_bp / 100}% ${product(pool.reward_spu_id)?.rarity ?? ""}`).join(" · ")}。每第 5 次开启仅从有库存的 SR 或 SSR 藏品中抽取。</small>}
            <div className="summary-line"><Rarity item={panel.item} spu={product(panel.item)} /><span className="muted">{stockLabel(panel.item)}</span></div>
            {(product(panel.item)?.price ?? items[panel.item]?.price ?? 0) <= 0 && recipes?.[panel.item]?.length ? <button className="gold-button" onClick={() => navigate("craft")}>查看合成配方</button> : <>
              <Price value={product(panel.item)?.price} />
              <button className="gold-button" disabled={purchaseDisabled(panel.item)} onClick={() => purchase(panel.item)}>{purchaseLabel(panel.item)}</button>
            </>}
            <button className="secondary-button follow-button" aria-pressed={followed.includes(panel.item)} disabled={working || !product(panel.item)}
              onClick={() => updateFollow(panel.item, !followed.includes(panel.item))}>
              {followed.includes(panel.item) ? <><BookmarkFilledIcon aria-hidden="true" />已关注</> : <><BookmarkIcon aria-hidden="true" />关注藏品</>}
            </button>
          </div>}
          {panel.type === "orders" && <div className="panel-stack">
            {activeOrders.length ? activeOrders.map(value => <OrderBanner key={value.orderNo} order={value} spu={product(value.spuId)} title={itemTitle(value.spuId)} clock={clock}
              onClick={() => show({ type: "order", id: value.orderNo, fromList: true })} />) : <p className="muted">暂无进行中的订单</p>}
          </div>}
          {order && <div className="panel-stack order-panel">
            <div className="order-summary"><Art item={order.spuId} spu={product(order.spuId)} /><span><strong>{itemTitle(order.spuId)}</strong><Price value={order.amountMinor / 100} /></span></div>
            {order.status === "AWAITING_PAYMENT" && <>
              {checkout?.orderNo === order.orderNo && checkout.qrCode
                ? <img className="payment-qr" src={checkout.qrCode} alt={isMock ? "演示用微信支付二维码" : "微信支付二维码"} />
                : checkout?.orderNo === order.orderNo && checkout.error
                  ? <><p className="error-text" role="status">{checkout.error}</p>
                    <button className="secondary-button" disabled={!session} onClick={() => session && fetchCheckout(session.token, order.orderNo)}>重新获取支付码</button></>
                  : <p className="muted" role="status">正在获取支付二维码…</p>}
              <p className="countdown"><ClockIcon />库存预留 {countdown((order.expiresAt ?? clock) - clock)}</p>
              {isMock && <button className="gold-button" disabled={working} onClick={() => settle(order)}>模拟支付成功</button>}
              <button className="secondary-button" disabled={working} onClick={() => cancelOrder(order)}>取消订单</button>
              <small className="muted">{isMock ? "演示二维码不会产生扣款。" : "请用微信扫描二维码。支付确认后，藏品将自动发放。"}</small>
            </>}
            {order.status === "QUEUED_FOR_MINT" && <div className="order-status order-status-pending" role="status"><ClockIcon /><strong>已确认支付</strong><p>藏品正在发放，完成后会出现在「我的藏品」。</p></div>}
            {order.status === "COMPLETED" && <><div className="order-status" role="status"><CheckCircledIcon /><strong>已到账</strong>
              {panel.type === "order" && panel.fromInbox && <p className="hash">{order.orderNo}</p>}
            </div><button className="gold-button" onClick={viewCollection}>查看我的藏品</button></>}
            {order.status === "PAYMENT_EXPIRED" && <>
              <div className="order-status" role="status">
                <ClockIcon /><strong>订单已过期</strong><p>超时未支付，预留库存已释放。</p>
              </div>
              <button className="gold-button" disabled={purchaseDisabled(order.spuId)} onClick={() => purchase(order.spuId, Boolean(panel.type === "order" && panel.fromHistory))}>{purchaseLabel(order.spuId, "重新购买")}</button>
            </>}
            {order.status === "CANCELLED" && <div className="order-status" role="status"><ClockIcon /><strong>订单已取消</strong><p>预留库存已释放。</p></div>}
            {order.status === "PAYMENT_REVIEW" && <div className="order-status" role="status"><ClockIcon /><strong>支付待核对</strong><p>请联系平台核对支付记录。</p></div>}
          </div>}
          {asset && panel.type === "asset" && (() => {
            const benefit = !asset.unopened ? benefits.find(b => b.assetId === asset.id) : undefined;
            const empowermentText = itemEmpowerment(asset.item);
            return <div className="panel-stack">
              {assetCard ? <ShowcaseCard card={assetCard} /> : <Art item={asset.item} spu={product(asset.item)} className={opening ? "detail-art opening-art" : "detail-art"} />}
              <div className="summary-line"><span className="muted">藏品编号 {serialLabel(asset.serial)}</span><Rarity item={asset.item} spu={product(asset.item)} /></div>
              <p className="muted">{itemNote(asset.item)}</p>
              {asset.unopened && <small className="muted">已开启 {openedBoxes} 个 · 距下次保底 {5 - (openedBoxes % 5)} 次</small>}
              {!asset.unopened && empowermentText && <div className="empowerment-box">
                <div className="summary-line">
                  <strong>藏品权益</strong>
                  {benefit && <span className="benefit-pill" data-status={benefit.status}>{benefit.status === "REDEEMED" ? "已核销" : "待核销"}</span>}
                </div>
                <p>{empowermentText}</p>
                {benefit ? <div className="benefit-code-row">
                  <code className="hash">{benefit.claimCode}</code>
                  <button type="button" className="secondary-button" onClick={async () => {
                    try { await navigator.clipboard.writeText(benefit.claimCode); showNotice("已复制权益核销码"); }
                    catch { showNotice("复制失败，可长按选择核销码"); }
                  }}><CopyIcon />复制核销码</button>
                </div> : <button type="button" className="secondary-button" disabled={working} onClick={() => claimBenefit(asset.id)}>领取权益凭证</button>}
              </div>}
              {assetCard && <ShowcaseActions onExpand={() => show({ type: "showcase", card: assetCard, back: panel })}
                onPoster={() => show({ type: "poster", card: assetCard, back: panel })} />}
              <button className="gold-button" disabled={working} aria-busy={opening}
                onClick={() => asset.unopened ? openBox(asset) : show({ type: "transfer", id: asset.id, key: crypto.randomUUID(), fromInbox: panel.fromInbox })}>
                {opening ? "正在开启…" : asset.unopened ? "开启盲盒" : "转赠藏品"}
              </button>
            </div>;
          })()}
          {asset && panel.type === "transfer" && <TransferForm title={itemTitle(asset.item)} profile={profile} busy={working} onSuccess={phone => transfer(asset, phone, panel.key)} />}
          {panel.type === "craft" && <div className="panel-stack">
            <p>下列藏品将永久消耗，合成为「{itemTitle(panel.item)}」。</p>
            <ul className="consumed-list">{panel.materials.map(material =>
              <li key={material.id}><span>{itemShort(material.item)}</span><strong>{serialLabel(material.serial)}</strong></li>
            )}</ul>
            <button className="gold-button" disabled={working} onClick={() => craft(panel)}>确认消耗并合成</button>
          </div>}
          {panel.type === "reward" && <div className="panel-stack reward-panel" data-rarity={itemRarity(panel.reward.item)}>
            <Art item={panel.reward.item} spu={product(panel.reward.item)} className="detail-art reward-art" />
            <strong>{itemTitle(panel.reward.item)}</strong>
            <div className="reward-meta"><Rarity item={panel.reward.item} spu={product(panel.reward.item)} /><span className="muted">编号 {serialLabel(panel.reward.serial)}</span>
              {panel.guaranteed && <span className="reward-flag">第 5 次保底</span>}
            </div>
            {panel.newDiscovery && <p className="reward-discovery"><BookmarkIcon />图鉴新收录</p>}
            <button className="gold-button" onClick={viewCollection}>查看藏品</button>
          </div>}
          {panel.type === "badge" && <div className="panel-stack">
            <ShowcaseCard card={medal} />
            <p>{badgeUnlocked ? "已解锁 · 纪念勋章不可转赠" : "收录第一季的四件藏品后解锁勋章。"}</p>
            <ShowcaseActions onExpand={() => show({ type: "showcase", card: medal, back: panel })}
              onPoster={badgeUnlocked ? () => show({ type: "poster", card: medal, back: panel }) : undefined} />
          </div>}
          {panel.type === "showcase" && <FullShowcase card={panel.card} onCollapse={() => show(panel.back)} />}
          {panel.type === "poster" && <PosterPreview card={panel.card} onNotice={showNotice} />}
          {receipt && <div className="panel-stack">
            <div className="summary-line"><strong>{receipt.type}</strong><span className="muted">{dateTime(receipt.time)}</span></div>
            <p>{itemTitle(receipt.item)}</p>
            {receipt.recipient && <p className="muted">接收人 {receipt.recipient}</p>}
            <code className="hash">{receipt.hash}</code>
            <button className="secondary-button" onClick={async () => {
              try { await navigator.clipboard.writeText(receipt.hash); showNotice("已复制存证编号"); }
              catch { showNotice("复制失败，可长按选择编号"); }
            }}><CopyIcon />复制存证编号</button>
          </div>}
        </div>}
      </BottomSheet>
    </section>
  );
}

const messageLabels = {
  ORDER_RECEIVED: { title: "藏品已到账", icon: CheckCircledIcon },
  TRANSFER_RECEIVED: { title: "收到藏品转赠", icon: PaperPlaneIcon },
  SYNTHESIS_COMPLETED: { title: "藏品合成完成", icon: MagicWandIcon },
  BADGE_UNLOCKED: { title: "勋章已解锁", icon: BookmarkFilledIcon },
  PRODUCT_LAUNCHED: { title: "关注的藏品已上新", icon: ArchiveIcon },
  PRODUCT_RESTOCKED: { title: "关注的藏品已补货", icon: BoxIcon },
  AIRDROP_RECEIVED: { title: "收到活动空投", icon: CheckCircledIcon },
  BENEFIT_REDEEMED: { title: "藏品权益已核销", icon: CubeIcon },
};

function InboxPanel({ token, tab, setTab, unread, followed, spuFor, titleFor, stockFor, busy, onOpen, onReadAll, onUnfollow, onProduct, onBrowse }: {
  token: string; tab: InboxTab; setTab: (value: InboxTab) => void; unread: number; followed: ItemId[];
  spuFor: (item: ItemId) => Spu | undefined; titleFor: (item: ItemId) => string; stockFor: (item: ItemId) => string; busy: boolean;
  onOpen: (message: InboxMessage) => void; onReadAll: (throughId: number) => void; onUnfollow: (item: ItemId) => void;
  onProduct: (item: ItemId) => void; onBrowse: () => void;
}) {
  const [page, setPage] = useState<InboxPage | null>(null);
  const [error, setError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [tryAgain, setTryAgain] = useState(0);
  useEffect(() => {
    if (tab !== "messages") return;
    const controller = new AbortController();
    setError("");
    void api.messages(token, undefined, controller.signal).then(value => {
      if (!controller.signal.aborted) setPage(value);
    }).catch(err => { if (!controller.signal.aborted) setError(messageFor(err)); });
    return () => controller.abort();
  }, [token, unread, tab, tryAgain]);

  async function loadMore() {
    const cursor = page?.nextBeforeId;
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const next = await api.messages(token, cursor);
      setPage(current => current?.nextBeforeId === cursor
        ? { messages: [...current.messages, ...next.messages], nextBeforeId: next.nextBeforeId, throughId: current.throughId }
        : current);
    } catch (err) { setError(messageFor(err)); }
    finally { setLoadingMore(false); }
  }

  return <div className="panel-stack inbox-panel">
    <div className="inbox-tabs" role="group" aria-label="消息中心分类">
      <button aria-pressed={tab === "messages"} onClick={() => setTab("messages")}>
        消息{unread > 0 && <span className="inbox-count">{unread > 99 ? "99+" : unread}</span>}
      </button>
      <button aria-pressed={tab === "follows"} onClick={() => setTab("follows")}>关注</button>
    </div>
    {tab === "messages" ? <>
      {Boolean(unread && page?.throughId) && <div className="inbox-toolbar">
        <button className="inbox-text-action" disabled={busy} onClick={() => page && onReadAll(page.throughId)}>全部已读</button>
      </div>}
      {error && <p role="alert" className="error-text">{error}</p>}
      {error && !page && <button className="secondary-button" onClick={() => setTryAgain(value => value + 1)}>重新加载</button>}
      {!error && !page ? <p className="muted" role="status">正在加载消息…</p>
        : page && !page.messages.length ? <Empty icon={<BellIcon />} title="暂无站内消息" />
        : page && <ul className="inbox-list">{page.messages.map(message => {
          const { title, icon: Icon } = messageLabels[message.kind];
          const label = message.spuId ? titleFor(message.spuId) : "创世大藏家";
          return <li key={message.id}>
            <button className="inbox-message" data-unread={message.readAt === null} disabled={busy} onClick={() => onOpen(message)}>
              <span className="inbox-symbol" aria-hidden="true"><Icon /></span>
              <span className="inbox-message-copy"><strong>{title}</strong><small>{label}</small></span>
              <span className="inbox-message-meta">
                {message.readAt === null && <span className="message-unread"><span aria-hidden="true" />未读</span>}
                <time>{message.createdAt ? dateTime(message.createdAt) : "历史消息"}</time>
              </span>
              <ChevronRightIcon aria-hidden="true" />
            </button>
          </li>;
        })}</ul>}
      {page?.nextBeforeId && <button className="secondary-button" disabled={loadingMore} onClick={loadMore}>
        {loadingMore ? "正在加载…" : "加载更早消息"}
      </button>}
    </> : followed.length ? <ul className="inbox-list followed-list">{followed.map(item => <li className="followed-item" key={item}>
      <button className="followed-product" onClick={() => onProduct(item)}>
        <Art item={item} spu={spuFor(item)} /><span><strong>{titleFor(item)}</strong><small>{stockFor(item)}</small></span>
      </button>
      <button className="inbox-text-action" aria-label={"取消关注" + titleFor(item)} disabled={busy} onClick={() => onUnfollow(item)}>取消关注</button>
    </li>)}</ul> : <Empty icon={<BookmarkIcon />} title="暂无关注的藏品">
      <button className="secondary-button" onClick={onBrowse}>浏览发售</button>
    </Empty>}
  </div>;
}

function ShowcaseCard({ card, expanded = false }: { card: DisplayCollectible; expanded?: boolean }) {
  const active = useRef<number | null>(null);

  function lean(event: PointerEvent<HTMLDivElement>) {
    if (active.current !== event.pointerId) return;
    const node = event.currentTarget;
    const bounds = node.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    const y = Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height));
    node.style.setProperty("--tilt-x", `${(0.5 - y) * 18}deg`);
    node.style.setProperty("--tilt-y", `${(x - 0.5) * 24}deg`);
    node.style.setProperty("--light-x", `${x * 100}%`);
    node.style.setProperty("--light-y", `${y * 100}%`);
  }

  function release(event: PointerEvent<HTMLDivElement>) {
    if (active.current !== event.pointerId) return;
    active.current = null;
    const node = event.currentTarget;
    delete node.dataset.tilting;
    for (const variable of ["--tilt-x", "--tilt-y", "--light-x", "--light-y"]) node.style.removeProperty(variable);
    if (node.hasPointerCapture(event.pointerId)) node.releasePointerCapture(event.pointerId);
  }

  return <figure className="showcase" data-rarity={card.rarity} data-medal={Boolean(card.badge)} data-expanded={expanded}>
    <div className="showcase-frame" data-testid="showcase-frame" aria-label={card.title + " 3D 鉴赏卡"}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || active.current !== null || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        active.current = event.pointerId;
        event.currentTarget.dataset.tilting = "true";
        event.currentTarget.setPointerCapture(event.pointerId);
        lean(event);
      }}
      onPointerMove={lean} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}>
      <div className="showcase-surface">
        <img src={card.art} alt={card.title} draggable={false} />
        <span className="showcase-light" aria-hidden="true" />
        <span className="showcase-insignia">{card.badge ? "纪念勋章" : card.rarity}</span>
      </div>
    </div>
    <figcaption className="showcase-hint">拖动原画，从不同角度鉴赏</figcaption>
  </figure>;
}

function ShowcaseActions({ onExpand, onPoster }: { onExpand: () => void; onPoster?: () => void }) {
  return <div className="showcase-actions">
    <button className="secondary-button" onClick={onExpand}><EnterFullScreenIcon aria-hidden="true" />全屏鉴赏</button>
    {onPoster && <button className="secondary-button" onClick={onPoster}>生成收藏卡</button>}
  </div>;
}

function FullShowcase({ card, onCollapse }: { card: DisplayCollectible; onCollapse: () => void }) {
  return <div className="panel-stack showcase-full">
    <ShowcaseCard card={card} expanded />
    <h3>{card.title}</h3>
    <dl className="archive-fields">
      <div><dt>{card.badge ? "类别" : "稀有度"}</dt><dd>{card.badge ? "创世纪念勋章" : card.rarity}</dd></div>
      <div><dt>{card.badge ? "勋章标识" : "唯一编号"}</dt><dd>{card.serial}</dd></div>
      <div><dt>总发行量</dt><dd>{card.edition}</dd></div>
      <div className="archive-proof"><dt>关联存证哈希</dt><dd>{card.hash ? <code className="hash">{card.hash}</code> : "暂无关联存证"}</dd></div>
    </dl>
    <div className="archive-story"><strong>敦煌背景</strong><p>{card.description}</p></div>
    <button className="secondary-button" onClick={onCollapse}>收起全屏鉴赏</button>
  </div>;
}

function PosterPreview({ card, onNotice }: { card: DisplayCollectible; onNotice: (text: string) => void }) {
  const [result, setResult] = useState<{ url?: string; error?: boolean }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | undefined;
    setResult({});
    void import("./poster").then(({ renderPoster }) => renderPoster(card)).then(blob => {
      if (cancelled) return;
      objectUrl = URL.createObjectURL(blob);
      setResult({ url: objectUrl });
    }).catch(() => { if (!cancelled) setResult({ error: true }); });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [card, attempt]);

  function save() {
    if (!result.url) return;
    const link = document.createElement("a");
    link.href = result.url;
    link.download = `丝路幻境-${card.title}-${card.serial.replace("#", "").replaceAll(" ", "-")}.png`;
    link.click();
    onNotice("收藏卡图片已开始下载");
  }

  return <div className="panel-stack poster-panel">
    {result.url ? <>
      <img className="poster-preview" src={result.url} alt={card.title + "收藏卡海报"} />
      <button className="gold-button" onClick={save}><DownloadIcon aria-hidden="true" />保存图片</button>
    </> : result.error ? <>
      <p className="error-text" role="alert">收藏卡生成失败。请重试或返回藏品详情。</p>
      <button className="secondary-button" onClick={() => setAttempt(value => value + 1)}>重新生成</button>
    </> : <p className="muted" role="status">正在绘制收藏卡…</p>}
  </div>;
}

const historyFilters = ["all", "AWAITING_PAYMENT", "QUEUED_FOR_MINT", "COMPLETED", "CANCELLED", "PAYMENT_EXPIRED"] as const;
const orderDate = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

function OrderHistory({ token, recent, clock, filter, spuFor, titleFor, onFilter, onDetail, onCollection, onRepurchase, purchaseDisabled }: {
  token: string; recent: Order[]; clock: number; filter: HistoryFilter;
  spuFor: (item: ItemId) => Spu | undefined; titleFor: (item: ItemId) => string;
  onFilter: (filter: HistoryFilter) => void; onDetail: (order: HistoricalOrder) => void;
  onCollection: () => void; onRepurchase: (item: ItemId) => void; purchaseDisabled: (item: ItemId) => boolean;
}) {
  const [orders, setOrders] = useState<HistoricalOrder[] | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void api.orderHistory(token, controller.signal).then(data => {
      if (!controller.signal.aborted) setOrders(data.orders);
    }).catch(err => { if (!controller.signal.aborted) setError(messageFor(err)); });
    return () => controller.abort();
  }, [token, attempt]);

  const visible = (orders ?? []).map(order => {
    const latest = isActiveOrder(order) && recent.find(value => value.orderNo === order.orderNo);
    return latest ? { ...order, ...latest } : order;
  }).filter(order => filter === "all" || filter === order.status);

  return <div className="panel-stack history-panel">
    <Carousel className="history-filters" ariaLabel="订单状态筛选" contentClassName="history-filter-track">
      {historyFilters.map(status => <button key={status} aria-pressed={status === filter} onClick={() => onFilter(status)}>
        {status === "all" ? "全部" : orderLabels[status]}
      </button>)}
    </Carousel>
    {error ? <>
      <p className="error-text" role="alert">{error}</p>
      <button className="secondary-button" onClick={() => setAttempt(value => value + 1)}>重新加载</button>
    </> : orders === null ? <p className="muted" role="status">正在加载订单…</p>
      : !visible.length ? <Empty icon={<ClockIcon />} title="暂无订单" />
      : <ul className="history-orders">{visible.map(order => <li key={order.orderNo} className="history-order">
        <div className="history-item">
          <Art item={order.spuId} spu={spuFor(order.spuId)} />
          <div><strong>{titleFor(order.spuId)}</strong><small className="history-number">{order.orderNo}</small></div>
          <span data-order-status={order.status} className="history-status">{orderLabels[order.status]}</span>
        </div>
        <div className="history-footer">
          <div><Price value={order.amountMinor / 100} /><small>{order.status === "AWAITING_PAYMENT" && order.expiresAt !== null
            ? "剩余 " + countdown(order.expiresAt - clock) : orderDate.format(new Date(order.createdAt))}</small></div>
          {order.status === "COMPLETED" ? <button className="secondary-button" onClick={onCollection}>查看我的藏品</button>
            : order.status === "CANCELLED" || order.status === "PAYMENT_EXPIRED"
              ? <button className="secondary-button" disabled={purchaseDisabled(order.spuId)} onClick={() => onRepurchase(order.spuId)}>重新购买</button>
              : <button className="secondary-button" onClick={() => onDetail(order)}>{order.status === "AWAITING_PAYMENT" ? "继续支付" : "查看进度"}</button>}
        </div>
      </li>)}</ul>}
  </div>;
}

function AccountPanel({ collectorName, phone, walletAddress, assetCount, discoveredCount, benefitCount, busy, onSaveName, onCopyWallet, onCollection, onHistory, onBenefits, onRedeem, onAdmin, onSignOut }: {
  collectorName: string; phone: string; walletAddress: string;
  assetCount: number; discoveredCount: number; benefitCount: number; busy: boolean;
  onSaveName: (name: string) => Promise<void>; onCopyWallet: () => void;
  onCollection: () => void; onHistory: () => void; onBenefits: () => void; onRedeem: () => void; onAdmin: () => void; onSignOut: () => void;
}) {
  const keyboard = useKeyboard();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(collectorName);

  async function save(event: FormEvent) {
    event.preventDefault();
    const next = draft.trim();
    if (next.length < 2 || next.length > 20 || busy) return;
    keyboard.hide();
    await onSaveName(next);
    setEditing(false);
  }

  return <div className="panel-stack">
    <div className="account-hero">
      <div className="summary-line">
        <strong>{collectorName}</strong>
        <button type="button" className="inbox-text-action" onClick={() => { setDraft(collectorName); setEditing(v => !v); }}>
          {editing ? "取消" : "修改昵称"}
        </button>
      </div>
      {editing && <form className="code-row" onSubmit={save}>
        <KeyboardInput aria-label="藏家昵称" value={draft} maxLength={20} disabled={busy}
          onBlur={() => keyboard.hide()} onChange={e => setDraft(e.target.value)} />
        <button type="submit" className="secondary-button" onMouseDown={holdInputUntilClick}
          disabled={busy || draft.trim().length < 2}>保存昵称</button>
      </form>}
      <p className="muted">已验证手机号 {maskedPhone(phone)}</p>
      {walletAddress && <div className="wallet-chip">
        <code title={walletAddress}>{compactHash(walletAddress)}</code>
        <button type="button" className="inbox-text-action" onClick={async () => {
          try { await navigator.clipboard.writeText(walletAddress); onCopyWallet(); }
          catch { /* ignore */ }
        }}>复制地址</button>
      </div>}
      <dl className="account-stats">
        <div><dt>持有藏品</dt><dd>{assetCount}</dd></div>
        <div><dt>图鉴进度</dt><dd>{discoveredCount}/4</dd></div>
        <div><dt>已领权益</dt><dd>{benefitCount}</dd></div>
      </dl>
    </div>
    <button className="gold-button" onClick={onCollection}>查看我的藏品</button>
    <div className="showcase-actions">
      <button className="secondary-button" onClick={onHistory}>我的订单</button>
      <button className="secondary-button" onClick={onBenefits}>我的权益</button>
      <button className="secondary-button" onClick={onRedeem}>口令兑换</button>
      <button className="secondary-button" onClick={onAdmin}>运营演示台</button>
    </div>
    <button className="secondary-button" onClick={onSignOut}>退出登录</button>
    <p className="compliance-note">数字文创藏品遵循国家文化数字化合规要求，不支持二级市场挂牌交易</p>
  </div>;
}

function BenefitsPanel({ benefits, onCopy, onInspect }: {
  benefits: AssetBenefit[]; onCopy: () => void; onInspect: (assetId: number) => void;
}) {
  if (!benefits.length) {
    return <Empty icon={<CubeIcon />} title="暂未领取藏品权益">
      <p className="muted">在「我的藏品」打开已获得的藏品详情，即可生成专属权益核销码。</p>
    </Empty>;
  }
  return <div className="panel-stack">
    {benefits.map(b => <div className="empowerment-box" key={b.assetId}>
      <div className="summary-line">
        <strong>{b.spuTitle} {serialLabel(b.serialNo)}</strong>
        <span className="benefit-pill" data-status={b.status}>{b.status === "REDEEMED" ? "已核销" : "待核销"}</span>
      </div>
      <p>{b.benefitTitle}</p>
      <div className="benefit-code-row">
        <code className="hash">{b.claimCode}</code>
        <button type="button" className="secondary-button" onClick={async () => {
          try { await navigator.clipboard.writeText(b.claimCode); onCopy(); } catch { /* ignore */ }
        }}><CopyIcon />复制</button>
      </div>
      <button type="button" className="inbox-text-action" onClick={() => onInspect(b.assetId)}>查看对应藏品</button>
    </div>)}
  </div>;
}

function RedeemPanel({ busy, onSubmit }: { busy: boolean; onSubmit: (code: string) => Promise<void> }) {
  const keyboard = useKeyboard();
  const [code, setCode] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!code.trim() || busy) return;
    keyboard.hide();
    await onSubmit(code.trim());
  }
  return <form className="panel-stack" onSubmit={submit}>
    <p className="muted">输入线下展馆或官方活动发放的口令兑换码，链上确权藏品将直达您的藏品馆。</p>
    <label>活动口令
      <KeyboardInput aria-label="活动口令" value={code} disabled={busy} placeholder="如 DUNHUANG2026"
        onBlur={() => keyboard.hide()} onChange={e => setCode(e.target.value)} />
    </label>
    {isMock && <div className="demo-code">
      <small className="muted">演示活动口令 {demoCampaignCode}</small>
      <button type="button" className="secondary-button" onMouseDown={holdInputUntilClick}
        onClick={() => setCode(demoCampaignCode)}>一键填入演示口令</button>
    </div>}
    <button type="submit" className="gold-button" onMouseDown={holdInputUntilClick} disabled={busy || !code.trim()}>立即兑换</button>
  </form>;
}

function ExplorerPanel({ sampleHash, onNotice }: { sampleHash?: string; onNotice: (text: string) => void }) {
  const keyboard = useKeyboard();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<ExplorerLookupResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const search = useCallback(async (q: string) => {
    setBusy(true);
    setError("");
    try {
      setResult(await api.explorerLookup(q));
    } catch (err) { setError(messageFor(err)); }
    finally { setBusy(false); }
  }, []);

  useEffect(() => { void search(""); }, [search]);

  function submit(event: FormEvent) {
    event.preventDefault();
    keyboard.hide();
    void search(query);
  }

  return <div className="explorer-panel">
    <form className="explorer-bar" onSubmit={submit}>
      <KeyboardInput aria-label="链上查验输入" value={query} placeholder="输入 0x 交易哈希或编号如 #0081"
        onBlur={() => keyboard.hide()} onChange={e => setQuery(e.target.value)} />
      <button type="submit" className="gold-button" onMouseDown={holdInputUntilClick} disabled={busy}>核验</button>
    </form>
    {sampleHash && <div className="explorer-hints">
      <button type="button" className="inbox-text-action" onClick={() => { setQuery(sampleHash); void search(sampleHash); }}>
        查验最近一笔存证
      </button>
      {query && <button type="button" className="inbox-text-action" onClick={() => { setQuery(""); void search(""); }}>查看最新全网记录</button>}
    </div>}
    {error && <p role="alert" className="error-text">{error}</p>}
    {result && <p className="muted explorer-contract">官方合约 <code>{compactHash(result.contractAddress)}</code></p>}
    {result?.mode === "tx" && (result.records?.length ? result.records.map((rec, i) => <div className="verify-cert" key={rec.txHash + i}>
      <div className="summary-line"><strong><CheckCircledIcon /> 链上真实确权</strong><span>区块 #{rec.blockHeight}</span></div>
      <p>{rec.spuTitle || rec.detail}</p>
      {rec.issuer && <small className="muted">发行方：{rec.issuer} · {rec.series}</small>}
      <small className="muted">流转：{rec.fromMasked} → {rec.toMasked}</small>
      <code className="hash">{rec.txHash}</code>
    </div>) : <Empty icon={<ListBulletIcon />} title="未查询到匹配存证" />)}
    {result?.mode === "asset" && (result.matches?.length ? result.matches.map(m => <div className="verify-cert" key={m.assetId}>
      <div className="summary-line"><strong><CheckCircledIcon /> {m.spu.title} {serialLabel(m.serialNo)}</strong><span className="rarity" data-rarity={m.spu.rarity}>{m.spu.rarity}</span></div>
      <small className="muted">发行方：{m.spu.issuer || "敦煌数字文创实验室"} · 发行量 {m.spu.total_supply}</small>
      <small className="muted">当前归属：{m.holderName} ({m.holderWalletMasked})</small>
      {m.txHash && <code className="hash">{m.txHash}</code>}
    </div>) : <Empty icon={<ListBulletIcon />} title="未查询到匹配藏品" />)}
    {result?.mode === "recent" && (result.recent?.length ? <div className="record-list">
      {result.recent.map((rec, idx) => <button type="button" className="record" key={rec.txHash + idx} onClick={() => {
        setQuery(rec.txHash);
        void search(rec.txHash);
        onNotice("已定位该笔链上存证");
      }}>
        <span className="record-icon" aria-hidden="true"><CubeIcon /></span>
        <span><strong>{rec.spuTitle || rec.detail}</strong><small>{rec.action} · 区块 #{rec.blockHeight} · {rec.toMasked}</small></span>
        <ChevronRightIcon />
      </button>)}
    </div> : <Empty icon={<ListBulletIcon />} title="暂无全网公开流水" />)}
  </div>;
}

function LoginForm({ challenges, onSend, onSuccess }: {
  challenges: Record<string, LoginChallenge>;
  onSend: (phone: string, challenge: LoginChallenge) => void;
  onSuccess: (session: Session) => void;
}) {
  const [phone, setPhone] = useState(() => Object.keys(challenges).at(-1) ?? "");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [now, setNow] = useState(Date.now);
  const codeRef = useRef<HTMLInputElement>(null);
  const codeId = useId();
  const challenge = challenges[phone];
  const resendAt = challenge?.resendAt ?? 0;
  const expiresAt = challenge?.expiresAt ?? 0;
  const validPhone = phonePattern.test(phone);
  const hasCode = expiresAt > now;
  const remainingSeconds = Math.max(0, Math.ceil((resendAt - now) / 1000));

  useEffect(() => {
    if (expiresAt <= Date.now()) return;
    const timer = setInterval(() => {
      const tick = Date.now();
      setNow(tick);
      if (tick >= expiresAt) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  async function sendCode() {
    if (!validPhone || resendAt > Date.now() || sending || submitting) return;
    setSending(true);
    setError("");
    try {
      const result = await api.sendCode(phone);
      setNow(Date.now());
      onSend(phone, result);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setSending(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting || sending) return;
    if (!validPhone || !/^\d{4,10}$/.test(code) || (isMock && !hasCode)) {
      setError("请输入手机号和短信验证码");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      onSuccess(await api.login(phone, code));
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setSubmitting(false);
    }
  }
  return <form className="panel-stack" onSubmit={submit}>
    <label>手机号
      <KeyboardInput value={phone} disabled={submitting || sending}
        onChange={event => { setPhone(event.target.value); setCode(""); setNow(Date.now()); setError(""); }}
        type="tel" inputMode="numeric" maxLength={11} placeholder="请输入 11 位手机号" />
    </label>
    <div className="code-field">
      <label htmlFor={codeId}>验证码</label>
      <div className="code-row">
        <KeyboardInput ref={codeRef} id={codeId} value={code} disabled={submitting} onChange={event => { setCode(event.target.value); setError(""); }}
          inputMode="numeric" maxLength={isMock ? 6 : 10} placeholder={isMock ? "6 位验证码" : "短信验证码"} />
        <button type="button" className="secondary-button" disabled={!validPhone || remainingSeconds > 0 || sending || submitting} onClick={sendCode}>
          {sending ? "发送中…" : remainingSeconds > 0 ? `${remainingSeconds} 秒后重发` : "获取验证码"}
        </button>
      </div>
    </div>
    {isMock && hasCode && <div className="demo-code">
      <small className="muted">演示验证码 {demoCode}</small>
      <button type="button" className="secondary-button" onClick={() => {
        setCode(demoCode);
        setError("");
        codeRef.current?.focus({ preventScroll: true });
      }}>一键填入演示码</button>
    </div>}
    {error && <p role="alert" className="error-text">{error}</p>}
    <button className="gold-button" type="submit" disabled={submitting || sending}>验证并登录</button>
  </form>;
}

function TransferForm({ title, profile, busy, onSuccess }: {
  title: string; profile: string; busy: boolean; onSuccess: (phone: string) => void;
}) {
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const errorId = useId();

  function submit(event: FormEvent) {
    event.preventDefault();
    const recipient = phone.trim();
    if (!phonePattern.test(recipient)) return setError("请输入有效的11位手机号");
    if (recipient === profile) return setError("不能转赠给自己");
    onSuccess(recipient);
  }

  return <form className="panel-stack" onSubmit={submit}>
    <p>将「{title}」转赠给对方。提交前请核对手机号。</p>
    <p className="compliance-note">无偿转赠仅限个人文化分享；若该藏品含未核销权益，转赠后原核销码将自动失效。</p>
    <label>接收人手机号
      <KeyboardInput value={phone} onChange={event => { setPhone(event.target.value); setError(""); }}
        type="tel" inputMode="numeric" maxLength={11} placeholder="请输入接收人手机号"
        aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined} />
    </label>
    {error && <p id={errorId} role="alert" className="error-text">{error}</p>}
    <button className="gold-button" type="submit" disabled={busy}>确认转赠</button>
  </form>;
}
