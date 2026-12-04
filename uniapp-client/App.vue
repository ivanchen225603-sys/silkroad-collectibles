<script>
import { connectRealtimeSocket } from './utils/request.js';
export default {
  onLaunch() {
    connectRealtimeSocket();
  }
}
</script>
<style>
page { background-color: #070913; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif; }
.rarity-pill-UR { background: linear-gradient(90deg, #dc2626, #f59e0b); color: #fff; }
.rarity-pill-SSR { background: linear-gradient(90deg, #d97706, #fbbf24); color: #000; }
.rarity-pill-SR { background: linear-gradient(90deg, #7c3aed, #db2777); color: #fff; }
.rarity-pill-N { background: linear-gradient(90deg, #0284c7, #2563eb); color: #fff; }
.rarity-pill-BOX { background: linear-gradient(90deg, #4f46e5, #9333ea); color: #fff; }
</style>
