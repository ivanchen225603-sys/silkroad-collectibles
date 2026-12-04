import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const demoPhone = "13800000000";

async function sendCode(page: Page, phone: string) {
  await page.getByRole("textbox", { name: "手机号" }).fill(phone);
  await page.getByRole("button", { name: "获取验证码" }).click();
}

async function verifyCode(page: Page) {
  await page.getByRole("button", { name: "一键填入演示码" }).click();
  await page.getByRole("button", { name: "验证并登录" }).click();
}

function tab(page: Page, name: string) {
  return page.getByRole("navigation", { name: "主要页面" }).getByRole("button", { name, exact: true });
}

async function buyBox(page: Page) {
  await tab(page, "发售").click();
  await page.locator(".featured-action").getByRole("button", { name: "立即购买" }).click();
  const payment = page.getByRole("dialog", { name: "微信扫码支付" });
  await expect(payment.getByAltText("演示用微信支付二维码")).toBeVisible();
  return payment;
}

async function signIn(page: Page) {
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await sendCode(page, demoPhone);
  await verifyCode(page);
  await expect(page.getByRole("button", { name: "我的账号" })).toBeVisible();
}

async function giftDeer(page: Page) {
  await tab(page, "藏品").click();
  await page.locator(".collection-card").filter({ hasText: "#0081" }).click();
  await page.getByRole("button", { name: "转赠藏品" }).click();
  return page.getByRole("dialog", { name: "转赠藏品" });
}

test("switching phones bypasses the old cooldown while the matching phone stays throttled", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await sendCode(page, "13900000000");
  const resend = page.getByRole("button", { name: /秒后重发/ });
  await expect(resend).toBeDisabled();

  const phoneInput = page.getByRole("textbox", { name: "手机号" });
  await phoneInput.fill(demoPhone);
  await expect(page.getByRole("button", { name: "获取验证码" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "一键填入演示码" })).toHaveCount(0);
  await phoneInput.fill("13900000000");
  await expect(resend).toBeDisabled();
  await sendCode(page, demoPhone);
  await expect(resend).toBeDisabled();
  await verifyCode(page);
  await expect(page.getByRole("button", { name: "我的账号" })).toBeVisible();
});

test("copying the same receipt twice restarts the toast animation and lifetime", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await sendCode(page, demoPhone);
  await verifyCode(page);
  await page.getByRole("button", { name: "账本", exact: true }).click();
  await page.getByRole("button", { name: /九色神鹿·流光典藏.*藏品发放/ }).click();
  const copy = page.getByRole("button", { name: "复制存证编号" });
  const toast = page.locator(".toast");

  await copy.click();
  await expect(toast).toHaveText("已复制存证编号");
  const firstToast = await toast.elementHandle();
  await page.clock.fastForward(1500);
  await copy.click();
  await expect.poll(() => firstToast.evaluate(element => element.isConnected)).toBe(false);
  await expect(toast).toHaveCSS("animation-name", "toast-enter");
  await page.clock.fastForward(1000);
  await expect(toast).toHaveText("已复制存证编号");
  await page.clock.fastForward(1500);
  await expect(toast).toHaveCount(0);
});

test("an expired order explains released stock and can be purchased again", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("button", { name: "立即购买" }).click();
  await sendCode(page, demoPhone);
  await verifyCode(page);
  await expect(page.getByRole("dialog", { name: "微信扫码支付" })).toBeVisible();
  const stock = page.locator(".featured-info .muted");
  await expect(stock).toHaveText("余 127 / 500");

  await page.clock.fastForward(901_000);
  const dialog = page.getByRole("dialog", { name: "已过期" });
  const status = dialog.getByRole("status");
  await expect(status).toContainText("订单已过期");
  await expect(status).toContainText("超时未支付，预留库存已释放。");
  await expect(stock).toHaveText("余 128 / 500");
  await expect(page.locator(".order-strip")).toHaveCount(0);
  await dialog.getByRole("button", { name: "重新购买" }).click();
  await expect(page.getByRole("dialog", { name: "微信扫码支付" })).toBeVisible();
  await expect(stock).toHaveText("余 127 / 500");
});

