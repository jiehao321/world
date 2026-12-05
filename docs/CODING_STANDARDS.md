# World — 代码与工程规范 (Coding Standards)

## 1. 运行时与 TypeScript 严格规范

- **Node.js 版本**：强制要求 **`node >= 22.13.0`**（免实验 flag 启用内置 `node:sqlite` WAL）。
- **TypeScript 严格模式**：全面开启 `strict: true`、`noUncheckedIndexedAccess: true`、`noImplicitOverride: true`。
- **测试代码必须纳入类型检查**：所有 `*.test.ts` 文件必须被 `pnpm typecheck` 覆盖，禁止把测试目录排除在 `tsconfig` 之外。
- **禁止使用 `any`**（ESLint 设为 `error`）；一切外部输入（HTTP、WS、DB JSON、LLM 返回）统一用 `unknown` + Zod Schema 解析。
- **跨包单一事实源与导出**：所有常量、25 种物品、16 种蓝图、12 种配方、8 大技能与 46 种行动 Schema 唯一定义在 `@world/shared`，其 `package.json` `exports` 需同时提供 `import` 与 `default` 入口确保 Node / `tsx` / `vitest` 一致解析。类型导入统一使用内联 `import { type Foo } from '...'`。

---

## 2. 分层边界与确定性铁律

- **纯确定性模拟层 (`apps/server/src/world/`)**：
  - 严禁调用 `Date.now()`（统一使用服务端单调 `tick`）、严禁调用 `Math.random()`（统一使用持久化状态的确定性 PRNG）、严禁直接读取 `process.env`；
  - 严禁直接导入 `node:sqlite`、Express/HTTP、WebSocket 或外部 LLM SDK；ID 生成（ULID）、配置与增量持久化必须通过接口（`IdGenerator`、`WorldConfig`、`WorldPersister`）注入；
  - 保持模块化拆分（`terrain` / `pathfinding` / `survival` / `reflex` / `combat` / `inventory` / `crafting` / `building` / `economy` / `finance` / `society` / `perception`），杜绝超长 God Class。
- **大脑层 (`apps/server/src/brain/`)**：
  - 仅通过统一 `PerceptionPacket` 与 `AgentAction` 与 `world/` 交互，和外部接入 Agent 享有完全平等的规则与服务端反射层权限。
- **网关层 (`apps/server/src/gateway/`)**：
  - 仅负责协议校验、鉴权、IP/会话限流、脱敏裁剪、延迟队列与转发，禁止把游戏规则或经济结算散落在路由中。
- **前端 3D 与 UI 层 (`apps/web/src/`)**：
  - `engine/` 封装全部 Three.js 场景、几何体、`InstancedMesh` 批渲染、实例化低模角色动画、Sprite/LOD 名牌、插值缓冲与 `requestAnimationFrame` 循环，严禁反向导入 React 组件；
  - `components/` 仅消费节流后的 HUD 状态（≤`4 Hz`），绝不持有 Three.js 内部可变对象引用；
  - 组件 unmount 时必须严格调用所有几何体、材质、纹理与渲染器的 `.dispose()` 防止显存泄漏。

---

## 3. 安全、隐私与防注入铁律

- **密钥与令牌安全**：
  - 严禁将玩家 API Key、外部 `agentToken`、`ownerSecret` 写入日志或任何非创角响应体；
  - `SecretCipher` 必须 **Fail-Fast**（非法密钥或损坏密钥文件立即启动失败，创建密钥文件使用原子 `wx` + `0600` 权限）；密文采用 `enc:v2:` + `AES-256-GCM` + `AAD = agentId`，`decrypt` 拒绝无前缀明文；
  - 令牌固定 `randomBytes(32)`，数据库仅存 `SHA-256` 摘要，内存使用 `Map<hash, agentId>` 做 O(1) 查表，秘密比对使用 `timingSafeEqual`。
- **SSRF 防护**：
  - 所有出站 LLM 请求默认仅允许 `https:`；仅在 `ALLOW_PRIVATE_LLM_HOSTS=true` 时允许 `http:` 与私网地址；
  - 每次请求必须完成 DNS 解析校验（拦截 `0.0.0.0/8`、回环、私网、链路本地/云元数据、CGNAT、组播、ULA、NAT64 `64:ff9b::/96`、IPv4 映射 IPv6）并 **IP Pinning**、禁用 HTTP 重定向、强制超时（`test-llm 10s` / 推理 `20s`）与 `256 KB` 响应上限，客户端仅返回脱敏错误分类码。
