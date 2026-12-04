# 丝路幻境 V4.6 验收交付

最近验收日期为 2026 年 12 月 4 日。V4.6 在 V4.5 基础上按可上线工程标准补齐**分布式防刷限流与生产启动安全校验**、**WebSocket 首帧鉴权**、**结构化日志与 `SIGTERM` 优雅停机**、**`/api/v1/ready` 就绪探针**、**`PAYMENT_REVIEW` 运维对账台与审计日志**以及**动态 SPU / 合成配方目录管理**。项目工作区仍使用 `nft-collectible-v4.2-release` 目录。

## 1. 前后端功能对齐矩阵

HTTP 接口统一使用 `/api/v1` 前缀。原型默认使用浏览器内 Mock，设置 `VITE_SILKROAD_API_URL` 后切换到 Express。两种模式共用 [TypeScript 契约和 API 客户端](silkroad-prototype/src/commerce.ts)。

| 业务模块 | 前端入口和状态 | 后端接口或模拟层 | 关键字段和枚举 | 边界校验 | 对齐状态 |
| --- | --- | --- | --- | --- | --- |
| 账号与认证 | 手机号登录、我的账号、退出 | `POST /auth/code`、`POST /auth/login`、`GET /me/dashboard` | `phone`、`code`、`resendAt`、`expiresAt`、`user`、`token` | 11 位手机号。按号码分别冷却 60 秒，验证码有效 5 分钟、最多尝试 5 次、成功后一次性消费。刷新恢复本标签页的会话。退出清理前端凭证和账号数据 | **已对齐**。真实短信依赖 Twilio。Mock 只使用演示码，退出清理本地会话，API 模式的已签发 JWT 仍按服务端有效期过期 |
| 发售与库存 | 发售卡、盲盒与藏品详情、UR 合成限定 | `GET /spus` | `spus`、`pools`、`recipes`。`BOX` 在 UI 显示为「盲盒」，其余为 `SSR/SR/N/UR`。`total_supply`、`available_stock`、`price` | API 模式读取当前库存，每 3 秒刷新。售罄禁购，UR 禁售，后端事务内再次检查 | **已对齐**。截图和默认演示使用独立 Mock 库存与固定展馆图片 |
| 订单全生命周期 | 立即购买、全局订单提醒条、扫码支付、发放中、已到账、取消和过期 | `POST /orders/seckill`、`POST /orders/:orderNo/checkout`、`GET /orders/:orderNo/payment`、`POST /orders/:orderNo/cancel`、`POST /payments/wechat/notify`、`GET /me/dashboard` | `orderNo`、`spuId`、`serialNo`、`status`、`amountMinor`、`expiresAt`、`qrCode` | 15 分钟预留。同账号同商品复用待支付订单。按账号归属查询。支付成功优先于取消。明确关单或查无此单才释放，重复取消只释放一次 | **已对齐**。Mock 的静态二维码和「模拟支付成功」属于演示，API 模式使用后端生成的二维码与签名通知或查单 |
| 盲盒开启 | 藏品 → 盲盒 → 开启 → 结果，结果显示编号、稀有度及新收录提示 | `POST /assets/:assetId/open-box`、`GET /spus`、`GET /me/dashboard` | `assetId`、`spu`、`serialNo`、`openedBoxCount`、`currentPity`、`isPityTriggered`、`albumMask` | 基础权重为 1000/3000/6000 bp。有库存且权重为正的奖品才参与。每第 5 次只在可用 SR/SSR 中等概率选择，提前抽到稀有藏品不会重置次数。保底无库存时返回 409，未开启盲盒及次数保持原状 | **已对齐**。Mock 用浏览器随机数，后端用加密随机数并持久化开盒结果 |
| 藏品、图鉴与勋章 | 全部、藏品、盲盒三个筛选及空态。图鉴进度、勋章及红点 | `GET /me/dashboard`。开盒、合成、发放和转赠后由服务更新 | `assets[].status`、`album_mask`、`sbt_badge_unlocked`、`badgeAwarded` | UI 过滤 `BURNED`，未拆盲盒不计入收录。SPU 2 至 5 集齐时解锁永久勋章。图鉴进度反映当前持有，红点在进入图鉴后清除 | **已对齐**。红点是本次前端会话的通知状态，服务端保持勋章归属 |
| 合成与转赠 | 合成确认显示材料编号，藏品详情可转赠，消息可打开资产或存证 | `POST /synthesis/execute`、`POST /assets/:assetId/transfer`、`GET /me/asset-operations/:operationId` | `X-Idempotency-Key`、`operationId`、`state`、`txHash`、`consumedAssetIds`、`newAssetId` | 校验归属、配方及接收人，一份资产只可参与一个待处理操作。同账号同类操作重放返回原结果，修改请求内容返回 409 | **已对齐**。本地 Ganache 部署真实合约验证广播后恢复，Mock 复用消息与详情体验 |
| 存证账本 | 四种图标和筛选，个人存证详情、复制 Toast | `GET /me/dashboard` 中的 `records` | `MINT`、`OPEN_BOX`、`SYNTHESIZE_BURN`、`TRANSFER`，及 `tx_hash`、`recipient_masked`、`created_at` | 仅向业务参与账号返回私有记录，公开 `ledger` 保留原字段。每次复制使用新的 Toast ID，计时重新开始 2.4 秒 | **已对齐**。Mock 哈希为演示值。缺少结构化业务元数据的历史流水继续通过公共 `ledger` 提供 |
| V4.3 互动鉴赏 | 已开启藏品和勋章详情中的拖拽卡片，全屏档案 | `GET /me/dashboard` 与 `GET /spus`。CSS 在浏览器渲染 | `serial_no`、`rarity`、`total_supply`、`assets[].tx_hash`、`user.sbt_tx_hash` | 横向倾角限制 12°，纵向限制 9°。松手复位。系统减少动效时显示静态卡片。勋章按账户限一枚，无全网固定发行量 | **已对齐**。档案使用内置原画与敦煌说明，缺少存证时显示「暂无关联存证」 |
| V4.3 订单历史 | 我的账号 → 我的订单，六种筛选与统一空态 | `GET /orders`，支付、取消、复用下单仍使用既有接口 | `HistoricalOrder` 新增 ISO `createdAt`。待支付使用 `expiresAt` 倒计时 | 返回当前账号全部订单，按订单 ID 倒序。已到账跳转藏品，取消和过期可复购 | **已对齐**。Dashboard 继续保留适合轮询的近期与进行中订单 |
| V4.3 收藏卡海报 | 已开启藏品或已解锁勋章 → 生成收藏卡 → 保存图片 | 原生 Canvas 在当前浏览器绘制 PNG | `840 × 1280` 像素、藏品标题、稀有度、编号或勋章纪念标识、生成日期、可用存证摘要 | 只有已开启藏品及已解锁勋章可生成。加载失败可重试。返回时释放预览资源 | **已对齐**。两种模式共用绘制和下载逻辑 |
| V4.3 运营台 | 我的账号 → 运营演示台 → 数据看板及编辑三档权重 | `GET /admin/stats`、`POST /admin/pool-config`、`GET /spus` | `X-Admin-Key`、`pools[].id`、`{ configs: [{ id, probability_bp }] }` | 真实服务未配置密钥或密钥错误时返回 403。权重必须为 0–10000 的整数，每个奖池总计 10000 bp。前台刷新概率，开盒读取已保存权重 | **已对齐**。Mock 内置演示密钥只影响当前标签页，API 模式由 Express 校验 |
| V4.4 站内消息 | 页头铃铛、未读红点、消息历史、全部已读、详情与返回 | `GET /me/dashboard`、`GET /me/messages`、`POST /me/messages/:id/read`、`POST /me/messages/read-all` | `unreadCount`、`createdAt`、`readAt`、`kind`、`target`、`proofHash` | 读取及标记均验证登录和消息归属。每页 30 条。到账跳订单、合成或转赠跳藏品或回执、解锁跳勋章，运营提醒跳商品 | **已对齐**。Express 跨节点持久化，Mock 在当前标签页持久化 |
| V4.4 藏品关注 | 商品详情关注或取消，消息中心的「关注」列表 | `POST /me/follows/:spuId`、`GET /me/dashboard`、`GET /spus` | `{ follow: boolean }`、`followedSpuIds`、`available_stock`、`release_state` | 关注关系按账号和 SPU 唯一。取消后仍可回看已收到的提醒。访客登录后返回原操作 | **已对齐** |
| V4.4 上新与补货 | 运营演示台 → 发售与补货 | `POST /admin/catalog/:spuId` | `PREVIEW`、`PUBLISH`、`SET_HELD`、`heldStock`、`held_stock` | 校验运营密钥。预告挡住新购买。首次从预告发布或释放预留库存才发提醒。已发布商品从售罄恢复也通知关注者 | **已对齐**。操作对象为当前目录 SPU，库存调配遵守现有发行上限 |
| V4.5 权益与核销 | 藏品详情生成凭证、我的账号 → 我的权益、运营台核销 | `GET /me/benefits`、`POST /assets/:assetId/benefit/claim`、`POST /admin/benefits/redeem` | `claimCode`（`SRB-XXXXXXXX`）、`status`（`CLAIMED`/`REDEEMED`）、`benefitTitle` | 仅正常持有可领取；同一藏品幂等复用；转赠自动迁出持有人并轮换核销码；重复核销返回 409 | **已对齐**。核销后自动下发 `BENEFIT_REDEEMED` 站内消息 |
| V4.5 链上验真 | 账本 → 链上验真 | `GET /explorer/lookup?q=...` | `mode`（`recent`/`tx`/`asset`）、`contractAddress`、`holderWalletMasked` | 公开查验不返回手机号与私钥，支持 `0x` 交易哈希、编号及藏品名检索 | **已对齐**。Express 与 Mock 均按脱敏钱包与合约输出验真证书 |
| V4.5 藏家名片与检索 | 我的账号名片、藏品搜索与稀有度筛选 | `POST /me/profile`、`GET /me/dashboard` | `realName`、`wallet_address`、`rarityFilter`、`assetSort` | 昵称长度 2–20 字符；支持一键复制托管钱包地址；前端支持名称/编号搜索、稀有度筛选与排序 | **已对齐** |
| V4.5 口令空投 | 我的账号 → 口令兑换、运营台口令管理 | `POST /campaigns/redeem`、`GET/POST /admin/campaigns`、`POST /admin/campaigns/:id/toggle` | `code`（默认 `DUNHUANG2026`）、`maxClaims`、`claimedCount`、`active` | 限单账号领一次、校验活动启停与发放上限，自动扣库存铸造并写入账本与 `AIRDROP_RECEIVED` 消息 | **已对齐**。`/admin.html` 同步支持 |
| V4.6 安全与限流 | — | [security.js](backend/infra/security.js)、[redis_deployment.js](backend/infra/redis_deployment.js) | `429 Retry-After`、`X-RateLimit-*`、WS `AUTH` 首帧、安全头 | `NODE_ENV=production` 拒绝弱密钥与默认秘钥；支持 Redis Lua 跨节点限流与 `WS_DISABLE_QUERY_TOKEN=1` | **已对齐**。单机 SQLite 自动使用内存滑动/固定窗口 |
| V4.6 运维与动态上新 | 我的账号 → 运营演示台（新增发售藏品 / 系统健康与异常对账 / 安全审计日志） | `GET /ready`、`GET /admin/ops`、`POST /admin/orders/:orderNo/resolve-review`、`GET /admin/audit-logs`、`POST /admin/catalog`、`POST /admin/recipes` | `PAYMENT_REVIEW` 核对（`RELEASE_STOCK`/`MARK_VERIFIED`）、`synthesis_recipe` | 运维处理原子写入 `security_audit_log`；新增付费 SPU 实时进入前台「发售」且配方入库生效 | **已对齐**。`/admin.html` 与 Mock 演示同步支持 |
| 静态站点 Worker | 原型页面与静态资源 | [Worker](silkroad-prototype/worker/index.js) 读取 `env.ASSETS`，HTML 导航可回退到首页 | 客户端 API 请求携带 `Accept: application/json` | Express API 基地址由构建或开发时注入。静态 Worker 自身仅负责页面和资源 | **差异说明**。Worker 部署和业务 API 分开，具备独立自动化验证 |