test("a pending order survives tab changes and reload, deduplicates, and releases stock on cancel", async ({ page }) => {
  await page.goto("/");
  await signIn(page);
  const stock = page.locator(".featured-info .muted");
  const payment = await buyBox(page);
  await expect(stock).toHaveText("余 127 / 500");
  await payment.getByRole("button", { name: "关闭面板" }).click();
  await tab(page, "账本").click();
  await expect(page.locator(".order-strip")).toContainText(/待支付 · \d{2}:\d{2}/);
  await page.reload();
  await expect(page.getByRole("button", { name: "我的账号" })).toBeVisible();
  await buyBox(page);
  await expect(stock).toHaveText("余 127 / 500");
  await expect(page.locator(".order-more")).toHaveCount(0);
  await payment.getByRole("button", { name: "取消订单" }).click();
  await expect(page.locator(".order-strip")).toHaveCount(0);
  await expect(stock).toHaveText("余 128 / 500");
  await expect(page.locator(".toast")).toHaveText("订单已取消，库存已释放");
});

test("confirmed payment delivers five blind boxes and the fifth reveal is guaranteed after an early SSR", async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => { Math.random = () => 0.05; });
  await page.goto("/");
  await signIn(page);
  const gift = await giftDeer(page);
  await gift.getByRole("textbox", { name: "接收人手机号" }).fill("13900000000");
  await gift.getByRole("button", { name: "确认转赠" }).click();
  await expect(gift).toBeHidden();
  const results = ["SSR", "N", "N", "N", "SR"];
  for (const [index, rarity] of results.entries()) {
    const payment = await buyBox(page);
    await payment.getByRole("button", { name: "模拟支付成功" }).click();
    await expect(page.getByRole("dialog", { name: "发放中" })).toContainText("已确认支付");
    const delivered = page.getByRole("dialog", { name: "已到账" });
    await delivered.getByRole("button", { name: "查看我的藏品" }).click();
    await page.locator(".collection-card").filter({ hasText: "待开启" }).click();
    const box = page.getByRole("dialog", { name: "赛博敦煌·创世盲盒" });
    await expect(box).toContainText(`已开启 ${index} 个 · 距下次保底 ${5 - index} 次`);
    await box.getByRole("button", { name: "开启盲盒" }).click();
    const opening = box.getByRole("button", { name: "正在开启…" });
    await expect(opening).toBeDisabled();
    await opening.dispatchEvent("click");
    const reward = page.getByRole("dialog", { name: "获得新藏品" });
    await expect(reward.locator(".rarity")).toHaveText(rarity);
    await expect(reward.locator(".reward-meta")).toContainText(/编号 #\d{4}/);
    if (index === 0) {
      await expect(reward).toContainText("图鉴新收录");
      await page.evaluate(() => { Math.random = () => 0.9; });
    }
    if (index === 4) await expect(reward).toContainText("第 5 次保底");
    else await expect(reward.getByText("第 5 次保底")).toHaveCount(0);
    await reward.getByRole("button", { name: "查看藏品" }).click();
    await expect(page.locator(".collection-card").filter({ hasText: "待开启" })).toHaveCount(0);
  }
  await tab(page, "账本").click();
  await page.locator(".ledger-filters").getByRole("button", { name: "开启" }).click();
  await expect(page.locator(".record")).toHaveCount(5);
});

