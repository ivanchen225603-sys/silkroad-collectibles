<template>
  <view class="page-wrap">
    <view class="live-ticker">
      <text class="ticker-dot">● LIVE</text>
      <text class="ticker-text">{{ liveTickerText }}</text>
    </view>

    <view class="hud-card" v-if="user">
      <view class="hud-top">
        <view>
          <view class="name-row">
            <text class="user-name">{{ user.real_name }}</text>
            <text v-if="user.sbt_badge_unlocked" class="sbt-crown">🏅 创世大藏家</text>
          </view>
          <text class="wallet-addr">{{ user.wallet_address.slice(0, 12) }}...{{ user.wallet_address.slice(-6) }}</text>
        </view>
        <view class="sub-btn" @click="subscribeDrop">
          {{ user.subscribed_drop ? '🔔 已订阅开售' : '🔕 开启开售提醒' }}
        </view>
      </view>
    </view>

    <view v-if="!user" class="hud-card checkout">
      <text class="sec-title">手机号验证</text>
      <input v-model.trim="phone" type="number" maxlength="11" placeholder="11 位手机号" />
      <view class="verify-row">
        <input v-model.trim="code" type="number" maxlength="10" placeholder="短信验证码" />
        <button size="mini" :disabled="authBusy || resendAt > Date.now()" @click="sendCode">发送验证码</button>
      </view>
      <button size="mini" :disabled="authBusy" @click="verifyPhone">验证并登录</button>
      <text v-if="authMessage" class="sec-sub">{{ authMessage }}</text>
    </view>

    <view v-if="checkout" class="hud-card checkout">
      <text class="sec-title">微信扫码支付</text>
      <image :src="checkout.qrCode" class="payment-qr" mode="aspectFit" />
      <text>¥ {{ (checkout.amountMinor / 100).toFixed(2) }}</text>
      <text class="sec-sub">请在 {{ new Date(checkout.expiresAt).toLocaleTimeString() }} 前完成支付</text>
      <view class="verify-row">
        <button size="mini" @click="checkPayment">刷新支付状态</button>
        <button size="mini" @click="cancelOrder(checkout.orderNo)">取消订单</button>
      </view>
    </view>

    <view v-if="pendingOrders.length" class="hud-card">
      <view v-for="order in pendingOrders" :key="order.order_no" class="verify-row">
        <text class="sec-sub">{{ order.order_no }} · ¥ {{ Number(order.amount).toFixed(2) }}</text>
        <button size="mini" @click="showCheckout(order.order_no)">继续支付</button>
      </view>
    </view>

    <view class="section-bar">
      <text class="sec-title">🔥 丝路幻境 · 第一季 3D 藏品首发</text>
      <text class="sec-sub">Lua 原子防超卖 · 异步上链队列实时推送</text>
    </view>

    <view class="nft-card" v-for="spu in sellableSpus" :key="spu.id">
      <view class="cover-box" :style="{ background: spu.bg_color }">
        <text class="badge-l" :class="'rarity-pill-' + spu.rarity">{{ spu.rarity === 'BOX' ? '3D 神秘盲盒' : spu.rarity + ' 级 3D' }}</text>
        <text class="badge-r">余 {{ spu.available_stock }} / {{ spu.total_supply }}</text>
        <image class="cover-svg" :src="spu.art_url" mode="aspectFit"></image>
      </view>
      <view class="card-body">
        <view class="nft-title">{{ spu.title }}</view>
        <text class="nft-desc">{{ spu.description }}</text>
        <view class="footer-row">
          <view class="price-txt">¥ {{ Number(spu.price).toFixed(2) }}</view>
          <button class="buy-btn" :disabled="spu.release_state === 'PREVIEW' || spu.available_stock <= 0 || buyingId === spu.id" @click="handleSeckill(spu)">
            {{ buyingId === spu.id ? '正在预留库存…' : (spu.release_state === 'PREVIEW' ? '尚未发售' : (spu.available_stock > 0 ? '立即抢购' : '已售罄')) }}
          </button>
        </view>
      </view>
    </view>
  </view>
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import { onHide, onShow } from '@dcloudio/uni-app';
import { request, ensureUser, saveVerifiedSession, createIdempotencyKey, liveTickerText, lastPushEvent } from '../../utils/request.js';