## 2. 接口契约与状态流转摘要

### 数据结构

| 实体 | 主要字段和说明 |
| --- | --- |
| 响应 | 成功响应形态为 `{ code, msg?, data }`，失败为 `{ code, msg }`。支付通知成功无响应体，使用 HTTP 204。需鉴权的业务请求使用 `Authorization: Bearer <token>` |
| Order | 订单操作返回 `{ orderNo, spuId, serialNo, status, amountMinor, expiresAt }`。金额以人民币分计，截止时间为 Unix 毫秒。任何旧订单中缺少的分金额可从原金额折算。Dashboard 保留 `order_no/spu_id/serial_no/amount_minor/payment_due_at`，前端统一转换。Checkout 额外返回 `qrCode` |
| Asset | `{ id, spu_id, serial_no, status }`，状态为 `UNOPENED`、`NORMAL`、`BURNED`。路由和选择使用 `id`，展示编号使用 `serial_no`，同一编号可出现在不同 SPU |
| RecordEntry | `{ id, action, spu_id, asset_id, tx_hash, created_at, recipient_masked }`。`created_at` 是 ISO 时间，转赠记录的收件人为脱敏号码，其余业务为 `null` |
| Recipe | `{ spuId, count }[]`。合成 SR 需要 3 张 N，合成 UR 需要 2 张 N 与 1 张 SR。原型确认后提交展示材料的 `materialAssetIds`。旧客户端仅传 `targetSpuId` 时，服务端仍可选择满足同配方的材料 |
| 开盒与图鉴 | 开盒返回 `assetId/spu/serialNo/txHash/blockHeight/isPityTriggered/currentPity/openedBoxCount/albumMask/badgeAwarded`。`currentPity = openedBoxCount % 5`。图鉴位掩码的 4 位依次对应 SPU 2、3、4、5 |
| HistoricalOrder | `GET /orders` 返回 `{ orders: HistoricalOrder[] }`。每条采用订单操作字段并增加 ISO `createdAt`，适用于 SQLite 和 PostgreSQL |
| PoolEntry / AdminStats | `PoolEntry` 包含 `id/box_spu_id/reward_spu_id/probability_bp`。统计包含 `totalOrders/gmv/burnedCount/sbtCount/wsOnline/contractAddress`，其中 `gmv` 单位为元，`wsOnline` 为当前 API 节点的连接数 |
| 收藏卡数据 | 复用档案标题、图片、稀有度、编号和存证哈希，Canvas 写出 PNG。资产使用当前持有记录的哈希，勋章使用 `sbt_tx_hash`，历史无哈希的记录仍可生成 |
| InboxMessage | `{ id, kind, target, spuId, proofHash, createdAt, readAt }`，时间为 Unix 毫秒，`readAt: null` 表示未读。`ORDER_RECEIVED` 的目标为订单号，`TRANSFER_RECEIVED` 和 `SYNTHESIS_COMPLETED` 为资产 ID，`BADGE_UNLOCKED` 为 `101`，`PRODUCT_LAUNCHED` 和 `PRODUCT_RESTOCKED` 为商品 SPU ID |
| AssetOperation | `operationId` 为业务生成的 `bytes32`。状态查询返回 `{ operationId, state, txHash, result }`，发起账号才能查询。`PENDING` 的交易哈希在签名后可用，可重试的 POST 返回 503。`COMPLETED` 返回原业务结果。链上确认回滚后为 `FAILED`，重放原 POST 返回 409 |
| InboxPage / InboxSummary | 读取历史返回 `{ messages, nextBeforeId, throughId }`，针对当前账号按时间和 ID 倒序。`{ throughId }` 可提交批量已读，查询快照之后的新消息继续未读。Dashboard 和成功更新操作返回 `{ unreadCount, followedSpuIds }` 摘要 |
| 目录发布状态 | `Spu.release_state` 为 `LIVE` 或 `PREVIEW`，新增 `held_stock` 保存运营预留量。提交 `SET_HELD` 的 `heldStock` 是目标预留总数，可以在可用库存和运营预留之间调配 |

