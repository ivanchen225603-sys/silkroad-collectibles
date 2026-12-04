import { useEffect, useState, type FormEvent, type MouseEvent } from "react";
import { KeyboardInput, useKeyboard } from "./mobile";
import {
  api, ApiError, compactHash, demoAdminKey, isMock,
  type AdminOpsSnapshot, type AdminStats, type AirdropCampaign, type AssetBenefit, type AuditLogEntry,
  type Catalog, type CatalogAction, type ItemId, type PoolEntry, type RarityCode, type Spu,
} from "./commerce";

const currency = (value: number) => `¥${value.toFixed(2)}`;
const serialLabel = (serial: number) => "#" + String(serial).padStart(4, "0");

function messageFor(err: unknown) {
  return err instanceof ApiError ? err.message : "网络请求未完成，请稍后重试。";
}

function holdInputUntilClick(event: MouseEvent<HTMLButtonElement>) {
  event.preventDefault();
}

export default function AdminConsole({ onUpdated, onNotice }: { onUpdated: () => Promise<void>; onNotice: (text: string) => void }) {
  const keyboard = useKeyboard();
  const [input, setInput] = useState("");
  const [accessKey, setAccessKey] = useState("");
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [weights, setWeights] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pools = catalog?.pools.filter(pool => pool.box_spu_id === 1) ?? [];
  const valueOf = (pool: PoolEntry) => weights[pool.id] ?? String(pool.probability_bp);
  const total = pools.reduce((sum, pool) => sum + (Number(valueOf(pool)) || 0), 0);
  const valid = pools.length > 0 && total === 10_000
    && pools.every(pool => /^\d{1,5}$/.test(valueOf(pool)) && Number(valueOf(pool)) <= 10_000);
  const changed = pools.some(pool => Number(valueOf(pool)) !== pool.probability_bp);

  async function unlock(event: FormEvent) {
    event.preventDefault();
    const key = input.trim();
    if (!key || busy) return;
    keyboard.hide();
    setBusy(true);
    setError("");
    try {
      const [nextStats, nextCatalog] = await Promise.all([api.adminStats(key), api.catalog()]);
      setStats(nextStats);
      setCatalog(nextCatalog);
      setAccessKey(key);
      setInput("");
    } catch (err) { setError(messageFor(err)); }
    finally { setBusy(false); }
  }

  async function update(event: FormEvent) {
    event.preventDefault();
    if (!catalog || !valid || !changed || busy) return;
    keyboard.hide();
    setBusy(true);
    setError("");
    try {
      await api.updatePool(accessKey, catalog.pools.map(pool => ({
        id: pool.id, probability_bp: pool.box_spu_id === 1 ? Number(valueOf(pool)) : pool.probability_bp,
      })));
      setCatalog(await api.catalog());
      setWeights({});
      await onUpdated();
      onNotice("盲盒奖池已更新");
    } catch (err) { setError(messageFor(err)); }
    finally { setBusy(false); }
  }

  if (!stats) return <form className="panel-stack admin-login" onSubmit={unlock}>
    <label>运营密钥<KeyboardInput type="password" autoComplete="off" value={input}
      onBlur={() => keyboard.hide()} onChange={event => { setInput(event.target.value); setError(""); }} disabled={busy} /></label>
    {error && <p className="error-text" role="alert">{error}</p>}
    {isMock && <button className="secondary-button" type="button" disabled={busy} onMouseDown={holdInputUntilClick}
      onClick={() => { keyboard.hide(); setInput(demoAdminKey); setError(""); }}>一键填入演示密钥</button>}
    <button className="gold-button" onMouseDown={holdInputUntilClick} disabled={!input.trim() || busy}>验证并进入</button>
  </form>;

  return <div className="panel-stack admin-console">
    <section aria-labelledby="admin-stats">
      <h3 id="admin-stats">数据看板</h3>
      <dl className="admin-metrics">
        <div><dt>已支付订单</dt><dd>{stats.totalOrders}</dd></div>
        <div><dt>成交金额 GMV</dt><dd>{currency(stats.gmv)}</dd></div>
        <div><dt>合成销毁</dt><dd>{stats.burnedCount}</dd></div>
        <div><dt>勋章解锁</dt><dd>{stats.sbtCount}</dd></div>
        <div><dt>在线连接</dt><dd>{stats.wsOnline}</dd></div>
        <div><dt>合约地址</dt><dd><code title={stats.contractAddress}>{compactHash(stats.contractAddress)}</code></dd></div>
      </dl>
    </section>
    <form className="admin-pool" onSubmit={update} aria-labelledby="admin-pool-title">
      <h3 id="admin-pool-title">创世盲盒奖池</h3>
      {pools.map(pool => {
        const product = catalog?.spus.find(spu => spu.id === pool.reward_spu_id);
        return <label className="admin-weight" key={pool.id}>
          <span><b>{product?.rarity}</b><small>{product?.title}</small></span>
          <KeyboardInput inputMode="numeric" maxLength={5} value={valueOf(pool)} disabled={busy}
            aria-label={`${product?.rarity ?? "藏品"} 权重`}
            onBlur={event => { if (!(event.relatedTarget instanceof HTMLInputElement)) keyboard.hide(); }}
            onChange={event => { setWeights(current => ({ ...current, [pool.id]: event.target.value })); setError(""); }} />
          <span>bp</span>
        </label>;
      })}
      <p role="status" className="pool-total" data-valid={valid}>
        <strong>合计 {total} bp / {total / 100}%</strong>
        {!valid && <small>请输入 0–10000 的整数，合计必须为 10000 bp。</small>}
      </p>
      {error && <p role="alert" className="error-text">{error}</p>}
      <button className="gold-button" onMouseDown={holdInputUntilClick} disabled={busy || !changed || !valid}>{busy ? "正在保存…" : "保存奖池配置"}</button>
    </form>
    {catalog && <CatalogReleaseControls catalog={catalog} adminKey={accessKey} onChanged={async product => {
      setCatalog(current => current ? { ...current, spus: current.spus.map(value => value.id === product.id ? product : value) } : current);
      await onUpdated();
    }} onNotice={onNotice} />}
    <AdminV45Controls catalog={catalog} adminKey={accessKey} onNotice={onNotice} />
    <AdminV46Controls adminKey={accessKey} onCatalogCreated={async spu => {
      setCatalog(current => current ? { ...current, spus: [...current.spus, spu] } : current);
      await onUpdated();
    }} onOrderResolved={onUpdated} onNotice={onNotice} />
  </div>;
}