test("synthesis consumes the listed serials, creates UR and marks the album badge unread", async ({ page }) => {
  await page.goto("/");
  await signIn(page);
  await tab(page, "合成").click();
  await page.locator(".recipe-card").filter({ hasText: "乾坤金龙" }).getByRole("button", { name: "合成藏品" }).click();
  const confirm = page.getByRole("dialog", { name: "确认合成" });
  const materials = await confirm.locator(".consumed-list strong").allTextContents();
  expect(materials).toEqual(["#0083", "#0084", "#0082"]);
  await confirm.getByRole("button", { name: "确认消耗并合成" }).click();
  const reward = page.getByRole("dialog", { name: "获得新藏品" });
  await expect(reward.locator(".rarity")).toHaveText("UR");
  await expect(reward).toContainText("图鉴新收录");
  await expect(page.locator(".toast")).toHaveText("已解锁「创世大藏家」勋章");
  await reward.getByRole("button", { name: "查看藏品" }).click();
  await expect(page.locator(".collection-card").filter({ hasText: "乾坤金龙" })).toHaveCount(1);
  for (const serial of materials) await expect(page.locator(".collection-card").filter({ hasText: serial })).toHaveCount(0);
  await expect(tab(page, "图鉴，有未读勋章")).toBeVisible();
  await tab(page, "图鉴，有未读勋章").click();
  await expect(page.locator(".unread-dot")).toHaveCount(0);
  await expect(page.locator(".badge-card")).toContainText("勋章已解锁");
  await page.locator(".badge-card").click();
  await page.getByRole("button", { name: "生成收藏卡" }).click();
  const badgePoster = page.getByRole("dialog", { name: "收藏卡预览" });
  await expect(badgePoster.getByRole("img", { name: "创世大藏家收藏卡海报" })).toHaveJSProperty("naturalWidth", 840);
  await badgePoster.getByRole("button", { name: "返回勋章面板" }).click();
  await expect(page.getByRole("dialog", { name: "创世大藏家" }).getByTestId("showcase-frame")).toBeVisible();
  await page.getByRole("button", { name: "关闭面板" }).click();
  await page.getByRole("button", { name: "站内消息，2 条未读" }).click();
  await page.getByRole("button", { name: /勋章已解锁.*创世大藏家/ }).click();
  const badge = page.getByRole("dialog", { name: "创世大藏家" });
  await badge.getByRole("button", { name: "返回站内消息" }).click();
  await expect(page.getByRole("button", { name: /勋章已解锁.*创世大藏家/ })).toHaveAttribute("data-unread", "false");
  await page.getByRole("button", { name: /藏品合成完成.*乾坤金龙/ }).click();
  const dragon = page.getByRole("dialog", { name: "乾坤金龙·至尊图腾" });
  await expect(dragon).toContainText("藏品编号");
  await dragon.getByRole("button", { name: "返回站内消息" }).click();
  await expect(page.locator('.inbox-message[data-unread="true"]')).toHaveCount(0);
});

test("transfer rejects self, shows a masked receipt and logout clears the visible account state", async ({ page }) => {
  test.setTimeout(32_000);
  await page.goto("/");
  await signIn(page);
  const gift = await giftDeer(page);
  const recipient = gift.getByRole("textbox", { name: "接收人手机号" });
  await recipient.fill("123");
  await gift.getByRole("button", { name: "确认转赠" }).click();
  await expect(gift.getByRole("alert")).toHaveText("请输入有效的11位手机号");
  await recipient.fill(demoPhone);
  await gift.getByRole("button", { name: "确认转赠" }).click();
  await expect(gift.getByRole("alert")).toHaveText("不能转赠给自己");
  await recipient.fill("13900000000");
  await gift.getByRole("button", { name: "确认转赠" }).click();
  await expect(page.locator(".collection-card").filter({ hasText: "#0081" })).toHaveCount(0);
  await tab(page, "账本").click();
  await page.locator(".ledger-filters").getByRole("button", { name: "转赠" }).click();
  await expect(page.locator(".record")).toHaveCount(1);
  await page.locator(".record").click();
  const receipt = page.getByRole("dialog", { name: "存证详情" });
  await expect(receipt).toContainText("接收人 139 **** 0000");
  await expect(receipt.locator(".hash")).toHaveText(/^0x[0-9a-f]{64}$/);
  await receipt.getByRole("button", { name: "关闭面板" }).click();
  const order = await buyBox(page);
  await order.getByRole("button", { name: "关闭面板" }).click();
  await page.getByRole("button", { name: "我的账号" }).click();
  await page.getByRole("button", { name: "退出登录" }).click();
  await expect(page.locator(".order-strip")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "登录", exact: true })).toBeVisible();
  await tab(page, "藏品").click();
  await expect(page.getByText("登录查看藏品")).toBeVisible();
  await tab(page, "账本").click();
  await expect(page.getByText("暂无存证记录")).toBeVisible();
  await tab(page, "图鉴").click();
  await expect(page.locator(".badge-card")).toContainText("已收录 0 / 4 件藏品");
  await page.getByRole("button", { name: "站内消息", exact: true }).click();
  await sendCode(page, "13900000000");
  await verifyCode(page);
  await page.getByRole("button", { name: /收到藏品转赠.*九色神鹿/ }).click();
  const received = page.getByRole("dialog", { name: "九色神鹿·流光典藏" });
  await expect(received).toContainText("#0081");
  await received.getByRole("button", { name: "返回站内消息" }).click();
  await expect(page.locator(".inbox-message")).toHaveAttribute("data-unread", "false");
  await page.getByRole("button", { name: /收到藏品转赠.*九色神鹿/ }).click();
  await received.getByRole("button", { name: "转赠藏品" }).click();
  const sendBack = page.getByRole("dialog", { name: "转赠藏品" });
  await sendBack.getByRole("textbox", { name: "接收人手机号" }).fill(demoPhone);
  await sendBack.getByRole("button", { name: "确认转赠" }).click();
  await sendBack.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "站内消息", exact: true }).click();
  await page.getByRole("button", { name: /收到藏品转赠.*九色神鹿/ }).click();
  await expect(receipt).toContainText("接收人 139 **** 0000");
});