### 状态与并发

- 订单由 `AWAITING_PAYMENT`（待支付）进入 `QUEUED_FOR_MINT`（发放中），确认资产入库后变为 `COMPLETED`（已到账）。交易状态、商户、订单号、交易号、币种和分金额通过校验后才允许入队。
- 待支付订单可转为 `CANCELLED`（主动取消）或 `PAYMENT_EXPIRED`（到期）。支付状态不明时暂留库存。历史缺支付凭证的铸造单继续使用 `PAYMENT_REVIEW`，保留库存等待核对。
- SQLite 通过写事务串行化。PostgreSQL 通过用户和订单行锁协调跨节点写入，库存通过受行锁保护的 Redis Lua 与 PostgreSQL 事务扣减，库存恢复以后端持久库存为准。购买幂等键可在终态后重放原订单。不同键如果命中同一待支付订单也记入重放映射。
- 铸造以订单号标识链上交易。Redis Streams 可接手超时任务，资产、账本与通知写入成功后确认。浏览器用 Dashboard 轮询刷新订单，后端跨节点 WebSocket 单独验证。
- 开盒以原盲盒资产 ID 唯一预留奖品。重复请求复用同一结果与链上回执。合成和转赠使用数据库先保存操作、锁定具体资产，合成额外预留成品库存和编号。旧合成键仍可重放历史结果。
- `synthesizeOnce` 和 `platformTransferOnce` 共用链上操作 ID 去重。签名原文、nonce 和交易哈希先提交数据库，再发送至 RPC。多节点以数据库锁串行使用平台钱包。若暂缺回执，只重播原签名交易。工作节点租约到期后，其他工作节点主动查询原回执并核对确认数、区块哈希和该操作的合约事件。
- 回执确认后，由有效租约持有者在同一事务中完成材料销毁与成品入库，或更新转赠归属，并写入一条账本存证、一条操作对应的站内消息和结果。若额外达成图鉴条件，勋章解锁仍是独立消息。链上确认回滚时释放预留，合成库存返还。RPC 暂不可用或回执未确认时保留预留，继续自动对账。
- 奖池编辑整组校验并在同一事务保存。新开盒使用提交后的配置，已预留的结果仍按原请求重放。运营密钥仅保留在本次管理面板内存中。
- 到账、收件和勋章消息随业务数据事务提交，以订单号、转赠存证和资产 ID、或勋章 ID 去重。启动时一次性回填可确认归属的历史到账、结构化转赠及勋章记录。
- 上新与补货在商品行锁和同一事务下写入当时仍关注的账号。重复提交相同发布状态或预留量不会再次通知。订单取消或过期确认后，已发布商品从 0 恢复到 1 件时产生补货提醒。
- 客户端用既有 Dashboard 轮询刷新未读数（Express 约 3 秒，Mock 约 0.5 秒），打开消息列表或未读数变化时刷新历史。后端沿用既有业务 WebSocket 广播与单播。
- Mock 的账号、库存、支付结果、链回执和会话数据限于当前浏览器标签页。默认演示支付命令只在本地 Mock 实现，服务端无对应的模拟支付路由。