function CatalogReleaseControls({ catalog, adminKey, onChanged, onNotice }: {
  catalog: Catalog; adminKey: string; onChanged: (product: Spu) => Promise<void>; onNotice: (text: string) => void;
}) {
  const keyboard = useKeyboard();
  const [item, setItem] = useState<ItemId>(1);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const product = catalog.spus.find(value => value.id === item);
  if (!product) return null;
  const held = draft ?? String(product.held_stock);
  const valid = /^\d+$/.test(held) && Number(held) <= product.held_stock + product.available_stock;

  async function update(command: CatalogAction) {
    keyboard.hide();
    setBusy(true);
    setError("");
    try {
      await onChanged(await api.updateCatalog(adminKey, item, command));
      setDraft(null);
      onNotice(command.action === "PUBLISH" ? "已发布藏品上新" : command.action === "PREVIEW" ? "已设为发售预告" : "库存配置已更新");
    } catch (err) { setError(messageFor(err)); }
    finally { setBusy(false); }
  }

  return <details className="catalog-release">
    <summary>发售与补货</summary>
    <label>目录藏品<select value={item} disabled={busy} onChange={event => {
      setItem(Number(event.target.value) as ItemId);
      setDraft(null);
      setError("");
    }}>{catalog.spus.map(value => <option value={value.id} key={value.id}>{value.title}</option>)}</select></label>
    <p className="muted">{product.release_state === "PREVIEW" ? "发售预告" : "已发布"} · 可用 {product.available_stock} · 预留 {product.held_stock}</p>
    <button className="secondary-button" disabled={busy} onClick={() => update({ action: product.release_state === "PREVIEW" ? "PUBLISH" : "PREVIEW" })}>
      {product.release_state === "PREVIEW" ? "正式发布上新" : "设为发售预告"}
    </button>
    <label>预留库存
      <KeyboardInput inputMode="numeric" value={held} disabled={busy} onBlur={() => keyboard.hide()}
        onChange={event => setDraft(event.target.value)} />
    </label>
    <p className="muted">减少预留数量会恢复可用库存。已发布藏品的关注者会收到补货消息。</p>
    <button className="secondary-button" onMouseDown={holdInputUntilClick}
      disabled={busy || !valid || Number(held) === product.held_stock} onClick={() => update({ action: "SET_HELD", heldStock: Number(held) })}>
      保存预留库存
    </button>
    {error && <p role="alert" className="error-text">{error}</p>}
  </details>;
}