test("the inbox resumes login, links delivered orders and keeps unread state across reloads", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "站内消息", exact: true }).click();
  await sendCode(page, demoPhone);
  await verifyCode(page);
  const inbox = page.getByRole("dialog", { name: "站内消息" });
  await expect(inbox).toContainText("暂无站内消息");
  await inbox.getByRole("button", { name: "关闭面板" }).click();
  const checkout = await buyBox(page);
  await checkout.getByRole("button", { name: "模拟支付成功" }).click();
  const delivered = page.getByRole("dialog", { name: "已到账" });
  await delivered.getByRole("button", { name: "关闭面板" }).click();
  await page.reload();
  await page.getByRole("button", { name: "站内消息，1 条未读" }).click();
  await inbox.getByRole("button", { name: /藏品已到账.*创世盲盒/ }).click();
  await expect(delivered.getByRole("status")).toContainText("已到账");
  await expect(delivered.locator(".hash")).toHaveText(/^MOCK-/);
  await delivered.getByRole("button", { name: "返回站内消息" }).click();
  await expect(inbox.locator(".inbox-message")).toHaveAttribute("data-unread", "false");
  await page.reload();
  await expect(page.getByRole("button", { name: "站内消息", exact: true })).toBeVisible();
  await expect(page.locator(".inbox-dot")).toHaveCount(0);
});

test("followed catalogue launch and restock alerts link to products and support unfollow and read-all", async ({ page }) => {
  test.setTimeout(42_000);
  await page.goto("/");
  await signIn(page);
  await page.getByRole("button", { name: "查看创世盲盒详情" }).click();
  const product = page.getByRole("dialog", { name: "赛博敦煌·创世盲盒" });
  await product.getByRole("button", { name: "关注藏品" }).click();
  await expect(product.getByRole("button", { name: "已关注" })).toHaveAttribute("aria-pressed", "true");
  await product.getByRole("button", { name: "关闭面板" }).click();
  await page.getByRole("button", { name: "我的账号" }).click();
  await page.getByRole("button", { name: "运营演示台" }).click();
  const console = page.getByRole("dialog", { name: "运营演示台" });
  await console.getByRole("button", { name: "一键填入演示密钥" }).click();
  await console.getByRole("button", { name: "验证并进入" }).click();
  await console.getByText("发售与补货", { exact: true }).click();
  await console.getByRole("button", { name: "设为发售预告" }).click();
  await expect(console.locator(".catalog-release")).toContainText("发售预告 · 可用 128");
  await console.getByRole("button", { name: "正式发布上新" }).click();
  const hold = console.getByRole("textbox", { name: "预留库存" });
  const save = console.getByRole("button", { name: "保存预留库存" });
  await hold.fill("4");
  await save.click();
  await expect(console.locator(".catalog-release")).toContainText("可用 124 · 预留 4");
  await hold.fill("");
  await expect(hold).toHaveValue("");
  await expect(save).toBeDisabled();
  await hold.fill("0");
  await save.click();
  await expect(console.locator(".catalog-release")).toContainText("可用 128 · 预留 0");
  await console.getByRole("button", { name: "关闭面板" }).click();
  await page.getByRole("button", { name: "站内消息，2 条未读" }).click();
  const inbox = page.getByRole("dialog", { name: "站内消息" });
  await expect(inbox.getByRole("button", { name: /关注的藏品已补货/ })).toBeVisible();
  await inbox.getByRole("button", { name: /关注的藏品已上新/ }).click();
  await expect(product.getByRole("button", { name: "已关注" })).toBeVisible();
  await product.getByRole("button", { name: "返回站内消息" }).click();
  await inbox.getByRole("button", { name: "全部已读" }).click();
  await expect(inbox.locator('.inbox-message[data-unread="true"]')).toHaveCount(0);
  await inbox.getByRole("button", { name: "关注", exact: true }).click();
  await expect(inbox.getByRole("button", { name: /创世盲盒.*余 128/ })).toBeVisible();
  await inbox.getByRole("button", { name: "取消关注赛博敦煌·创世盲盒" }).click();
  await expect(inbox).toContainText("暂无关注的藏品");
});

