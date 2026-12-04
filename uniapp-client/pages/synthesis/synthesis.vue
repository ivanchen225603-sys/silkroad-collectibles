<template>
  <view class="page-wrap">
    <view class="header">
      <text class="title">⚗️ 链上原子合成工坊</text>
      <text class="sub">材料打入黑洞永久销毁(Burn)，原子化熔铸高阶典藏卡(Mint)</text>
    </view>
    <view class="f-card">
      <view class="f-top"><text class="tag">配方 I：熔铸 [SR] 飞天乐伎</text><text class="cnt">持有 N卡: {{ countN }}/3</text></view>
      <button class="btn" :disabled="loading || countN < 3" @click="doSynth(3)">🔥 销毁 3 枚[N]卡 合成 [SR]飞天乐伎</button>
    </view>
    <view class="f-card ur">
      <view class="f-top"><text class="tag">配方 II：熔铸 [UR] 乾坤金龙</text><text class="cnt">N卡 {{ countN }}/2 · SR卡 {{ countSR }}/1</text></view>
      <button class="btn gold" :disabled="loading || countN < 2 || countSR < 1" @click="doSynth(5)">⚡ 熔铸终极 [UR] 乾坤金龙</button>
    </view>
  </view>
</template>

<script setup>
import { ref, computed } from 'vue';
import { onShow } from '@dcloudio/uni-app';
import { request, ensureUser } from '../../utils/request.js';

const assets = ref([]);
const loading = ref(false);
const countN = computed(() => assets.value.filter(a => a.spu_id === 4 && a.status === 'NORMAL').length);
const countSR = computed(() => assets.value.filter(a => a.spu_id === 3 && a.status === 'NORMAL').length);

const load = async () => {
  if (!ensureUser()) return;
  const res = await request({ url: '/api/v1/me/dashboard' });
  if (res.code === 200) assets.value = res.data.assets;
};

const doSynth = async (targetSpuId) => {
  loading.value = true;
  try {
    const res = await request({ url: '/api/v1/synthesis/execute', method: 'POST', idempotent: true, data: { targetSpuId } });
    uni.showToast({ title: res.msg, icon: 'none' });
    if (res.code === 200) await load();
  } finally { loading.value = false; }
};
onShow(() => load());
</script>

<style scoped>
.page-wrap { padding: 24rpx; }
.header { margin-bottom: 24rpx; }
.title { font-size: 36rpx; font-weight: bold; display: block; }
.sub { font-size: 22rpx; color: #94a3b8; }
.f-card { background: #0d1222; border: 1px solid #1e293b; border-radius: 24rpx; padding: 28rpx; margin-bottom: 24rpx; }
.f-card.ur { border-color: rgba(251,191,36,0.45); }
.f-top { display: flex; justify-content: space-between; margin-bottom: 24rpx; font-size: 26rpx; font-weight: bold; }
.cnt { color: #fbbf24; font-family: monospace; }
.btn { background: linear-gradient(90deg, #9333ea, #db2777); color: #fff; font-size: 26rpx; font-weight: bold; border-radius: 14rpx; }
.btn.gold { background: linear-gradient(90deg, #f59e0b, #dc2626); color: #000; }
.btn[disabled] { background: #1e293b; color: #64748b; }
</style>