function AdminV45Controls({ catalog, adminKey, onNotice }: {
  catalog: Catalog | null; adminKey: string; onNotice: (text: string) => void;
}) {
  const keyboard = useKeyboard();
  const [claimCode, setClaimCode] = useState("");
  const [campaigns, setCampaigns] = useState<AirdropCampaign[]>([]);
  const [newCode, setNewCode] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newSpuId, setNewSpuId] = useState<ItemId>(4);
  const [newMax, setNewMax] = useState("50");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [redeemed, setRedeemed] = useState<AssetBenefit | null>(null);

  useEffect(() => {
    void api.adminCampaigns(adminKey).then(data => setCampaigns(data.campaigns)).catch(() => {});
  }, [adminKey]);

  async function handleRedeemBenefit() {
    if (!claimCode.trim() || busy) return;
    keyboard.hide();
    setBusy(true);
    setError("");
    try {
      const res = await api.adminRedeemBenefit(adminKey, claimCode.trim());
      setRedeemed(res.benefit);
      setClaimCode("");
      onNotice("权益核销成功");
    } catch (err) { setError(messageFor(err)); }
    finally { setBusy(false); }
  }

  async function handleCreateCampaign() {
    if (!newCode.trim() || !newTitle.trim() || busy) return;
    keyboard.hide();
    setBusy(true);
    setError("");
    try {
      const res = await api.adminCreateCampaign(adminKey, {
        code: newCode.trim(), title: newTitle.trim(), spuId: newSpuId, maxClaims: Number(newMax) || 50,
      });
      setCampaigns(current => [res.campaign, ...current]);
      setNewCode("");
      setNewTitle("");
      onNotice("空投活动已创建");
    } catch (err) { setError(messageFor(err)); }
    finally { setBusy(false); }
  }

  async function handleToggle(id: number) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await api.adminToggleCampaign(adminKey, id);
      setCampaigns(current => current.map(c => c.id === id ? res.campaign : c));
    } catch (err) { setError(messageFor(err)); }
    finally { setBusy(false); }
  }

  return <>
    <details className="admin-disclosure">
      <summary>权益核销</summary>
      <label>核销码
        <KeyboardInput aria-label="权益核销码" value={claimCode} disabled={busy} placeholder="SRB-XXXXXXXX"
          onBlur={() => keyboard.hide()} onChange={e => { setClaimCode(e.target.value); setError(""); }} />
      </label>
      <button type="button" className="secondary-button" onMouseDown={holdInputUntilClick}
        disabled={busy || !claimCode.trim()} onClick={handleRedeemBenefit}>确认核销</button>
      {redeemed && <p className="muted">已核销：{redeemed.spuTitle} {serialLabel(redeemed.serialNo)}</p>}
      {error && <p role="alert" className="error-text">{error}</p>}
    </details>

    <details className="admin-disclosure">
      <summary>口令空投管理</summary>
      {campaigns.map(c => <div key={c.id} className="campaign-row">
        <div>
          <strong>{c.code}</strong>
          <small className="muted">{c.title} · {c.claimedCount}/{c.maxClaims}</small>
        </div>
        <button type="button" className="inbox-text-action" disabled={busy} onClick={() => handleToggle(c.id)}>
          {c.active ? "暂停" : "启用"}
        </button>
      </div>)}
      <label>新活动口令
        <KeyboardInput aria-label="新活动口令" value={newCode} disabled={busy} placeholder="如 SILK2026"
          onBlur={() => keyboard.hide()} onChange={e => { setNewCode(e.target.value); setError(""); }} />
      </label>
      <label>活动名称
        <KeyboardInput aria-label="活动名称" value={newTitle} disabled={busy} placeholder="如 丝路展馆赠礼"
          onBlur={() => keyboard.hide()} onChange={e => { setNewTitle(e.target.value); setError(""); }} />
      </label>
      {catalog && <label>空投藏品
        <select value={newSpuId} disabled={busy} onChange={e => setNewSpuId(Number(e.target.value) as ItemId)}>
          {catalog.spus.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
      </label>}
      <label>发放上限
        <KeyboardInput aria-label="发放上限" inputMode="numeric" value={newMax} disabled={busy}
          onBlur={() => keyboard.hide()} onChange={e => setNewMax(e.target.value)} />
      </label>
      <button type="button" className="secondary-button" onMouseDown={holdInputUntilClick}
        disabled={busy || !newCode.trim() || !newTitle.trim()} onClick={handleCreateCampaign}>创建口令空投</button>
    </details>
  </>;
}