## 3. 本轮变更清单

### V4.6 分布式复验

| 文件 | 变更 |
| --- | --- |
| [server.js](backend/server.js) | 修正 PostgreSQL 时间转换列的 SQL 别名，保持验真记录与运维对账的 `createdAt` 响应契约 |
| [distributed.test.js](backend/tests/distributed.test.js) | 核对按交易哈希和资产编号验真的记录，增加共享 Redis 限流、`Retry-After`、跨节点审计读取与 `PAYMENT_REVIEW` 订单时间用例 |
| [design-qa.md](silkroad-prototype/design-qa.md) | 根据现有 7 张证据文件校正 JPEG 尺寸记录 |
| [ACCEPTANCE_HANDOFF.md](ACCEPTANCE_HANDOFF.md) | 记录分布式复验、生产镜像启动与关停、依赖审计结果 |

### V4.6 安全修复封版

| 文件 | 变更 |
| --- | --- |
| [sqlite.js](backend/infra/sqlite.js)、[server.js](backend/server.js) | 使用 Node.js 内置 SQLite，保留查询和写入接口、绑定参数规范化及 5 秒锁等待设置 |
| [commerce.test.js](backend/tests/commerce.test.js)、[v4_e2e_suite.test.js](backend/tests/v4_e2e_suite.test.js) | 后端回归使用与服务相同的 SQLite 适配器 |
| [package.json](backend/package.json)、[package-lock.json](backend/package-lock.json) | 移除 `sqlite`、`sqlite3` 依赖，通过 `overrides` 将服务和 ethers 使用的 `ws` 统一为 `8.23.1`，将无需实验开关即可启动的最低 Node.js 版本校正为 `22.13.0` |
| [Dockerfile](backend/Dockerfile)、[README.md](README.md) | 保留 Node.js 24、非 root 运行与 `SIGTERM`，去除原 SQLite 依赖的镜像编译步骤，补充本地 Node.js 版本要求 |

### Sepolia 演练准备

| 文件 | 变更 |
| --- | --- |
| [sepolia_rehearsal.js](backend/scripts/sepolia_rehearsal.js) | Sepolia 只读预检、新版部署与字节码核对、双节点用例入口和公开取证输出 |
| [distributed_engine.js](backend/infra/distributed_engine.js)、[contract.test.js](backend/tests/contract.test.js) | 启动时识别指定链 ID，签名时再次校验交易网络，并验证错误网络无法进入真实链处理 |
| [distributed.test.js](backend/tests/distributed.test.js)、[distributed_node.js](backend/tests/fixtures/distributed_node.js)、[evm.js](backend/tests/fixtures/evm.js) | 复用本地双节点验收断言，增加 Sepolia 执行条件、确认数和交易取证 |
| [ACCEPTANCE_HANDOFF.md](ACCEPTANCE_HANDOFF.md) | 记录本地复测、Sepolia 预检结果和当前待验证项 |

### 链上合成与转赠恢复

| 文件 | 变更 |
| --- | --- |
| [DigitalCollectibleV4.sol](contracts/DigitalCollectibleV4.sol) | 合成与平台转赠要求操作 ID，共用链上去重状态并产生可核验事件 |
| [asset_operations.js](backend/infra/asset_operations.js)、[distributed_engine.js](backend/infra/distributed_engine.js)、[server.js](backend/server.js) | 持久预留与签名、共享钱包的广播顺序、回执核验、跨节点工作租约、自动对账、状态查询及资产与消息原子提交 |
| [contract.test.js](backend/tests/contract.test.js)、[evm.js](backend/tests/fixtures/evm.js) | 共享本地 EVM 部署夹具，验证操作 ID 去重、权限和失败时的原子性 |
| [distributed.test.js](backend/tests/distributed.test.js)、[distributed_node.js](backend/tests/fixtures/distributed_node.js)、[v4_e2e_suite.test.js](backend/tests/v4_e2e_suite.test.js) | 真合约双节点断点演练、回滚释放、重放与站内消息的回归验证 |
| [Prototype.tsx](silkroad-prototype/src/Prototype.tsx)、[commerce.ts](silkroad-prototype/src/commerce.ts)、[mockCommerce.ts](silkroad-prototype/src/mockCommerce.ts)、[prototype.spec.ts](silkroad-prototype/tests/prototype.spec.ts) | 原消息中心加入合成完成及详情链接，转赠表单复用请求键，Mock 模拟成功结果和消息 |
| [ACCEPTANCE_HANDOFF.md](ACCEPTANCE_HANDOFF.md) | 对齐契约、验收断点、命令结果及部署边界 |

### V4.4 消息和关注交付记录

| 文件 | 变更 |
| --- | --- |
| [backend/server.js](backend/server.js)、[backend/infra/inbox.js](backend/infra/inbox.js) | 新增消息和关注存储、历史回填及分页，接入到账、转赠、勋章、发布及补货的发信时机，提供鉴权接口 |
| [backend/package.json](backend/package.json)、[backend/package-lock.json](backend/package-lock.json) | 后端版本升级至 4.4.0，依赖版本保持原样 |
| [backend/tests/v4_e2e_suite.test.js](backend/tests/v4_e2e_suite.test.js)、[backend/tests/distributed.test.js](backend/tests/distributed.test.js) | 覆盖访问边界、历史迁移、分页、重复请求、已读范围和 Redis/PostgreSQL 跨节点消息 |
| [silkroad-prototype/src/Prototype.tsx](silkroad-prototype/src/Prototype.tsx)、[silkroad-prototype/src/prototype.css](silkroad-prototype/src/prototype.css) | 页头铃铛、消息与关注面板、详情导航、预告及补货操作，沿用敦煌配色与设备交互 |
| [silkroad-prototype/src/commerce.ts](silkroad-prototype/src/commerce.ts)、[silkroad-prototype/src/mockCommerce.ts](silkroad-prototype/src/mockCommerce.ts) | 定义收件箱、关注和目录发布契约。模拟同样的事件与状态并兼容 V4.3 标签页数据 |
| [silkroad-prototype/tests/prototype.spec.ts](silkroad-prototype/tests/prototype.spec.ts)、[silkroad-prototype/tests/prototype-api.spec.ts](silkroad-prototype/tests/prototype-api.spec.ts) | 覆盖双模式的消息、已读、详情返回、关注和运营提醒 |
| [silkroad-prototype/design-qa.md](silkroad-prototype/design-qa.md)、[inbox-center.jpg](silkroad-prototype/design-evidence/inbox-center.jpg)、[followed-collectibles.jpg](silkroad-prototype/design-evidence/followed-collectibles.jpg) | 视觉复核和功能实拍 |
| [README.md](README.md)、[ACCEPTANCE_HANDOFF.md](ACCEPTANCE_HANDOFF.md) | 更新版本、站内功能说明和复测指引 |