const user = ref(null);
const spus = ref([]);
const buyingId = ref(null);
const phone = ref('');
const code = ref('');
const authBusy = ref(false);
const authMessage = ref('');
const resendAt = ref(0);
const pendingOrders = ref([]);
const checkout = ref(null);
const checkoutKeys = new Map();
let paymentPoll;
let checkingPayment = false;

function showMessage(title) {
  uni.showToast({ title, icon: 'none' });
}

async function runAuth(path, data, onSuccess) {
  authBusy.value = true;
  try {
    const res = await request({ url: '/api/v1/auth/' + path, method: 'POST', data });
    if (res.code === 200) await onSuccess(res);
    else authMessage.value = res.msg;
  } catch {
    authMessage.value = '网络请求未完成，请重试';
  } finally {
    authBusy.value = false;
  }
}

function sendCode() {
  return runAuth('code', { phone: phone.value }, (res) => {
    authMessage.value = res.msg;
    const nextResend = res.data?.resendAt || (Date.now() + 60000);
    resendAt.value = nextResend;
    setTimeout(() => { if (resendAt.value === nextResend) resendAt.value = 0; }, Math.max(0, nextResend - Date.now()));
  });
}

function verifyPhone() {
  return runAuth('login', { phone: phone.value, code: code.value }, async (res) => {
    saveVerifiedSession(res.data);
    code.value = '';
    await loadData();
  });
}

async function showCheckout(orderNo) {
  try {
    const res = await request({ url: `/api/v1/orders/${orderNo}/checkout`, method: 'POST' });
    if (res.code === 200) checkout.value = res.data;
    else showMessage(res.msg);
  } catch {
    showMessage('支付二维码获取失败，请从待支付订单重试');
  }
}

async function checkPayment() {
  if (!checkout.value || checkingPayment) return;
  checkingPayment = true;
  const { orderNo } = checkout.value;
  try {
    const res = await request({ url: `/api/v1/orders/${orderNo}/payment` });
    if (res.code === 200 && res.data.status !== 'AWAITING_PAYMENT' && checkout.value?.orderNo === orderNo) {
      checkout.value = null;
      showMessage(res.data.status === 'PAYMENT_EXPIRED' ? '订单支付时间已结束' : '支付成功，正在发放藏品');
      await loadData();
    }
  } catch {
    // The next poll or manual refresh can recover from a temporary outage.
  } finally {
    checkingPayment = false;
  }
}

async function cancelOrder(orderNo) {
  try {
    const res = await request({ url: `/api/v1/orders/${orderNo}/cancel`, method: 'POST' });
    if (res.code === 200) {
      if (checkout.value?.orderNo === orderNo) checkout.value = null;
      showMessage(res.data?.status === 'QUEUED_FOR_MINT' ? '订单已支付，正在发放藏品' : '订单已取消，库存已释放');
      await loadData();
    } else {
      showMessage(res.msg || '取消订单失败');
    }
  } catch {
    showMessage('取消订单请求未完成，请重试');
  }
}

const sellableSpus = computed(() => spus.value.filter(s => s.price > 0));

const loadData = async () => {
  user.value = ensureUser();
  const res = await request({ url: '/api/v1/spus' });
  if (res.code === 200) spus.value = res.data.spus;
  if (user.value) {
    const dash = await request({ url: '/api/v1/me/dashboard' });
    if (dash.code === 200) {
      user.value = dash.data.user;
      pendingOrders.value = dash.data.orders.filter((order) => order.status === 'AWAITING_PAYMENT');
    } else if (dash.code === 401) {
      user.value = null;
      pendingOrders.value = [];
      checkout.value = null;
    }
  }
};

watch(lastPushEvent, (evt) => {
  if (evt && evt.type === 'TX_CONFIRMED') loadData();
});

const handleSeckill = async (spu) => {
  if (!ensureUser()) return showMessage('请先验证手机号并登录');
  if (!checkoutKeys.has(spu.id)) checkoutKeys.set(spu.id, createIdempotencyKey());
  buyingId.value = spu.id;
  try {
    const res = await request({
      url: '/api/v1/orders/seckill',
      method: 'POST',
      idempotencyKey: checkoutKeys.get(spu.id),
      data: { spuId: spu.id }
    });
    if (res.code === 201) {
      checkoutKeys.delete(spu.id);
      await loadData();
      if (res.data.status === 'AWAITING_PAYMENT') await showCheckout(res.data.orderNo);
    } else {
      if (res.code < 500) checkoutKeys.delete(spu.id);
      showMessage(res.msg);
    }
  } catch {
    showMessage('请求未完成，请重试');
  } finally {
    buyingId.value = null;
  }
};

