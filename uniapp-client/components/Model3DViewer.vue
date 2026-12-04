<template>
  <view
    class="stage-3d"
    @touchstart="onStart"
    @touchmove.stop.prevent="onMove"
    @mousedown="onMouseDown"
    @mousemove="onMouseMove"
    @mouseup="dragging = false"
    @mouseleave="dragging = false"
  >
    <view class="pedestal-glow" :style="{ borderColor: accentColor }"></view>
    <view class="model-pivot" :style="pivotStyle">
      <view class="poly-face face-front" :style="{ background: bgColor, borderColor: accentColor }">
        <image class="face-art" :src="artUrl" mode="aspectFit"></image>
      </view>
      <view class="poly-face face-back" :style="{ background: bgColor, borderColor: accentColor }">
        <text class="back-seal">SILKROAD · ERC-1155</text>
        <text class="back-rarity">{{ rarity }}</text>
      </view>
      <view class="holo-ring" :style="{ borderColor: accentColor }"></view>
    </view>
    <view class="hud-hint">🔄 拖拽 360° 旋转鉴赏真 3D 藏品模型</view>
  </view>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';

const props = defineProps({
  artUrl: String,
  bgColor: String,
  rarity: String,
  configStr: String
});

const rotX = ref(8);
const rotY = ref(0);
const dragging = ref(false);
let lastX = 0, lastY = 0, timer = null;

const accentColor = computed(() => {
  try { return JSON.parse(props.configStr || '{}').wireframe || '#fbbf24'; } catch (e) { return '#fbbf24'; }
});

const pivotStyle = computed(() => ({
  transform: `rotateX(${rotX.value}deg) rotateY(${rotY.value}deg)`
}));

const onStart = (e) => { dragging.value = true; lastX = e.touches[0].clientX; lastY = e.touches[0].clientY; };
const onMove = (e) => {
  if (!dragging.value) return;
  rotY.value += (e.touches[0].clientX - lastX) * 0.8;
  rotX.value = Math.max(-35, Math.min(35, rotX.value - (e.touches[0].clientY - lastY) * 0.5));
  lastX = e.touches[0].clientX; lastY = e.touches[0].clientY;
};

const onMouseDown = (e) => { dragging.value = true; lastX = e.clientX; lastY = e.clientY; };
const onMouseMove = (e) => {
  if (!dragging.value) return;
  rotY.value += (e.clientX - lastX) * 0.8;
  rotX.value = Math.max(-35, Math.min(35, rotX.value - (e.clientY - lastY) * 0.5));
  lastX = e.clientX; lastY = e.clientY;
};

onMounted(() => { timer = setInterval(() => { if (!dragging.value) rotY.value = (rotY.value + 1.2) % 360; }, 30); });
onUnmounted(() => clearInterval(timer));
</script>

<style scoped>
.stage-3d {
  height: 440rpx; perspective: 1000px; position: relative;
  display: flex; align-items: center; justify-content: center;
  background: radial-gradient(circle at center, rgba(251, 191, 36, 0.14), #070913 72%);
  border-radius: 28rpx; overflow: hidden;
}
.pedestal-glow {
  position: absolute; bottom: 54rpx; width: 260rpx; height: 60rpx;
  border-radius: 50%; border: 2px solid #fbbf24;
  transform: rotateX(72deg); box-shadow: 0 0 36rpx rgba(251, 191, 36, 0.5);
}
.model-pivot { width: 220rpx; height: 260rpx; position: relative; transform-style: preserve-3d; transition: transform 0.05s linear; }
.poly-face {
  position: absolute; inset: 0; border-radius: 24rpx; border: 2px solid #fbbf24;
  backface-visibility: hidden; display: flex; flex-direction: column;
  align-items: center; justify-content: center; box-shadow: 0 16rpx 40rpx rgba(0, 0, 0, 0.65);
}
.face-front { transform: translateZ(14rpx); }
.face-back { transform: rotateY(180deg) translateZ(14rpx); background: #0f172a !important; }
.face-art { width: 170rpx; height: 170rpx; }
.back-seal { font-size: 18rpx; color: #94a3b8; letter-spacing: 2rpx; }
.back-rarity { font-size: 40rpx; font-weight: 900; color: #fbbf24; margin-top: 10rpx; }
.holo-ring { position: absolute; inset: -24rpx; border-radius: 50%; border: 1px dashed rgba(251, 191, 36, 0.55); transform: rotateX(65deg); }
.hud-hint { position: absolute; bottom: 16rpx; font-size: 20rpx; color: #94a3b8; background: rgba(0,0,0,0.55); padding: 6rpx 20rpx; border-radius: 999rpx; }
</style>
