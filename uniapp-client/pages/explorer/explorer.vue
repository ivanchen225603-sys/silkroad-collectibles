<template>
  <view class="page-wrap">
    <view class="header">
      <text class="title">🔍 联盟链实时交易账本</text>
      <text class="sub">记录铸造、开盒、SBT勋章发放与黑洞销毁存证</text>
    </view>
    <view class="tx" v-for="tx in ledger" :key="tx.id">
      <view class="top"><text class="act">{{ tx.action }}</text><text class="blk">#{{ tx.block_height }}</text></view>
      <view class="det">{{ tx.detail }}</view>
      <view class="hash">{{ tx.tx_hash }}</view>
    </view>
  </view>
</template>

<script setup>
import { ref } from 'vue';
import { onShow } from '@dcloudio/uni-app';
import { request, ensureUser } from '../../utils/request.js';

const ledger = ref([]);
onShow(async () => {
  if (!ensureUser()) return;
  const res = await request({ url: '/api/v1/me/dashboard' });
  if (res.code === 200) ledger.value = res.data.ledger;
});
</script>

<style scoped>
.page-wrap { padding: 24rpx; }
.header { margin-bottom: 24rpx; }
.title { font-size: 36rpx; font-weight: bold; display: block; }
.sub { font-size: 22rpx; color: #94a3b8; }
.tx { background: #0d1222; border: 1px solid #1e293b; border-radius: 20rpx; padding: 22rpx; margin-bottom: 18rpx; }
.top { display: flex; justify-content: space-between; font-size: 21rpx; margin-bottom: 8rpx; }
.act { color: #34d399; font-weight: bold; }
.blk { color: #94a3b8; font-family: monospace; }
.det { font-size: 26rpx; font-weight: bold; margin-bottom: 8rpx; }
.hash { font-size: 19rpx; font-family: monospace; color: #818cf8; word-break: break-all; }
</style>
