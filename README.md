# 丝路幻境 V4.6

## 本地启动

后端要求 Node.js 22.13.0 或更新版本，生产镜像使用 Node.js 24。

```bash
cd backend
npm ci
npm test
npm start
```

本地模式使用 SQLite。通过 `DB_PATH` 可以指定数据库文件。同一台机器上的后端进程可以共用这个文件，重启后会继续处理已确认支付的待铸造订单。

Express 模式的运营接口需要服务端设置 `ADMIN_API_KEY`。用该密钥登录原型中的「运营演示台」或后端的 `/admin.html`。默认浏览器 Mock 模式可一键填入演示密钥，并使用当前标签页的模拟数据。

## 站内消息与藏品关注

- 登录后点页头铃铛查看到账、收到转赠、勋章解锁、活动空投、权益核销及关注的藏品上新和补货消息。点击消息标为已读并打开对应详情，也可以批量标记已读。商品详情提供关注入口，消息中心的「关注」页集中管理。
- 在原型的「运营演示台 → 发售与补货」或 `/admin.html` 中，选择目录藏品，可设为发售预告后正式发布，或释放预留库存。只有当时关注该藏品的账号会收到提醒。库存售罄后因订单取消或到期重新有货，也会提醒关注者。
- Express 在现有数据库中保存消息、已读状态和关注关系，启动时回填可确认归属的历史记录。Mock 在当前标签页模拟同一契约。前端复用 Dashboard 轮询更新红点，站内提醒使用现有服务和存储。

## V4.6 生产工程与可交付标准

- **分布式防刷限流与安全加固**（[security.js](backend/infra/security.js)）：按 IP/账号对 `/auth/code`、`/auth/login`、`/campaigns/redeem`、`/explorer/lookup` 及 `/admin/*` 限流并返回标准 `429` + `Retry-After`；多节点模式自动通过 Redis Lua 脚本跨实例计数。`NODE_ENV=production` 下强制拒绝默认 `MASTER_SECRET` 与弱 `ADMIN_API_KEY`。
- **WebSocket 首帧鉴权与心跳治理**：除 `Sec-WebSocket-Protocol` 与兼容的 `?token=` 外，支持连接后首帧发送 `{ "type": "AUTH", "token": "<jwt>" }` 完成鉴权；生产环境可通过 `WS_DISABLE_QUERY_TOKEN=1` 禁用 URL Token。
- **结构化日志、就绪探针与优雅停机**（[observability.js](backend/infra/observability.js)）：全链路透传 `X-Request-Id`；新增 `/api/v1/ready` 检查数据库与 Redis 连通性；监听 `SIGTERM` / `SIGINT` 先摘除就绪探针并完成待处理事务再退出。
- **运维异常对账台与安全审计日志**：`/api/v1/admin/ops`、`POST /api/v1/admin/orders/:orderNo/resolve-review`、`GET /api/v1/admin/audit-logs`（及原型与 `/admin.html` 面板）支持线上处理 `PAYMENT_REVIEW` 订单（释放库存或补录支付单号入列）与回溯安全/管理操作审计。
- **动态多季目录与合成配方**（[catalog_admin.js](backend/infra/catalog_admin.js)）：合成配方迁移至 `synthesis_recipe` 数据表；支持通过 `POST /api/v1/admin/catalog` 与 `POST /api/v1/admin/recipes` 动态创建新季 SPU 与配方，无需修改代码。完整环境变量参见 [.env.example](.env.example)。

## V4.5 权益核销、链上验真与口令空投

- **藏品权益与核销**：持有人在已开启藏品详情点击「领取权益凭证」生成 `SRB-...` 防伪核销码；若藏品发生转赠，未核销权益的持有人及核销码自动轮换给新藏家，旧码立即失效。运营方可在原型「运营演示台 → 权益核销」或 `/admin.html` 完成核销并推送 `BENEFIT_REDEEMED` 消息。
- **全网链上真伪查验**：「账本」Tab 提供「链上验真」视图（`GET /api/v1/explorer/lookup`），支持按 `0x` 交易哈希、藏品编号或名称公开查验合约地址、发行方、区块高度与脱敏钱包归属。
- **藏家名片与口令空投**：支持在「我的账号」编辑昵称（`POST /api/v1/me/profile`）、复制托管钱包地址，以及通过「口令兑换」（默认演示口令 `DUNHUANG2026`，`POST /api/v1/campaigns/redeem`）领取限时空投藏品；「我的藏品」支持搜索、排序与稀有度筛选。

## 手机号验证和支付

配置 `TWILIO_ACCOUNT_SID`、`TWILIO_AUTH_TOKEN` 和 `TWILIO_VERIFY_SERVICE_SID` 开启短信验证。Verify 服务需要开通向中国大陆号码发送短信的权限。配置至少 32 字符的 `SESSION_SECRET` 用于签发 JWT。未指定时使用显式配置的 `MASTER_SECRET`。各节点使用相同的签名密钥。已有账号重新验证原手机号后继续使用原钱包。

使用微信支付 Native 直连商户，按下表配置各节点。PEM 密钥支持实际换行和转义换行。

