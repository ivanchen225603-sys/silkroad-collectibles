import { expect, test } from "@playwright/test";
import { fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const startPreview = `
  import { createServer as createNetServer } from "node:net";
  import { createServer } from "vite";
  const port = await new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
  const server = await createServer({ server: { host: "127.0.0.1", port, strictPort: true, ws: false, watch: null } });
  await server.listen();
  process.send(server.httpServer.address().port);
`;

function readyPort(process: ChildProcess, exited: Promise<unknown[]>): Promise<number> {
  return Promise.race([
    once(process, "message").then(([port]) => {
      if (typeof port !== "number") throw new Error("Invalid fixture port");
      return port;
    }),
    exited.then(([code]) => { throw new Error(`Fixture exited before startup (${code})`); }),
  ]);
}

test("API mode connects payment, collection, operations and the inbox to the Express contract", async ({ page }) => {
  test.setTimeout(90_000);
  const directory = await mkdtemp(join(tmpdir(), "silkroad-browser-api-"));
  const fixture = fileURLToPath(new URL("../../backend/tests/v4_e2e_suite.test.js", import.meta.url));
  const child = fork(fixture, ["serve", join(directory, "test.db"), "true"], {
    env: { ...process.env, DATABASE_URL: "", REDIS_URL: "" },
  });
  const exited = once(child, "exit");
  let preview: ChildProcess | undefined;
  let previewExited: Promise<unknown[]> | undefined;
  try {
    const port = await readyPort(child, exited);
    const backend = `http://127.0.0.1:${port}/api/v1`;
    preview = spawn(process.execPath, ["--input-type=module", "--eval", startPreview], {
      env: { ...process.env, VITE_SILKROAD_API_URL: `http://127.0.0.1:${port}` },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    previewExited = once(preview, "exit");
    await page.goto(`http://127.0.0.1:${await readyPort(preview, previewExited)}/`);
    const app = page.getByRole("region", { name: "丝路幻境" });
    await expect(app).toHaveAttribute("data-commerce-mode", "api");
    const stock = page.locator(".featured-info .muted");
    await expect(stock).toHaveText("余 500 / 500");
    await page.getByRole("button", { name: "立即购买" }).click();
    await page.getByRole("textbox", { name: "手机号" }).fill("13800007000");
    await page.getByRole("button", { name: "获取验证码" }).click();
    await expect(page.getByRole("button", { name: /秒后重发/ })).toBeDisabled();
    await expect(page.getByRole("button", { name: "一键填入演示码" })).toHaveCount(0);
    await page.getByRole("textbox", { name: "验证码" }).fill("246810");
    const createdResponse = page.waitForResponse(response => response.url() === backend + "/orders/seckill" && response.status() === 201);
    await page.getByRole("button", { name: "验证并登录" }).click();
    const { data: order } = await (await createdResponse).json();
    const checkout = page.getByRole("dialog", { name: "微信扫码支付" });
    await expect(checkout.getByAltText("微信支付二维码")).toHaveAttribute("src", /^data:image\/png;base64,/);
    await expect(checkout.getByRole("button", { name: "模拟支付成功" })).toHaveCount(0);
    await expect(stock).toHaveText("余 499 / 500");

    await page.reload();
    await page.getByRole("button", { name: /继续支付/ }).click();
    await expect(checkout.getByAltText("微信支付二维码")).toBeVisible();
    const confirmed = await page.request.post(backend + "/payments/wechat/notify", {
      headers: { "X-Fixture-Payment": "fixture-only" },
      data: { orderNo: order.orderNo, amount: order.amountMinor, currency: "CNY", state: "SUCCESS", transactionId: "fixture-" + order.orderNo },
    });
    expect(confirmed.status()).toBe(204);
    const completed = page.getByRole("dialog", { name: "已到账" });
    await completed.getByRole("button", { name: "查看我的藏品" }).click({ timeout: 12_000 });
    await expect(page.locator(".collection-card")).toHaveText(/创世盲盒.*待开启/);
    await page.getByRole("button", { name: "站内消息，1 条未读" }).click();
    const inbox = page.getByRole("dialog", { name: "站内消息" });
    await inbox.getByRole("button", { name: /藏品已到账/ }).click();
    await expect(completed).toContainText(order.orderNo);
    await completed.getByRole("button", { name: "返回站内消息" }).click();
    await expect(inbox.locator(".inbox-message")).toHaveAttribute("data-unread", "false");
    await inbox.getByRole("button", { name: "关闭面板" }).click();
    await page.getByRole("button", { name: "账本", exact: true }).click();
    await page.getByRole("button", { name: /创世盲盒.*藏品发放/ }).click();
    await expect(page.locator(".hash")).toHaveText(/^0x[0-9a-f]{64}$/);
    await page.getByRole("dialog", { name: "存证详情" }).getByRole("button", { name: "关闭面板" }).click();
    await page.getByRole("button", { name: "我的账号" }).click();
    await page.getByRole("button", { name: "我的订单", exact: true }).click();
    const history = page.getByRole("dialog", { name: "我的订单" });
    await history.getByRole("button", { name: "已到账", exact: true }).click();
    await expect(history.locator(".history-number")).toHaveText(order.orderNo);
    await history.getByRole("button", { name: "返回我的账号" }).click();
    await page.getByRole("button", { name: "运营演示台" }).click();
    const admin = page.getByRole("dialog", { name: "运营演示台" });
    await expect(admin.getByRole("button", { name: "一键填入演示密钥" })).toHaveCount(0);
    await admin.getByLabel("运营密钥").fill("e2e-admin");
    await admin.getByRole("button", { name: "验证并进入" }).click();
    await expect(admin.locator(".admin-metrics")).toContainText("已支付订单1");
    await expect(admin.locator(".admin-metrics")).toContainText("成交金额 GMV¥29.90");
    await admin.getByLabel("SSR 权重").fill("10000");
    await admin.getByLabel("SR 权重", { exact: true }).fill("0");
    await admin.getByLabel("N 权重").fill("0");
    const update = page.waitForResponse(res => res.url() === backend + "/admin/pool-config" && res.status() === 200);
    await admin.getByRole("button", { name: "保存奖池配置" }).click();
    const updated = await update;
    expect(updated.request().headers()["x-admin-key"]).toBe("e2e-admin");
    expect(updated.request().postDataJSON()).toEqual({ configs: [
      { id: 1, probability_bp: 10000 }, { id: 2, probability_bp: 0 }, { id: 3, probability_bp: 0 },
    ] });
    await expect(page.locator(".toast")).toHaveText("盲盒奖池已更新");
    await admin.getByRole("button", { name: "关闭面板" }).click();
    await page.getByRole("button", { name: "发售", exact: true }).click();
    await page.getByRole("button", { name: "查看创世盲盒详情" }).click();
    const box = page.getByRole("dialog", { name: "赛博敦煌·创世盲盒" });
    await expect(box).toContainText("100% SSR · 0% SR · 0% N");
    await box.getByRole("button", { name: "关注藏品" }).click();
    await expect(box.getByRole("button", { name: "已关注" })).toBeVisible();
    await box.getByRole("button", { name: "关闭面板" }).click();
    for (const data of [{ action: "PREVIEW" }, { action: "PUBLISH" }, { action: "SET_HELD", heldStock: 2 }, { action: "SET_HELD", heldStock: 0 }]) {
      const updated = await page.request.post(backend + "/admin/catalog/1", { data, headers: { "X-Admin-Key": "e2e-admin" } });
      expect(updated.status()).toBe(200);
    }
    await page.getByRole("button", { name: "站内消息，2 条未读" }).click();
    await expect(inbox.getByRole("button", { name: /关注的藏品已上新/ })).toBeVisible();
    await inbox.getByRole("button", { name: /关注的藏品已补货/ }).click();
    await box.getByRole("button", { name: "返回站内消息" }).click();
    await inbox.getByRole("button", { name: "全部已读" }).click();
    await expect(inbox.locator('.inbox-message[data-unread="true"]')).toHaveCount(0);
    await inbox.getByRole("button", { name: "关注", exact: true }).click();
    await expect(inbox.getByRole("button", { name: /创世盲盒.*余 499/ })).toBeVisible();
    await inbox.getByRole("button", { name: "关闭面板" }).click();
    await page.locator(".app-tabs").getByRole("button", { name: "藏品", exact: true }).click();
    await page.locator(".collection-card").filter({ hasText: "待开启" }).click();
    await box.getByRole("button", { name: "开启盲盒" }).click();
    const reward = page.getByRole("dialog", { name: "获得新藏品" });
    await expect(reward.locator(".rarity")).toHaveText("SSR");
    await reward.getByRole("button", { name: "查看藏品" }).click();
    await page.locator(".collection-card").filter({ hasText: "九色神鹿" }).click();
    const detail = page.getByRole("dialog", { name: "九色神鹿·流光典藏" });
    await detail.getByRole("button", { name: "全屏鉴赏" }).click();
    const archive = page.getByRole("dialog", { name: "全屏鉴赏" });
    await expect(archive.locator(".hash")).toHaveText(/^0x[0-9a-f]{64}$/);
    await archive.getByRole("button", { name: "收起全屏鉴赏" }).click();
    await detail.getByRole("button", { name: "生成收藏卡" }).click();
    const poster = page.getByRole("dialog", { name: "收藏卡预览" });
    await expect(poster.getByRole("img", { name: "九色神鹿·流光典藏收藏卡海报" })).toHaveJSProperty("naturalWidth", 840);
    await poster.getByRole("button", { name: "返回藏品详情" }).click();
    await detail.getByRole("button", { name: "领取权益凭证" }).click();
    await expect(detail.locator(".benefit-code-row .hash")).toHaveText(/^SRB-[A-F0-9]{8}$/);
    await detail.getByRole("button", { name: "关闭面板" }).click();
    await page.getByRole("button", { name: "我的账号" }).click();
    await page.getByRole("button", { name: "口令兑换" }).click();
    const redeem = page.getByRole("dialog", { name: "口令空投" });
    await redeem.getByRole("textbox", { name: "活动口令" }).fill("DUNHUANG2026");
    await redeem.getByRole("button", { name: "立即兑换" }).click();
    await expect(reward.locator(".rarity")).toHaveText("N");
    await reward.getByRole("button", { name: "关闭面板" }).click();
    await page.getByRole("button", { name: "账本", exact: true }).click();
    await page.getByRole("group", { name: "账本视图" }).getByRole("button", { name: "链上验真" }).click();
    await page.getByRole("button", { name: "查验最近一笔存证" }).click();
    await expect(page.locator(".verify-cert")).toContainText("链上真实确权");
  } finally {
    await page.close();
    preview?.kill();
    if (child.connected) child.send("stop");
    const timeout = setTimeout(() => child.kill(), 5000);
    try { await Promise.all([previewExited, exited]); }
    finally { clearTimeout(timeout); }
    await rm(directory, { recursive: true, force: true });
  }
});
