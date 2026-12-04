<template>
  <view class="page-wrap">
    <view class="header">
      <text class="title">🏛️ 3D 数字藏品馆 ({{ activeAssets.length }})</text>
      <text class="sub">点击藏品进入真 3D 旋转鉴赏展台 · 支持盲盒开启与链上转赠</text>
    </view>
    <view v-if="activeAssets.length === 0" class="empty">暂无藏品，请先在发售市场抢购</view>
    <view class="grid">
      <view class="card" v-for="item in activeAssets" :key="item.id">
        <view class="top" :style="{ background: item.bg_color }" @click="inspect3D(item)">
          <text class="tag" :class="'rarity-pill-' + item.rarity">{{ item.status === 'UNOPENED' ? '未开启' : item.rarity }}</text>
          <text class="no">#{{ String(item.serial_no).padStart(4, '0') }}</text>
          <image class="svg" :src="item.art_url" mode="aspectFit"></image>
          <text class="hint-3d">3D 鉴赏</text>
        </view>
        <view class="bot">
          <view class="name">{{ item.title }}</view>
          <button v-if="item.status === 'UNOPENED'" class="btn-open" @click="openBox(item)">✨ 开启盲盒</button>
          <view v-else class="row-btns">
            <button class="btn-3d" @click="inspect3D(item)">🔮 3D展台</button>
            <button class="btn-tr" @click="transferAsset(item)">🎁 转赠</button>
          </view>
        </view>
      </view>
    </view>

    <view v-if="view3DItem" class="mask" @click.self="view3DItem = null">
      <view class="modal-3d">
        <view class="m3d-title">{{ view3DItem.title }} #{{ String(view3DItem.serial_no).padStart(4, '0') }}</view>
        <Model3DViewer :artUrl="view3DItem.art_url" :bgColor="view3DItem.bg_color" :rarity="view3DItem.rarity" :configStr="view3DItem.model_3d_config" />
        <view class="m3d-hash">存证哈希：{{ view3DItem.tx_hash }}</view>
        <button class="m3d-close" @click="view3DItem = null">退出 3D 展台</button>
      </view>
    </view>
  </view>
</template>

<script setup>
import { ref, computed } from 'vue';
import { onShow } from '@dcloudio/uni-app';
import { request, ensureUser } from '../../utils/request.js';
import Model3DViewer from '../../components/Model3DViewer.vue';

const assets = ref([]);
const view3DItem = ref(null);
const activeAssets = computed(() => assets.value.filter(a => a.status === 'UNOPENED' || a.status === 'NORMAL'));

const loadAssets = async () => {
  if (!ensureUser()) return;
  const res = await request({ url: '/api/v1/me/dashboard' });
  if (res.code === 200) assets.value = res.data.assets;
};
const inspect3D = (item) => { view3DItem.value = item; };

const openBox = async (item) => {
  uni.showLoading({ title: '链上开盒铸造中...' });
  try {
    const res = await request({ url: `/api/v1/assets/${item.id}/open-box`, method: 'POST' });
    if (res.code === 200) {
      uni.showModal({ title: `🎉 获得 [${res.data.spu.rarity}] 稀有藏品`, content: `藏品：《${res.data.spu.title}》
编号：#${String(res.data.serialNo).padStart(4, '0')}`, showCancel: false });
      await loadAssets();
    } else uni.showToast({ title: res.msg, icon: 'none' });
  } finally { uni.hideLoading(); }
};

const transferAsset = (item) => {
  uni.showModal({
    title: '🎁 无偿转赠好友', editable: true, placeholderText: '输入接收方11位注册手机号',
    success: async (m) => {
      if (m.confirm && m.content) {
        const res = await request({ url: `/api/v1/assets/${item.id}/transfer`, method: 'POST', idempotent: true, data: { targetPhone: m.content.trim() } });
        uni.showToast({ title: res.msg, icon: 'none' });
        if (res.code === 200) await loadAssets();
      }
    }
  });
};
onShow(() => loadAssets());
</script>

<style scoped>
.page-wrap { padding: 24rpx; }
.header { margin-bottom: 24rpx; }
.title { font-size: 36rpx; font-weight: bold; display: block; }
.sub { font-size: 22rpx; color: #94a3b8; }
.empty { text-align: center; padding: 120rpx 0; color: #64748b; }
.grid { display: flex; flex-wrap: wrap; justify-content: space-between; }
.card { width: 48.2%; background: #0d1222; border: 1px solid #1e293b; border-radius: 24rpx; overflow: hidden; margin-bottom: 24rpx; }
.top { height: 240rpx; position: relative; display: flex; align-items: center; justify-content: center; }
.tag { position: absolute; top: 14rpx; left: 14rpx; padding: 4rpx 14rpx; border-radius: 999rpx; font-size: 19rpx; font-weight: bold; }
.no { position: absolute; top: 14rpx; right: 14rpx; background: rgba(0,0,0,0.65); color: #fbbf24; padding: 4rpx 10rpx; border-radius: 8rpx; font-size: 19rpx; font-family: monospace; }
.hint-3d { position: absolute; bottom: 10rpx; right: 12rpx; font-size: 18rpx; background: rgba(0,0,0,0.6); color: #38bdf8; padding: 2rpx 10rpx; border-radius: 6rpx; }
.svg { width: 140rpx; height: 140rpx; }
.bot { padding: 18rpx; }
.name { font-size: 26rpx; font-weight: bold; margin-bottom: 14rpx; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.btn-open { background: linear-gradient(90deg, #f59e0b, #ea580c); color: #000; font-weight: bold; font-size: 23rpx; border-radius: 12rpx; line-height: 2.2; }
.row-btns { display: flex; gap: 10rpx; }
.btn-3d, .btn-tr { flex: 1; font-size: 21rpx; border-radius: 12rpx; line-height: 2.2; padding: 0; }
.btn-3d { background: #1e293b; color: #38bdf8; }
.btn-tr { background: #1e1b4b; color: #a5b4fc; }
.mask { position: fixed; inset: 0; background: rgba(4,6,14,0.92); z-index: 999; display: flex; align-items: center; justify-content: center; padding: 32rpx; }
.modal-3d { width: 100%; background: #0f172a; border: 1px solid #334155; border-radius: 32rpx; padding: 32rpx; }
.m3d-title { font-size: 32rpx; font-weight: bold; text-align: center; margin-bottom: 20rpx; color: #fbbf24; }
.m3d-hash { font-size: 20rpx; font-family: monospace; color: #94a3b8; word-break: break-all; background: #070913; padding: 14rpx; border-radius: 12rpx; margin-top: 20rpx; }
.m3d-close { margin-top: 24rpx; background: #1e293b; color: #fff; font-size: 26rpx; border-radius: 14rpx; }
</style>