| 变量 | 用途 |
| --- | --- |
| `WECHAT_PAY_APP_ID`、`WECHAT_PAY_MCH_ID` | 与商户绑定的 AppID 和商户号 |
| `WECHAT_PAY_MCH_SERIAL`、`WECHAT_PAY_PRIVATE_KEY` | 商户 API 证书序列号和商户私钥 PEM |
| `WECHAT_PAY_PUBLIC_KEY_ID`、`WECHAT_PAY_PUBLIC_KEY` | 微信支付公钥 ID 和公钥 PEM，用于应答与回调验签 |
| `WECHAT_PAY_API_V3_KEY` | 32 字节 APIv3 密钥，用于解密通知 |
| `WECHAT_PAY_NOTIFY_URL` | 可由微信支付访问的 HTTPS 地址，路径为 `/api/v1/payments/wechat/notify` |

- 新订单预留库存 15 分钟。首页展示待支付订单，用户可继续获取二维码并用微信扫码支付。
- 服务端校验微信支付通知的签名和加密内容，也支持签名查单。只有商户、AppID、订单号和人民币分金额全部匹配且交易成功，才在同一事务中记录支付流水并进入铸造队列。
- 支付到期后，后台按微信支付的最终状态对账。确认关单或查无此单后释放库存。第三方状态不明确时保留库存并重试。
- 升级时，缺少支付记录的旧待铸造订单会标记为 `PAYMENT_REVIEW`，保留库存，供运营核对链上和历史记录。切换前停止旧版工作进程，待正在处理的任务结束后再启动新版。

## Redis 多节点部署

每台主机运行同一份后端，共用同一个 PostgreSQL 数据库和 Redis 主服务。各节点使用相同的 `REDIS_NAMESPACE`、`MASTER_SECRET` 和 `ADMIN_API_KEY`。环境变量如下。

| 变量 | 用途 |
| --- | --- |
| `DATABASE_URL` | PostgreSQL 连接地址，例如 `postgres://silkroad:change_me@db:5432/silkroad` |
| `REDIS_URL` | Redis 主服务连接地址，支持 `redis://` 和 `rediss://` |
| `REDIS_NAMESPACE` | 环境前缀，默认 `silkroad-v42`。每套数据库使用独立前缀 |
| `MASTER_SECRET` | JWT 签名和托管钱包加密密钥的来源 |
| `ADMIN_API_KEY` | 运营接口密钥 |
| `PORT` | API 和 WebSocket 监听端口，默认 3000 |
| `MINT_WORKER_ENABLED` | 设为 `false` 可运行只提供 API、任务投递和 WebSocket 的节点。至少一个节点启用铸造工作进程 |

在同一台机器上体验双节点时，在项目根目录的环境中设置 `POSTGRES_PASSWORD`、`MASTER_SECRET` 和 `ADMIN_API_KEY`，再运行 `docker compose up --build -d`。Compose 示例的数据库密码应使用 URL 安全字符。节点 A 监听 `127.0.0.1:3000`，节点 B 监听 `127.0.0.1:3001`。两个节点的 `/api/v1/health` 都应返回 `storage: "redis-postgres"`。实际分布在不同主机时，在各主机配置同一组共享服务地址并运行 `npm start`。负载均衡器应向应用转发 `/ws` 的 WebSocket Upgrade 请求。

- PostgreSQL 在同一事务中保存库存、编号、幂等键和订单。Redis Lua 在锁定的库存行上执行扣减。若数据库写入回滚，下一次扣减会以已经提交的库存为准。开盒和合成也使用同一库存。
- 已确认支付的待铸造订单会投递到 Redis Stream。工作进程认领消息，写入资产、账本和通知后才确认消息。超时未确认的任务会由其他工作进程接手。若 Redis 中的待处理消息丢失，待铸造订单会从 PostgreSQL 重新投递。
- 每个 WebSocket 节点独立读取通知 Stream 并向本地连接投递。铸造确认、勋章和转赠通知按用户路由，稀有掉落向在线客户端广播。重新连接后可通过 `/api/v1/me/dashboard` 查询最新订单和资产。

Compose 配置为 PostgreSQL 和 Redis 提供了持久卷，并启用 Redis AOF。多节点模式会初始化新的 PostgreSQL 库，已有 SQLite 数据需要在切换前单独迁移。

默认使用模拟链。接真实链时，在所有节点部署同一个新版合约配置，并设置 `CONTRACT_ADDRESS`、`RPC_URLS` 和持有 `MINTER_ROLE` 的 `PLATFORM_PRIVATE_KEY`。真实链和模拟链使用不同的数据库和 Redis 命名空间。

## 测试

在 `backend` 目录运行 `npm test`，使用临时 SQLite 数据库和本地 EVM。短信和支付使用受控的测试应答，支付测试执行实际的 RSA 验签与 AES-GCM 通知解密。

准备可连接的测试 PostgreSQL 和 Redis 服务，将连接地址分别设为 `TEST_DATABASE_URL` 和 `TEST_REDIS_URL`，再在 `backend` 目录运行 `npm run test:distributed`。测试会创建独立的 PostgreSQL schema 和 Redis 前缀，启动独立后端进程，覆盖并发扣库存、事务回滚、铸造工作进程中断、跨节点 WebSocket 单播和广播。