test("the 3D archive tilts, resets on release and honors reduced motion before rendering a 2x PNG", async ({ page }) => {
  test.setTimeout(32_000);
  await page.goto("/");
  await signIn(page);
  await tab(page, "藏品").click();
  await page.locator(".collection-card").filter({ hasText: "#0081" }).click();
  const asset = page.getByRole("dialog", { name: "九色神鹿·流光典藏" });
  const frame = asset.getByTestId("showcase-frame");
  await expect.poll(async () => asset.evaluate(node => Math.abs(node.getBoundingClientRect().bottom -
    node.closest("[data-phone-screen]")!.getBoundingClientRect().bottom))).toBeLessThan(2);
  const photo = await frame.boundingBox();
  if (!photo) throw new Error("Showcase card did not render");
  await page.mouse.move(photo.x + photo.width / 2, photo.y + photo.height / 2);
  await page.mouse.down();
  await page.mouse.move(photo.x + photo.width + 25, photo.y + 12, { steps: 8 });
  await expect(frame).toHaveAttribute("data-tilting", "true");
  expect(await frame.evaluate(node => (node as HTMLElement).style.getPropertyValue("--tilt-y"))).toBe("12deg");
  await page.mouse.up();
  await expect(frame).not.toHaveAttribute("data-tilting", "true");
  expect(await frame.evaluate(node => (node as HTMLElement).style.getPropertyValue("--tilt-y"))).toBe("");

  await asset.getByRole("button", { name: "全屏鉴赏" }).click();
  const archive = page.getByRole("dialog", { name: "全屏鉴赏" });
  await expect(archive.locator(".archive-fields")).toContainText("SSR");
  await expect(archive.locator(".archive-fields")).toContainText("#0081");
  await expect(archive.locator(".archive-fields")).toContainText("总发行量50");
  await expect(archive.locator(".hash")).toHaveText(/^0x[0-9a-f]{64}$/);
  await expect(archive.getByText("敦煌背景")).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(archive.locator(".showcase-surface")).toHaveCSS("transform", "none");
  await expect(archive.locator(".showcase-hint")).toBeHidden();
  await archive.getByRole("button", { name: "收起全屏鉴赏" }).click();
  await asset.getByRole("button", { name: "生成收藏卡" }).click();
  const poster = page.getByRole("dialog", { name: "收藏卡预览" });
  const art = poster.getByRole("img", { name: "九色神鹿·流光典藏收藏卡海报" });
  await expect(art).toHaveJSProperty("naturalWidth", 840);
  await expect(art).toHaveJSProperty("naturalHeight", 1280);
  const downloading = page.waitForEvent("download");
  await poster.getByRole("button", { name: "保存图片" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/0081\.png$/);
  const contents = await readFile((await download.path())!);
  expect(contents.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  await expect(page.locator(".toast")).toHaveText("收藏卡图片已开始下载");
  await poster.getByRole("button", { name: "返回藏品详情" }).click();
  await expect(asset).toBeVisible();
});

test("order center filters archived orders, resumes details and buys cancelled orders again", async ({ page }) => {
  test.setTimeout(34_000);
  await page.goto("/");
  await signIn(page);
  const payment = await buyBox(page);
  await payment.getByRole("button", { name: "取消订单" }).click();
  await payment.waitFor({ state: "hidden" });
  await buyBox(page);
  await payment.getByRole("button", { name: "模拟支付成功" }).click();
  const arrived = page.getByRole("dialog", { name: "已到账" });
  await arrived.getByRole("button", { name: "关闭面板" }).click();
  await arrived.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "我的账号" }).click();
  await page.getByRole("button", { name: "我的订单", exact: true }).click();
  const history = page.getByRole("dialog", { name: "我的订单" });
  const filters = history.getByRole("region", { name: "订单状态筛选" });
  await expect(history.locator(".history-order")).toHaveCount(2);
  await expect(history.locator(".history-number").first()).toHaveText(/^MOCK-/);
  expect(await filters.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
  await filters.getByRole("button", { name: "已过期" }).click();
  await expect(history.getByText("暂无订单")).toBeVisible();
  await filters.getByRole("button", { name: "已取消" }).click();
  await expect(history.locator(".history-order")).toHaveCount(1);
  await history.getByRole("button", { name: "重新购买" }).click();
  await expect(payment.getByAltText("演示用微信支付二维码")).toBeVisible();
  await payment.getByRole("button", { name: "返回我的订单" }).click();
  await expect(filters.getByRole("button", { name: "已取消" })).toHaveAttribute("aria-pressed", "true");
  await filters.getByRole("button", { name: "待支付" }).click();
  await expect(history.locator(".history-order")).toContainText(/剩余 \d{2}:\d{2}/);
  await history.getByRole("button", { name: "继续支付" }).click();
  await expect(payment).toBeVisible();
  await payment.getByRole("button", { name: "取消订单" }).click();
  await expect(history).toBeVisible();
  await filters.getByRole("button", { name: "已到账" }).click();
  await history.getByRole("button", { name: "查看我的藏品" }).click();
  await expect(page.getByRole("heading", { name: "我的藏品" })).toBeVisible();
});

test("the demo operations console validates keys and pool totals, then updates the public odds and draw", async ({ page }) => {
  test.setTimeout(35_000);
  await page.goto("/");
  await signIn(page);
  await page.getByRole("button", { name: "我的账号" }).click();
  await page.getByRole("button", { name: "运营演示台" }).click();
  const console = page.getByRole("dialog", { name: "运营演示台" });
  await console.getByLabel("运营密钥").fill("incorrect");
  await console.getByRole("button", { name: "验证并进入" }).click();
  await expect(console.getByRole("alert")).toHaveText("Admin 密钥校验失败");
  await console.getByRole("button", { name: "一键填入演示密钥" }).click();
  await console.getByRole("button", { name: "验证并进入" }).click();
  await expect(console.getByRole("heading", { name: "数据看板" })).toBeVisible();
  await expect(console.locator(".admin-metrics")).toContainText("成交金额 GMV¥0.00");
  await console.getByLabel("SSR 权重").fill("10000");
  const save = console.getByRole("button", { name: "保存奖池配置" });
  await expect(console.getByRole("status")).toContainText("19000 bp");
  await expect(save).toBeDisabled();
  await console.getByLabel("SR 权重", { exact: true }).fill("0");
  await console.getByLabel("N 权重").fill("0");
  await expect(console.getByRole("status")).toContainText("10000 bp / 100%");
  await save.click();
  await expect(page.locator(".toast")).toHaveText("盲盒奖池已更新");
  await console.getByRole("button", { name: "关闭面板" }).click();
  await console.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "查看创世盲盒详情" }).click();
  const offer = page.getByRole("dialog", { name: "赛博敦煌·创世盲盒" });
  await expect(offer).toContainText("100% SSR · 0% SR · 0% N");
  await offer.getByRole("button", { name: "立即购买" }).click();
  await page.getByRole("button", { name: "模拟支付成功" }).click();
  await page.getByRole("dialog", { name: "已到账" }).getByRole("button", { name: "查看我的藏品" }).click();
  await page.locator(".collection-card").filter({ hasText: "待开启" }).click();
  await page.getByRole("button", { name: "开启盲盒" }).click();
  await expect(page.getByRole("dialog", { name: "获得新藏品" }).locator(".rarity")).toHaveText("SSR");
});