## 4. 测试与构建验收报告

主机为 Windows，使用 Node.js 24.15.0。生产镜像运行 Node.js 24.22.3。PostgreSQL 17 和 Redis 8 运行在 WSL Docker 临时容器中。后端单机测试使用临时 SQLite，合约测试使用本地 EVM。实际结果及输出摘录见下表。

| 执行位置 | 命令 | 最终退出码与结果 | 实际输出摘录 | 覆盖范围 |
| --- | --- | --- | --- | --- |
| `silkroad-prototype` | `npm run check:runtime` | 0，28 个受保护文件通过 | `Mobile runtime integrity check passed (28 protected files).` | 设备、键盘、样式基底与 Worker 完整性 |
| `silkroad-prototype` | `npm run test:sites` | 0，4 通过，0 失败，0 跳过 | `ℹ tests 4` / `ℹ pass 4` / `ℹ fail 0` | 静态资源、HTML 回退、API 和写请求边界、部署文件 |
| `silkroad-prototype` | `npm run test:runtime` | 0，24 通过，0 失败，0 跳过 | `Running 24 tests using 3 workers` / `24 passed (2.5m)` | 8 项移动端运行时、15 项 Mock 业务（含 V4.5/V4.6 动态上新与审计）、1 项浏览器到 Express 联调 |
| `silkroad-prototype` | `npm run test:runtime -- tests/prototype-api.spec.ts` | 0，单独复跑 1 通过 | `1 passed (33.9s)` | SQLite 迁移后的 Express API 路径，功能已计入上述 24 项 |
| `silkroad-prototype` | `npm audit --omit=dev` | 0，生产 npm 依赖审计通过 | `found 0 vulnerabilities` | 前端生产依赖 |
| `silkroad-prototype` | `npx tsc --noEmit` | 0，类型检查通过 | 无诊断输出 | TypeScript 严格类型 |
| `silkroad-prototype` | `npm run build` | 0，生产构建通过 | `515 modules transformed.` / `Prepared Sites build: dist/server/index.js and dist/.openai/hosting.json` | TypeScript、Vite 打包（含 `AdminConsole` 与 `poster` 懒加载分包）和 Worker 部署产物 |
| `backend` | `node --check server.js` | 0，语法检查通过 | 无诊断输出 | Express 服务入口 |
| `backend` | 对 `infra/*.js` 逐个执行 `node --check` | 0，语法检查通过 | 无诊断输出 | `sqlite`、`security`、`observability`、`catalog_admin`、`asset_operations`、`distributed_engine`、`v45_features` 等模块 |
| `backend` | `npm test` | 0，18 通过，0 失败，0 跳过 | `ℹ tests 18` / `ℹ pass 18` / `ℹ fail 0` | 基于 Node 24 `node:sqlite` 的核心业务、V4.5/V4.6 全场景、真实合约去重与错误链阻断 |
| `backend` | `npm run test:distributed` | 0，11 通过，0 失败，0 跳过 | `ℹ tests 11` / `ℹ pass 11` / `ℹ fail 0`，44.9 秒 | PostgreSQL 17 + Redis 8。含本地 EVM 双节点故障接手、空投与权益核销、验真、跨节点限流和运维订单时间 |
| 项目根目录 | `docker compose --env-file .env.example config --quiet` | 0，配置校验通过 | 无诊断输出 | 两个应用实例的就绪探针、关停设置及依赖配置 |
| 项目根目录，WSL | `docker build --no-cache --progress plain --tag silkroad-v46-verify:local ./backend` | 0，无缓存生产镜像构建通过 | `added 128 packages, and audited 129 packages` / `found 0 vulnerabilities` | 生产镜像依赖安装与构建 |
| WSL | `docker run` / `docker exec` / `docker stop -t 15` | 0，离线容器启动和停机通过 | `/api/v1/ready` 返回 HTTP 200，`ready: true`、`version: 4.6.0`、`storage: sqlite`，运行 UID 1000；`shutdown_complete`，容器退出码 0 | 生产配置启动、SQLite 加载、非 root 运行和 SIGTERM 优雅停机 |
| 生产镜像实际依赖快照 | 从镜像中的已安装包生成临时锁文件，运行 `npm audit --omit=dev --json` | 0，生产 npm 依赖审计通过 | `dependencies.prod: 128`、`dependencies.dev: 0`、`vulnerabilities.total: 0` | 镜像确认服务与 ethers 均加载 `ws 8.23.1` |
| `backend` | `npm audit --omit=dev --json` | 1（仅开发环境锁文件 `ganache` 子树） | `total: 28`（`critical: 5, high: 16, moderate: 6, low: 1`），`NON_GANACHE_VULNS: 0` | 开发依赖 `ganache@7.9.2`（`--omit=dev` 镜像内不安装）未标记部分嵌套子包；所有非 `ganache` 生产依赖项为 **0 漏洞** |
| `backend` | `node --check scripts/sepolia_rehearsal.js`、`node --check tests/distributed.test.js`、`node --check tests/fixtures/distributed_node.js` | 0，语法检查通过 | 无诊断输出 | Sepolia 演练入口和断点夹具 |
| `backend` | `node scripts/sepolia_rehearsal.js --preflight` | 0，只读检查完成 | `chainId: 11155111`、`stores: ready`、`funded: false` | 公开 RPC、合约编译、部署估算、隔离存储和钱包余额 |
| `backend` | `node scripts/sepolia_rehearsal.js --run` | 到账前退出 1。到账后部署成功、合成通过，转赠在 RPC 初始化阶段失败，退出 1 | `SEPOLIA_DEPLOYED`、`SEPOLIA_EVIDENCE`（synthesis）、`Node exited before startup (1)` | 真实部署及合成故障接手，转赠随后单独执行 |
| `backend` | `node --test "--test-name-pattern=^Sepolia transfer " tests/distributed.test.js` | 最终重跑退出 0，转赠 1 通过、0 失败 | `SEPOLIA_EVIDENCE`（transfer）、`ℹ pass 1`，总耗时 128.86 秒 | 复用已部署合约，以两个公开 RPC 运行转赠双节点断点 |

