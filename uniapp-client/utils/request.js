import { ref } from 'vue';

let BASE_URL = 'http://localhost:3000';
let WS_URL = 'ws://localhost:3000/ws';

export const liveTickerText = ref('🔥 丝路幻境 V4.2 分布式链上引擎已就绪 · 集齐第一季全图鉴解锁 SBT 灵魂绑定勋章');
export const lastPushEvent = ref(null);

export function request(options) {
  const token = uni.getStorageSync('nft_token_v43') || '';
  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { 'Authorization': `Bearer ${token}` } : {})
  };
  if (options.idempotencyKey || options.idempotent) {
    headers['X-Idempotency-Key'] = options.idempotencyKey || createIdempotencyKey();
  }
  return new Promise((resolve, reject) => {
    uni.request({
      url: BASE_URL + options.url,
      method: options.method || 'GET',
      data: options.data || {},
      header: headers,
      success: (res) => {
        if (res.statusCode === 401 && token && !options.url.startsWith('/api/v1/auth/')) {
          uni.removeStorageSync('nft_user_v43');
          uni.removeStorageSync('nft_token_v43');
          realtimeSocket?.close();
        }
        resolve(res.data);
      },
      fail: (err) => reject(err)
    });
  });
}

export const createIdempotencyKey = () => Date.now() + '_' + Math.random().toString(36).slice(2);

export function ensureUser() {
  return uni.getStorageSync('nft_token_v43') ? uni.getStorageSync('nft_user_v43') : null;
}

export function saveVerifiedSession({ user, token }) {
  uni.setStorageSync('nft_user_v43', user);
  uni.setStorageSync('nft_token_v43', token);
  connectRealtimeSocket();
}

let realtimeSocket;
export function connectRealtimeSocket() {
  const token = uni.getStorageSync('nft_token_v43');
  if (realtimeSocket || !token) return;
  const socket = uni.connectSocket({ url: `${WS_URL}?token=${encodeURIComponent(token)}`, complete() {} });
  realtimeSocket = socket;
  socket.onMessage((res) => {
    try {
      const msg = JSON.parse(res.data);
      lastPushEvent.value = msg;
      if (msg.type === 'RARE_DROP_BROADCAST') {
        liveTickerText.value = msg.text;
      } else if (msg.type === 'TX_CONFIRMED') {
        uni.showToast({ title: `⚡ 链上铸造已确认 #${msg.serialNo}`, icon: 'none' });
      } else if (msg.type === 'SBT_BADGE_UNLOCKED') {
        uni.showModal({ title: '🏅 荣耀里程碑达成', content: msg.title, showCancel: false });
      } else if (msg.type === 'TRANSFER_RECEIVED') {
        uni.showToast({ title: msg.title, icon: 'none', duration: 3000 });
      }
    } catch (e) {}
  });
  const reconnect = () => {
    if (realtimeSocket !== socket) return;
    realtimeSocket = null;
    setTimeout(connectRealtimeSocket, 3000);
  };
  socket.onClose(reconnect);
  socket.onError(reconnect);
}