const subscribeDrop = async () => {
  // #ifdef MP-WEIXIN
  uni.requestSubscribeMessage({ tmplIds: ['SILKROAD_DROP_REMIND_TMPL'], complete: () => {} });
  // #endif
  const res = await request({ url: '/api/v1/notifications/subscribe', method: 'POST' });
  if (res.code === 200) {
    uni.showToast({ title: res.msg, icon: 'none' });
    await loadData();
  }
};

onShow(() => {
  loadData().catch(() => showMessage('数据加载失败'));
  clearInterval(paymentPoll);
  paymentPoll = setInterval(checkPayment, 4000);
});
onHide(() => clearInterval(paymentPoll));
</script>

<style scoped>
.page-wrap { padding: 24rpx; }
.live-ticker { background: rgba(251, 191, 36, 0.12); border: 1px solid rgba(251, 191, 36, 0.3); border-radius: 14rpx; padding: 12rpx 20rpx; margin-bottom: 24rpx; display: flex; align-items: center; gap: 12rpx; }
.ticker-dot { font-size: 18rpx; color: #fbbf24; font-weight: bold; white-space: nowrap; }
.ticker-text { font-size: 21rpx; color: #fde68a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hud-card { background: #0f172a; border: 1px solid #1e293b; border-radius: 24rpx; padding: 24rpx; margin-bottom: 28rpx; }
.checkout { display: grid; gap: 16rpx; }
.checkout input { flex: 1; border: 1px solid #334155; border-radius: 12rpx; padding: 12rpx; }
.verify-row { display: flex; align-items: center; gap: 12rpx; margin: 8rpx 0; }
.verify-row button { flex-shrink: 0; }
.payment-qr { width: 300rpx; height: 300rpx; }
.hud-top { display: flex; justify-content: space-between; align-items: center; }
.name-row { display: flex; align-items: center; gap: 12rpx; }
.user-name { font-size: 32rpx; font-weight: bold; }
.sbt-crown { font-size: 20rpx; background: linear-gradient(90deg, #f59e0b, #ea580c); color: #000; padding: 4rpx 14rpx; border-radius: 999rpx; font-weight: 800; }
.wallet-addr { font-size: 21rpx; color: #94a3b8; font-family: monospace; margin-top: 6rpx; display: block; }
.sub-btn { font-size: 21rpx; background: #1e293b; color: #fbbf24; padding: 10rpx 20rpx; border-radius: 999rpx; border: 1px solid rgba(251,191,36,0.3); }
.section-bar { margin-bottom: 22rpx; }
.sec-title { font-size: 34rpx; font-weight: bold; display: block; }
.sec-sub { font-size: 22rpx; color: #94a3b8; }
.nft-card { background: #0d1222; border: 1px solid #1e293b; border-radius: 26rpx; overflow: hidden; margin-bottom: 28rpx; }
.cover-box { height: 320rpx; position: relative; display: flex; align-items: center; justify-content: center; }
.badge-l { position: absolute; top: 18rpx; left: 18rpx; padding: 6rpx 16rpx; border-radius: 999rpx; font-size: 20rpx; font-weight: bold; }
.badge-r { position: absolute; top: 18rpx; right: 18rpx; background: rgba(0,0,0,0.65); padding: 6rpx 14rpx; border-radius: 8rpx; font-size: 20rpx; font-family: monospace; }
.cover-svg { width: 190rpx; height: 190rpx; }
.card-body { padding: 24rpx; }
.nft-title { font-size: 34rpx; font-weight: bold; margin-bottom: 8rpx; }
.nft-desc { font-size: 23rpx; color: #94a3b8; line-height: 1.5; display: block; }
.footer-row { display: flex; justify-content: space-between; align-items: center; margin-top: 22rpx; padding-top: 18rpx; border-top: 1px solid #1e293b; }
.price-txt { font-size: 40rpx; font-weight: 800; color: #fbbf24; font-family: monospace; }
.buy-btn { margin: 0; background: linear-gradient(90deg, #f59e0b, #ea580c); color: #000; font-weight: bold; font-size: 26rpx; border-radius: 16rpx; padding: 0 36rpx; }
.buy-btn[disabled] { background: #1e293b; color: #64748b; }
</style>