test("collector profile, collection search/rarity filter and benefit claim-redemption work end-to-end", async ({ page, context }) => {
  test.setTimeout(35_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await signIn(page);

  await page.getByRole("button", { name: "我的账号" }).click();
  const account = page.getByRole("dialog", { name: "我的账号" });
  await account.getByRole("button", { name: "修改昵称" }).click();
  await account.getByRole("textbox", { name: "藏家昵称" }).fill("敦煌画师");
  await account.getByRole("button", { name: "保存昵称" }).click();
  await expect(account).toContainText("敦煌画师");
  await account.getByRole("button", { name: "复制地址" }).click();
  await expect(page.locator(".toast")).toHaveText("已复制钱包地址");
  await account.getByRole("button", { name: "关闭面板" }).click();

  await tab(page, "藏品").click();
  await page.getByRole("group", { name: "稀有度筛选" }).getByRole("button", { name: "SSR" }).click();
  await expect(page.locator(".collection-card")).toHaveCount(1);
  await page.getByRole("textbox", { name: "搜索藏品" }).fill("0081");
  await expect(page.locator(".collection-card")).toHaveCount(1);
  await page.locator(".collection-card").click();

  const detail = page.getByRole("dialog", { name: "九色神鹿·流光典藏" });
  await detail.getByRole("button", { name: "领取权益凭证" }).click();
  const claimCode = (await detail.locator(".benefit-code-row .hash").textContent())?.trim() ?? "";
  expect(claimCode).toMatch(/^SRB-[A-F0-9]{8}$/);
  await detail.getByRole("button", { name: "关闭面板" }).click();

  await page.getByRole("button", { name: "我的账号" }).click();
  await page.getByRole("button", { name: "运营演示台" }).click();
  const admin = page.getByRole("dialog", { name: "运营演示台" });
  await admin.getByRole("button", { name: "一键填入演示密钥" }).click();
  await admin.getByRole("button", { name: "验证并进入" }).click();
  await admin.getByText("权益核销", { exact: true }).click();
  await admin.getByRole("textbox", { name: "权益核销码" }).fill(claimCode);
  await admin.getByRole("button", { name: "确认核销" }).click();
  await expect(admin).toContainText("已核销：九色神鹿·流光典藏 #0081");
  await admin.getByRole("button", { name: "返回我的账号" }).click();

  await account.getByRole("button", { name: "我的权益" }).click();
  const benefits = page.getByRole("dialog", { name: "我的权益" });
  await expect(benefits.locator(".benefit-pill")).toHaveText("已核销");
});

test("airdrop redemption and public on-chain explorer verify minted collectibles", async ({ page }) => {
  await page.goto("/");
  await signIn(page);

  await page.getByRole("button", { name: "我的账号" }).click();
  await page.getByRole("button", { name: "口令兑换" }).click();
  const redeem = page.getByRole("dialog", { name: "口令空投" });
  await redeem.getByRole("button", { name: "一键填入演示口令" }).click();
  await redeem.getByRole("button", { name: "立即兑换" }).click();
  const reward = page.getByRole("dialog", { name: "获得新藏品" });
  await expect(reward.locator(".rarity")).toHaveText("N");
  await reward.getByRole("button", { name: "关闭面板" }).click();

  await tab(page, "账本").click();
  await page.getByRole("group", { name: "账本视图" }).getByRole("button", { name: "链上验真" }).click();
  await page.getByRole("button", { name: "查验最近一笔存证" }).click();
  await expect(page.locator(".verify-cert")).toContainText("链上真实确权");
  await page.getByRole("textbox", { name: "链上查验输入" }).fill("#0081");
  await page.getByRole("button", { name: "核验" }).click();
  await expect(page.locator(".verify-cert")).toContainText("九色神鹿·流光典藏 #0081");
});

test("admin creates a dynamic Season-2 SPU which renders in shop and logs an audit entry", async ({ page }) => {
  await page.goto("/");
  await signIn(page);

  await page.getByRole("button", { name: "我的账号" }).click();
  await page.getByRole("button", { name: "运营演示台" }).click();
  const consoleDialog = page.getByRole("dialog", { name: "运营演示台" });
  await consoleDialog.getByRole("button", { name: "一键填入演示密钥" }).click();
  await consoleDialog.getByRole("button", { name: "验证并进入" }).click();

  await consoleDialog.getByText("新增发售藏品", { exact: true }).click();
  await consoleDialog.getByRole("textbox", { name: "新藏品标题" }).fill("月牙泉·青金琉璃");
  await consoleDialog.getByRole("button", { name: "创建并上新" }).click();
  await expect(page.locator(".toast")).toHaveText("新藏品已上架");

  await consoleDialog.getByText("安全审计日志", { exact: true }).click();
  await expect(consoleDialog.locator(".audit-list")).toContainText("ADMIN_SPU_CREATED");
  await expect(consoleDialog.locator(".audit-list")).toContainText("月牙泉·青金琉璃");

  await consoleDialog.getByRole("button", { name: "关闭面板" }).click();
  await expect(page.locator(".market-list")).toContainText("月牙泉·青金琉璃");
  await page.locator(".market-card").filter({ hasText: "月牙泉·青金琉璃" }).click();
  const detail = page.getByRole("dialog", { name: "月牙泉·青金琉璃" });
  await expect(detail).toContainText("丝路幻境第二季");
  await expect(detail.getByRole("button", { name: "立即购买" })).toBeEnabled();
});