- **观察者隐私边界**：
  - 公开 `/ws/observer`、`GET /api/v1/world/overview` 与无 `ownerSecret` 的 `GET /api/v1/agents/:id` 必须严格剥离仓库/钱庄/金库库存、角色随身背包/钱包、长期记忆、关系网与内心独白；公开市场接口（`/api/v1/markets` 与 `marketTicks`）默认遵守 `MARKET_PUBLIC_DELAY_SEC = 240`。
- **Prompt 注入防护**：
  - `sanitizeWorldText` 必须执行 NFKC 归一化、剥离控制/零宽/双向控制字符、转义 `<>` 并按 Unicode 码点安全截断；
  - 感知事件保持结构化字段，LLM Prompt 渲染时对所有不可信文本包裹每次请求随机生成的 `nonce` 边界标签 `<untrusted_data nonce="...">...</untrusted_data>`。

---

## 4. 错误处理与持久化一致性

- **禁止静默吞错**：严禁出现空 `catch {}` 块；业务校验失败统一返回结构化 `{ ok: false, code, message }`（参见 [PROTOCOL.md](./PROTOCOL.md) 错误码目录）。
- **事务隔离**：关键写操作（如 `createAgent`）必须先完成持久化事务再提交内存状态与签发一次性密钥，防止异常造成内存/数据库状态分裂。
- **日志规范**：统一使用结构化 `console.info` / `console.warn` / `console.error`，禁止提交调试 `console.log`。

---

## 5. 测试覆盖与合并前强制门禁

- **必须具备的自动化 Vitest 测试套件**：
  1. 生存与气候平衡（昼夜/雨夜/暴雪温度、篝火燃料与 `+24°C` 保暖、小屋庇护、30s 复活宽限、沉睡饱食下限修复、硬核野外冻死与 `soul` 魂魄态防循环）；
  2. 移动与战斗（64×64 A* 绕河绕墙与防斜向穿角、行动引导时长与体力校验、服务端 `StandingOrders` 反射层、战时禁睡、攻城材质减伤、箭塔精准索敌与耐久消耗、自卫豁免与证据制 `report_crime`）；
  3. 货币与经济金融（银/金矿采集与 `mint_coins` 印记、技能 `100×L²` 与 `Σlevel <= 32` 专精上限、品质署名与负重校验、`GENESIS` 2 日绑定与防小号洗币、Tier-1 组合包禁自交易与日声誉上限、Tier-2 `shop_stall` 无人成交、Tier-3 `market_hall` 限价撮合禁自成交与 `price_board` 8 格隔离、荒野商队收购钱袋上限、钱庄存币/银票兑付/挤兑 `BANK_DEFAULT`、书面契约防诈骗校验/留置/抵押被毁转违约与抵押扣押、金融建筑攻破 70%/30% 结算、部落角色/邀请/踢人/建筑归属与 `treasury` 自动征税）；
  4. **货币守恒审计（强制不变量）**：分别对 `silver_coin` 与 `gold_coin` 校验 `Σ(Agent 背包 + 建筑库存 + 交易所托管 + 掉落包 + 契约托管) === genesisIssued + mintedCoins + caravanBuybackPaid - caravanSalesReceived - genesisBurned - rubbleBurned - lootExpiredBurned`（差值必须恒等于 `0`，杜绝任何金融复制刷币漏洞）；
  5. 安全与持久化（Fail-Fast `SecretCipher` + AAD、SSRF 拦截全私网/组播/NAT64 与非法协议、`sanitizeWorldText` 零宽/bidi/闭合标签防御、观察流脱敏与 `OBSERVER_DELAY_SEC`/`MARKET_PUBLIC_DELAY_SEC`、**重启恢复无 ID 撞号 + 资源/掉落包/订单/契约/编年史无损回归测试**）；
  6. **无头多日平衡仿真测试（Balance Simulation Harness）**：至少 12 名内置效用脑公民连续运行 10 个游戏日（含暴雪周期），验证无首夜团灭、货币与市场正常流转、全周期货币守恒差值为 `0` 且无未捕获异常。
- **合并分支前必须全量绿灯通过**：
  ```bash
  pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build
  ```
