<template>
  <view class="page-wrap">
    <view class="header">
      <text class="title">🏅 创世图鉴与 SBT 荣誉勋章</text>
      <text class="sub">Bitmask 位运算实时追踪 · 集齐四款稀有度自动铸造不可转赠灵魂绑定勋章</text>
    </view>

    <view class="sbt-banner" :class="{ unlocked: user?.sbt_badge_unlocked }">
      <view class="sbt-icon">{{ user?.sbt_badge_unlocked ? '👑' : '🔒' }}</view>
      <view class="sbt-info">
        <view class="sbt-title">【丝路创世大藏家】灵魂绑定勋章 (SBT)</view>
        <text class="sbt-desc">{{ user?.sbt_badge_unlocked ? '已永久铸造至您的链上地址（不可转赠，全平台尊贵标识）' : '集齐下方第一季全部 4 款稀有度藏品后自动触发智能合约铸造' }}</text>
        <text v-if="user?.sbt_tx_hash" class="sbt-hash">勋章存证：{{ user.sbt_tx_hash.slice(0, 24) }}...</text>
      </view>
    </view>

    <view class="album-grid">
      <view class="album-slot" v-for="slot in albumSlots" :key="slot.spuId" :class="{ lit: isLit(slot.bit) }">
        <view class="slot-status">{{ isLit(slot.bit) ? '✅ 已点亮' : '未解锁' }}</view>
        <view class="slot-rarity" :class="'rarity-pill-' + slot.rarity">{{ slot.rarity }}</view>
        <view class="slot-name">{{ slot.title }}</view>
        <text class="slot-source">{{ slot.source }}</text>
      </view>
    </view>
  </view>
</template>

<script setup>
import { ref } from 'vue';
import { onShow } from '@dcloudio/uni-app';
import { request, ensureUser } from '../../utils/request.js';

const user = ref(null);
const albumSlots = [
  { spuId: 4, bit: 4, rarity: 'N', title: '大漠驼铃·星辰行者', source: '盲盒 / 一级市场获取' },
  { spuId: 3, bit: 2, rarity: 'SR', title: '飞天乐伎·霓裳羽衣', source: '盲盒 / 3枚N卡合成' },
  { spuId: 2, bit: 1, rarity: 'SSR', title: '九色神鹿·流光典藏', source: '盲盒稀缺掉落 / 限量首发' },
  { spuId: 5, bit: 8, rarity: 'UR', title: '乾坤金龙·至尊图腾', source: '2枚N卡 + 1枚SR卡 熔铸' }
];
const isLit = (bit) => Boolean(((user.value?.album_mask || 0) & bit) === bit);

onShow(async () => {
  if (!ensureUser()) return;
  const res = await request({ url: '/api/v1/me/dashboard' });
  if (res.code === 200) user.value = res.data.user;
});
</script>

<style scoped>
.page-wrap { padding: 24rpx; }
.header { margin-bottom: 24rpx; }
.title { font-size: 36rpx; font-weight: bold; display: block; }
.sub { font-size: 22rpx; color: #94a3b8; }
.sbt-banner { background: #0f172a; border: 1px solid #334155; border-radius: 28rpx; padding: 28rpx; display: flex; align-items: center; gap: 24rpx; margin-bottom: 28rpx; }
.sbt-banner.unlocked { background: linear-gradient(135deg, #451a03, #1e1b4b); border: 2px solid #fbbf24; box-shadow: 0 0 40rpx rgba(251, 191, 36, 0.35); }
.sbt-icon { font-size: 80rpx; }
.sbt-title { font-size: 30rpx; font-weight: bold; color: #fbbf24; }
.sbt-desc { font-size: 22rpx; color: #cbd5e1; margin-top: 8rpx; display: block; line-height: 1.4; }
.sbt-hash { font-size: 19rpx; font-family: monospace; color: #34d399; margin-top: 8rpx; display: block; }
.album-grid { display: flex; flex-wrap: wrap; justify-content: space-between; }
.album-slot { width: 48.2%; background: #0d1222; border: 1px dashed #334155; border-radius: 24rpx; padding: 24rpx; margin-bottom: 24rpx; opacity: 0.55; box-sizing: border-box; }
.album-slot.lit { opacity: 1; border: 1px solid #fbbf24; background: linear-gradient(160deg, #111827, #0d1222); }
.slot-status { font-size: 20rpx; color: #34d399; font-weight: bold; margin-bottom: 12rpx; }
.slot-rarity { display: inline-block; padding: 4rpx 14rpx; border-radius: 999rpx; font-size: 20rpx; font-weight: bold; }
.slot-name { font-size: 28rpx; font-weight: bold; margin-top: 14rpx; color: #fff; }
.slot-source { font-size: 20rpx; color: #94a3b8; margin-top: 8rpx; display: block; }
</style>