V4.6 安全修复后重新通过 57 项自动化用例，包含 18 项后端常规、11 项分布式、24 项浏览器及 4 项 Sites Worker。前端类型检查和生产构建通过，28 个受保护文件通过完整性校验。分布式复跑首次遇到 Redis 转发端口拒绝连接，切换到固定回环端口并确认 PostgreSQL 和 Redis 均可访问后，全量重跑通过。下文保留 V4.4 的 Sepolia 实链回执作为历史证据，本轮验收使用隔离的本地环境。

本地生产镜像为 `silkroad-v46-verify:local`，镜像 ID 为 `sha256:638200cb65d22003859acfb545192ba5859401d3d9602c2aa6dc3d4f7d253a03`。

### 本地 EVM 双节点结果

两个独立的 Express 进程共用同一个测试 PostgreSQL schema、Redis 命名空间、Ganache 合约及签名账户。夹具先在链上铸造测试库存，并在数据库中建立对应资产。主节点 `SIGKILL` 后，测试只轮询数据库等备用节点自动对账，完成后才发 API 重放请求。

| 用例 | 停机时的证据 | 接手后的验收 |
| --- | --- | --- |
| 合成 | 链上交易成功，原始签名及哈希已持久化，三份材料仍为 `NORMAL`，成品及消息尚未入库 | 签名账户 nonce 只增加 1，操作事件只有 1 条且哈希与首次广播一致。三份材料一次性变为 `BURNED`，新增 1 件成品，写入 1 条账本及 1 条 `SYNTHESIS_COMPLETED` |
| 转赠 | 链上交易成功，数据库中的资产仍归发送者，收件人尚无站内消息 | 签名账户 nonce 只增加 1，操作事件只有 1 条且哈希相同。同一资产行的归属只变更一次，写入 1 条账本及 1 条 `TRANSFER_RECEIVED`，其他账号看不到收件消息 |
| 签名后中断及回滚 | 原始交易已保存但尚未广播，在合约被独立暂停后终止主节点 | 备用节点广播原签名，收到回滚回执后释放材料预留并返还库存。无成功账本或合成消息。原幂等键返回失败，恢复合约后新键可完成合成 |

两个成功用例均核对了原幂等键返回原交易和操作 ID、同键更换参数返回 409、重放后消息数量和签名账户 nonce 保持不变。

### Sepolia 双节点验收状态