function AdminV46Controls({ adminKey, onCatalogCreated, onOrderResolved, onNotice }: {
  adminKey: string;
  onCatalogCreated: (spu: Spu) => Promise<void>;
  onOrderResolved: () => Promise<void>;
  onNotice: (text: string) => void;
}) {
  const keyboard = useKeyboard();
  const [title, setTitle] = useState("");
  const [series, setSeries] = useState("丝路幻境第二季");
  const [rarity, setRarity] = useState<RarityCode>("SR");
  const [price, setPrice] = useState("68");
  const [supply, setSupply] = useState("100");
  const [releaseState, setReleaseState] = useState<"LIVE" | "PREVIEW">("LIVE");
  const [empowerment, setEmpowerment] = useState("第二季数字典藏凭证");
  const [ops, setOps] = useState<AdminOpsSnapshot | null>(null);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [txInputs, setTxInputs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function loadOpsAndLogs() {
    const [nextOps, nextLogs] = await Promise.all([api.adminOps(adminKey), api.adminAuditLogs(adminKey)]);
    setOps(nextOps);
    setLogs(nextLogs.logs);
  }

  useEffect(() => {
    void loadOpsAndLogs().catch(() => {});
  }, [adminKey]);

  async function handleCreateSpu() {
    const parsedPrice = Number(price);
    const parsedSupply = Number(supply);
    if (title.trim().length < 2 || !Number.isFinite(parsedPrice) || parsedPrice < 0 || !Number.isSafeInteger(parsedSupply) || parsedSupply < 1 || busy) {
      setError("请填写有效的藏品名称、价格与发行量");
      return;
    }
    keyboard.hide();
    setBusy(true);
    setError("");
    try {
      const res = await api.adminCreateSpu(adminKey, {
        title: title.trim(),
        series: series.trim() || "丝路幻境新季",
        rarity,
        price: parsedPrice,
        totalSupply: parsedSupply,
        releaseState,
        empowerment: empowerment.trim(),
      });
      await onCatalogCreated(res.spu);
      await loadOpsAndLogs();
      setTitle("");
      onNotice("新藏品已上架");
    } catch (err) { setError(messageFor(err)); }
    finally { setBusy(false); }
  }

  async function handleResolveOrder(orderNo: string, action: "RELEASE_STOCK" | "MARK_VERIFIED") {
    if (busy) return;
    keyboard.hide();
    setBusy(true);
    setError("");
    try {
      await api.adminResolveReview(adminKey, orderNo, {
        action,
        paymentTxId: action === "MARK_VERIFIED" ? (txInputs[orderNo] ?? "").trim() : undefined,
      });
      await Promise.all([loadOpsAndLogs(), onOrderResolved()]);
      onNotice(action === "RELEASE_STOCK" ? "已释放异常订单库存" : "已补录支付单号并排队铸造");
    } catch (err) { setError(messageFor(err)); }
    finally { setBusy(false); }
  }

  return <>
    <details className="admin-disclosure">
      <summary>新增发售藏品</summary>
      <label>藏品标题
        <KeyboardInput aria-label="新藏品标题" value={title} disabled={busy} placeholder="如 莫高窟壁画·星芒"
          onBlur={() => keyboard.hide()} onChange={e => { setTitle(e.target.value); setError(""); }} />
      </label>
      <label>所属系列
        <KeyboardInput aria-label="新藏品系列" value={series} disabled={busy}
          onBlur={() => keyboard.hide()} onChange={e => { setSeries(e.target.value); setError(""); }} />
      </label>
      <label>稀有度
        <select aria-label="新藏品稀有度" value={rarity} disabled={busy} onChange={e => setRarity(e.target.value as RarityCode)}>
          <option value="N">N</option>
          <option value="SR">SR</option>
          <option value="SSR">SSR</option>
          <option value="UR">UR</option>
          <option value="BOX">BOX 盲盒</option>
        </select>
      </label>
      <div className="admin-two-col">
        <label>价格 (元)
          <KeyboardInput aria-label="新藏品价格" inputMode="decimal" value={price} disabled={busy}
            onBlur={() => keyboard.hide()} onChange={e => { setPrice(e.target.value); setError(""); }} />
        </label>
        <label>发行量
          <KeyboardInput aria-label="新藏品发行量" inputMode="numeric" value={supply} disabled={busy}
            onBlur={() => keyboard.hide()} onChange={e => { setSupply(e.target.value); setError(""); }} />
        </label>
      </div>
      <label>初始状态
        <select aria-label="新藏品状态" value={releaseState} disabled={busy} onChange={e => setReleaseState(e.target.value as "LIVE" | "PREVIEW")}>
          <option value="LIVE">立即开售</option>
          <option value="PREVIEW">发售预告</option>
        </select>
      </label>
      <label>藏品权益
        <KeyboardInput aria-label="新藏品权益" value={empowerment} disabled={busy}
          onBlur={() => keyboard.hide()} onChange={e => setEmpowerment(e.target.value)} />
      </label>
      {error && <p role="alert" className="error-text">{error}</p>}
      <button type="button" className="secondary-button" onMouseDown={holdInputUntilClick}
        disabled={busy || title.trim().length < 2} onClick={handleCreateSpu}>创建并上新</button>
    </details>

    <details className="admin-disclosure">
      <summary>系统健康与异常对账</summary>
      <div className="inbox-toolbar">
        <button type="button" className="inbox-text-action" disabled={busy} onClick={() => void loadOpsAndLogs()}>刷新运行态</button>
      </div>
      {ops && <dl className="ops-metrics">
        <div><dt>待支付 / 铸造中</dt><dd>{ops.summary.awaitingPayment} / {ops.summary.queuedForMint}</dd></div>
        <div><dt>支付待核对</dt><dd>{ops.summary.paymentReview}</dd></div>
        <div><dt>待处理 / 失败操作</dt><dd>{ops.summary.pendingAssetOps} / {ops.summary.failedAssetOps}</dd></div>
        <div><dt>存储 · 运行时长</dt><dd>{ops.summary.storage} · {ops.summary.uptimeSec}s</dd></div>
      </dl>}
      {ops && ops.reviewOrders.length > 0 ? ops.reviewOrders.map(ro => <div key={ro.orderNo} className="ops-row">
        <div>
          <strong>{ro.orderNo}</strong>
          <small className="muted">{ro.spuTitle} · {currency(ro.amount)}</small>
        </div>
        <div className="code-row">
          <KeyboardInput aria-label={`补录支付单号 ${ro.orderNo}`} value={txInputs[ro.orderNo] ?? ""}
            placeholder="第三方支付单号" onBlur={() => keyboard.hide()}
            onChange={e => setTxInputs(cur => ({ ...cur, [ro.orderNo]: e.target.value }))} />
          <button type="button" className="inbox-text-action" disabled={busy} onMouseDown={holdInputUntilClick}
            onClick={() => handleResolveOrder(ro.orderNo, "MARK_VERIFIED")}>补录核对</button>
        </div>
        <button type="button" className="secondary-button" disabled={busy}
          onClick={() => handleResolveOrder(ro.orderNo, "RELEASE_STOCK")}>释放库存</button>
      </div>) : <p className="muted">暂无 PAYMENT_REVIEW 异常订单。</p>}
    </details>

    <details className="admin-disclosure">
      <summary>安全审计日志</summary>
      {logs.length ? <div className="audit-list">{logs.slice(0, 12).map(entry => <div className="audit-row" key={entry.id}>
        <div><strong>{entry.eventType}</strong><small className="muted">{entry.detail}</small></div>
      </div>)}</div> : <p className="muted">暂无审计记录。</p>}
    </details>
  </>;
}