| 检查项 | 结果 |
| --- | --- |
| RPC 网络 | PublicNode、ethPandaOps 和 Tenderly 的公开端点均返回 `0xaa36a7`（11155111）。合成使用 PublicNode，转赠最终重跑使用 PublicNode 与 Tenderly 的公开 HTTPS RPC。使用 ethPandaOps 独立复核两笔回执 |
| 数据隔离 | PostgreSQL 17 和 Redis 8 由独立本地容器提供，绑定回环地址。每个用例再使用独立 PostgreSQL schema 和 Redis 命名空间。预检实际执行 PostgreSQL `SELECT 1` 和 Redis `PING` |
| 合约部署 | 新版 `DigitalCollectibleV4` 部署在 `0x59A2d9F4546Fe889447948357D4Ff66Dda95798A`，区块 `12208341`。使用 ethPandaOps 读取的 15,330 字节运行码与仓库编译输出完全匹配，Keccak-256 为 `0xdc4b87fad5c4840507cbeefa48ae8797352b624c726a9950d3778c66a052b32d`。[部署交易](https://sepolia.etherscan.io/tx/0xe1ef456e22e7b34ee80ce939372078e259fb23ca6700c486442863266db52be6) |
| 部署钱包 | 专用于 Sepolia 的公开地址 `0x1cdd895C309f9C7881ff2945EB802c1a62C6b6e7`。本机通过 Windows DPAPI 保存凭证。水龙头在区块 `12208332` 向该地址发放 `0.0515375 SepETH`，RPC 核对回执成功、收款地址匹配、到账余额为 `0.0515375 SepETH`。[到账交易](https://sepolia.etherscan.io/tx/0xeace4814dc8ee0a7653c6e609236b9f95ba932fa988282ef2343318d35dc0e38) |
| 合成故障接手 | 区块 `12208349`，已确认和待处理 nonce 由 `5` 增至 `6`。合成只消耗指定的 3 份材料，新增成品、账本和 `SYNTHESIS_COMPLETED` 消息各 1 条。[合成交易](https://sepolia.etherscan.io/tx/0xfeada9c05d049409e6a44a78d5d72b79724973b1aeb42863e970abaf635fe7f7) |
| 转赠故障接手 | 区块 `12208410`，已确认和待处理 nonce 由 `11` 增至 `12`。同一件藏品仅变更 1 次归属，账本和 `TRANSFER_RECEIVED` 消息各 1 条，其他账号不可见。[转赠交易](https://sepolia.etherscan.io/tx/0xbe88b3ebf3089783d25718e1fcee63aa163152369987edfcb798a88eeadc8810) |

演练脚本在发交易前检查链 ID、隔离存储、Gas 费用估算和余额。断点触发于 RPC 接收已签名交易之后。两项均在资产入库前终止主节点，由备用节点查询原哈希，在达到 2 个确认后入库。同幂等键重放返回原哈希与操作 ID，修改参数返回 409，链上操作事件数与写入计数保持为 1。[Sepolia 网络配置](https://github.com/eth-clients/sepolia)

转赠首次运行时节点因公开 RPC 初始化故障退出。第二次出现 RPC 响应故障，虽已独立核实交易确认，试运行未捕获主节点的预定中断点。这笔独立测试交易与最终用例具有不同的操作 ID。最终重跑使用两个免费 RPC，测试夹具在主节点进入断点后启用备用节点的资产轮询，随后终止主节点。两个进程在断点前均已启动，备用节点可验证未入库状态。[第二次转赠尝试](https://sepolia.etherscan.io/tx/0xebe10ec554df8134e4b3b2dde4e5fe7df914878fe12227eeeb9715e4affa03a8)

Windows 后端测试通过 `UWS_USE_FALLBACK=1` 使用 Ganache 的 JS 传输实现。首次双节点演练遇到 Windows 回收 Ganache 默认临时数据库时的 `EBUSY`。夹具改用独立目录，先关闭工作节点与 RPC，再等待数据库文件释放后清理。

### 验收边界

- 外部商户实扣、真实 Twilio 短信和公链主网未执行。测试使用受控应答，支付单测执行实际 RSA 签名验证与 AES-GCM 解密，合约测试执行本地 EVM 调用。
- Mock 的模拟支付、按标签页存储与示例持仓面向验收演示。API 模式使用后端持久状态，测试以隔离数据运行。
- Vite 报告主 JavaScript 文件为 527.29 kB，gzip 后为 165.61 kB，触发既有的 500 kB 分包提示。构建退出码为 0。
- 前次镜像报告的 9 项 npm 生产依赖告警已清零，后端实际镜像依赖和前端生产依赖的复核结果均为 0 项。开发锁文件仍有 28 项 Ganache 子包告警，Ganache 仅用于本地 EVM 测试。
- V4.4 新功能仅使用现有浏览器、API 和数据库能力。Mock 保留在当前标签页。目录运营使用现有 SPU，支持预告与发布、运营预留与释放。
- 历史回填覆盖已到账订单、带接收人和资产 ID 的转赠以及已解锁勋章。较早、缺少私有接收人字段的公共流水保持原样。
- Sepolia 演练使用测试 ETH 和免费 RPC，对账只在满足 `ASSET_CHAIN_CONFIRMATIONS` 且回执仍位于规范区块时入库。工程默认 1，本次演练使用 2。对已确认入库后超过该深度的重组，需要生产对账和补偿预案。长期 RPC 不可用或签名交易费率不足时保留待对账状态，当前回放固定原签名交易。

## 5. 验收复测指引

### 启动

在完整项目中，先在 `backend` 和 `silkroad-prototype` 分别运行 `npm ci`。需要执行 Playwright 的机器在原型目录运行 `npx playwright install chromium --only-shell`。直接预览默认演示时，在 `silkroad-prototype` 运行 `npm run dev -- --host 127.0.0.1 --port 4173`，浏览器打开 `http://127.0.0.1:4173/`。

切换 API 模式时，按照 [后端配置说明](README.md) 配置并启动测试或预发布服务，在原型开发或构建前设置 `VITE_SILKROAD_API_URL` 为后端根地址，例如 `http://127.0.0.1:3000`。用真实 HTTP 路由和免外部短信、免实扣的测试提供方复测时，可直接从原型目录运行 `npm run test:runtime -- tests/prototype-api.spec.ts`。

### 链上恢复复测

1. 准备专用的本地测试 PostgreSQL 和 Redis，分别设置 `TEST_DATABASE_URL` 和 `TEST_REDIS_URL`。Windows 上可设置 `UWS_USE_FALLBACK=1`。在 `backend` 运行 `npm run test:distributed`，夹具自行编译 Solidity、启动隔离的 Ganache，部署合约并启动两个节点。
2. 单独复测广播后中断，在相同环境运行 `node --test --test-name-pattern="local EVM" tests/distributed.test.js`。检查输出中的合成与转赠。校验点见 [双节点用例](backend/tests/distributed.test.js)。
3. 对照 API 复测，提交合成或转赠时为每次有意的操作生成独立 `X-Idempotency-Key`。网络重试保持原键和原请求体。若返回 503，使用返回的 `operationId` 查询 `GET /api/v1/me/asset-operations/:operationId`。已确认回滚后，确认释放预留再用新键发起。

### Sepolia 部署与复测

1. 从安全的本地来源载入专用 `SEPOLIA_DEPLOYER_PRIVATE_KEY`。设置独立本地服务的 `SEPOLIA_TEST_DATABASE_URL` 和 `SEPOLIA_TEST_REDIS_URL`。有需要时用 `SEPOLIA_RPC_URL` 替换默认公开端点，并用 `SEPOLIA_WORKER_RPC_URLS` 设置节点使用的逗号分隔 RPC 地址。演练使用测试身份和占位元数据 URI。
2. 在 `backend` 运行 `node scripts/sepolia_rehearsal.js --preflight`。确认 `chainId` 为 11155111、`stores` 为 `ready`、`funded` 为 `true`，且 `nonce` 与 `pendingNonce` 一致。测试 ETH 可从免费水龙头领取。[Sepolia PoW Faucet](https://sepolia-faucet.pk910.de/)
3. 运行 `node scripts/sepolia_rehearsal.js --run`。`SEPOLIA_DEPLOYED` 记录合约部署，两个 `SEPOLIA_EVIDENCE` 行分别记录合成和转赠。重试时可指定 `SEPOLIA_CONTRACT_ADDRESS` 复用此前部署，运行前会核对字节码。部署或测试交易尚在确认时，保留其原哈希以便复核。[Sepolia 演练脚本](backend/scripts/sepolia_rehearsal.js)

### V4.4 三分钟路径

1. **第 1 分钟**。用 `13800000000` 和 `246810` 登录。先点页头铃铛确认空态，再购买一份创世盲盒并选择「模拟支付成功」。等待到账后从铃铛进入「藏品已到账」，核对订单号，点击返回并确认该条已读。
2. **第 2 分钟**。在发售页打开创世盲盒详情，选择「关注藏品」。进入「我的账号 → 运营演示台」，点「一键填入演示密钥」。展开「发售与补货」，把创世盲盒设为预告后正式发布，再把预留数量先设为 4 再调回 0。消息中心应增加上新和补货两条提醒，分别可返回商品详情。
3. **第 3 分钟**。点击「全部已读」确认红点消除。在「关注」里查看当前余量后取消关注。在合成页合成乾坤金龙可触发勋章消息。将九色神鹿转赠 `13900000000`，退出并用该演示号登录，可从收件消息打开藏品。刷新后仍可查看该账号的历史和已读状态。

### V4.3 回归复测路径

1. **第 1 分钟**。在 Mock 模式用 `13800000000` 登录，演示验证码为 `246810`。进入「藏品」打开九色神鹿 `#0081`，拖动并松手，检查倾斜复位。点「全屏鉴赏」核对发行量和存证，再收起并生成收藏卡，保存 PNG。勋章海报可在合成乾坤金龙、解锁勋章后复测。
2. **第 2 分钟**。创建一个演示订单并取消。进入「我的账号 → 我的订单」，滑动状态筛选，选择「已取消」后重新购买。新订单详情可以直接返回历史列表。已有到账订单可一键查看藏品。
3. **第 3 分钟**。进入「我的账号 → 运营演示台」。用「一键填入演示密钥」进入，将 SSR、SR、N 改为 2000、3000、5000 bp。确认合计 10000 bp 后保存，返回发售详情，核对 20%、30%、50% 已同步。API 模式使用服务器配置的 `ADMIN_API_KEY`，演示密钥仅用于 Mock。

### 五分钟核心路径

使用新浏览器标签页的 Mock 模式。演示登录手机号为 `13800000000`，演示验证码为 `246810`，预注册收件人为 `13900000000`。首次登录会提供演示持仓。

1. 在发售页打开盲盒购买。先用其他有效演示号码取码，再改用 `13800000000`，确认立即可取码。用「一键填入演示码」登录并进入扫码支付。
2. 关闭支付面板，切到藏品或账本，确认顶部订单条继续倒计时。回到发售页再次购买同一盲盒，余量只扣一次。取消订单，确认库存恢复。
3. 重新购买并点「模拟支付成功」。观察「发放中 → 已到账」，进入我的藏品选择「盲盒」，开启后检查防连点、结果稀有度及编号。若需复核提前抽中稀有藏品后的第 5 次保底及超时释放，可运行 `npm run test:runtime -- tests/prototype.spec.ts`，测试固定随机输入并加速时钟。
4. 在合成页选择乾坤金龙。核对确认面板列出的材料编号，确认合成后检查 UR 新藏品、图鉴红点与勋章。进入图鉴后红点消失。
5. 在藏品页选择仍持有的九色神鹿。先尝试转给自己的号码确认被拦截，再转给 `13900000000`。进入账本的「转赠」筛选，打开回执核对 `139 **** 0000`、存证哈希及连续两次复制的 Toast。最后从我的账号退出，检查订单条、个人藏品、账本及图鉴状态已重置。

### 最新截图索引

以下为已有 V4.4 浏览器实拍。截图以 1400 × 1200 的浏览器视口拍摄，iPhone 应用区为 393 × 852 像素，Pixel 10 为 427 × 952 像素，均为 1:1 捕获。合图为缩略图。支付和存证画面来自默认演示。链上恢复以自动化断点和数据库计数验收。

| 验收项 | 证据 |
| --- | --- |
| 首页、商品和库存 | [iPhone 首页](silkroad-prototype/design-evidence/home-after.jpg)、[首页设计对照](silkroad-prototype/design-evidence/comparison-after.jpg)、[购买区细节对照](silkroad-prototype/design-evidence/comparison-purchase.jpg)、[三档商品标签与余量](silkroad-prototype/design-evidence/market.jpg)、[Pixel 10 首页](silkroad-prototype/design-evidence/pixel-home.jpg) |
| 五个页面和跨页订单条 | [发售、藏品、图鉴、合成、账本合图](silkroad-prototype/design-evidence/screens.jpg)、[藏品](silkroad-prototype/design-evidence/collection.jpg)、[图鉴](silkroad-prototype/design-evidence/album.jpg)、[合成](silkroad-prototype/design-evidence/craft.jpg)、[四类账本图标](silkroad-prototype/design-evidence/ledger.jpg) |
| 关键操作和回执 | [待支付和取消入口](silkroad-prototype/design-evidence/checkout.jpg)、[合成材料具体编号](silkroad-prototype/design-evidence/synthesis-confirm.jpg)、[脱敏转赠及哈希](silkroad-prototype/design-evidence/transfer-receipt.jpg) |
| V4.3 新增功能 | [全屏鉴赏档案](silkroad-prototype/design-evidence/showcase-3d.jpg)、[订单历史](silkroad-prototype/design-evidence/order-history.jpg)、[收藏卡预览](silkroad-prototype/design-evidence/poster-preview.jpg)、[运营看板和奖池](silkroad-prototype/design-evidence/admin-console.jpg) |
| V4.4 消息和关注 | [到账、勋章、上新、补货与未读](silkroad-prototype/design-evidence/inbox-center.jpg)、[关注商品、余量和取消关注](silkroad-prototype/design-evidence/followed-collectibles.jpg) |

### 真实链预发布准备

1. 先通过本地 EVM 与隔离测试网完成演练。若选择以太坊应用测试网，可用 Sepolia。准备独立的测试签名账户、测试 Gas、RPC、合约地址、数据库和 Redis 命名空间。启动时增加 `chainId` 和合约身份校验，验证源码与部署字节码一致。[以太坊网络](https://ethereum.org/developers/docs/networks/)、[合约源码验证](https://ethereum.org/developers/docs/smart-contracts/verifying/)
2. 决定每件藏品的编号是否必须可独立查验归属。现有 ERC-1155 合约用同一个 `tokenId` 表示同款多份，部分操作的编号随事件写出，合成与转赠按款操作。若要求链上按件追踪，要先调整 Token ID 或建立独立序列登记，并明确站外转赠是否允许及如何同步。整理可长期读取的元数据、图片和授权，手机号及私有消息继续保存在应用内。[现有合约](contracts/DigitalCollectibleV4.sol)、[ERC-1155 规范](https://eips.ethereum.org/EIPS/eip-1155)
3. 将管理员、暂停权限与签名账户分开，生产管理员采用多签，服务端按最小权限管理 `PLATFORM_PRIVATE_KEY`，并演练轮换、暂停、恢复和备份。[OpenZeppelin 权限管理](https://docs.openzeppelin.com/contracts/5.x/access-control)
4. 合成和转赠的去重与自动对账已通过本地 EVM。连接真实链需要部署本次合约，后端启动会检查 `ASSET_OPERATION_VERSION()`，部署旧接口的地址应先完成迁移评审。所有节点使用相同的 `ASSET_CHAIN_CONFIRMATIONS`，至少一个启用 `MINT_WORKER_ENABLED`。主网前还需按目标链确定最终性、深度重组及长期挂起处理，明确 Gas 支付方及 RPC、图片存储成本。[链路实现](backend/infra/distributed_engine.js)、[以太坊 Gas](https://ethereum.org/developers/docs/gas/)
