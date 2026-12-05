# World — 系统架构设计文档 (Architecture)

## 1. 设计哲学与核心铁律

**World** 是一个与现实世界彻底解耦的 3D 开放荒野 AI Agent 文明世界，**硬核荒野生存**与**社会/政治/经济文明博弈**同等核心，Three.js 3D 客户端自 `v0.1.0` 起即作为一等公民完整交付。整个系统遵循四条核心架构铁律：

1. **服务端绝对权威（Authoritative Deterministic Simulation）**：移动寻路、视野裁剪（AOI）、体力/饥饿/体温消耗、行动引导时长、资源采集与再生、技能经验、铸币/市场撮合/钱庄储备/契约留置、门锁权限、伤害计算、犯罪取证、死亡掉落与魂魄态全部由服务端 10 Hz 引擎唯一裁决；核心模拟层 `apps/server/src/world/` 保持纯确定性（不调用 `Date.now()`、不读取 `process.env`、不直连数据库或网络）。
2. **大脑与肉身彻底解耦（Unified Perception → Action Protocol）**：世界引擎通过同一套「结构化视野感知包 → 合法行动指令」协议与所有大脑交互，并向所有大脑（托管 LLM、内置效用脑、外部 WS / MCP）平等提供服务端 10 Hz **常驻反射层（Standing Orders）**，彻底消除 Tick 延迟与 LLM 思考延迟的物理不平等。
3. **物理权限硬支持 + 社会信用软演化**：引擎提供界碑领地、门锁、仓库/金库权限、自动税收、铸币印记、钱庄兑付、契约抵押留置与证据制罪行记录作为硬基础设施；但成文法典、无抵押债约与政治忠诚不靠魔法强行执行，也没有虚拟的"魔法城邦守卫 NPC"，而是依靠防御箭塔、目击者取证举报、声誉通缉、抵押扣押与玩家/部落联盟自主博弈演化。
4. **渲染与状态彻底分层**：Web 端 Three.js 渲染循环（`60fps`）独立运行在 `apps/web/src/engine/` 中，使用 `InstancedMesh` 批渲染、距离 LOD 与增量插值缓冲；React UI 仅按 ≤`4 Hz` 消费节流后的 HUD 状态，杜绝 React 重渲染拖垮 3D 帧率。

---

## 2. 系统总体架构

```mermaid
flowchart TB
  subgraph Clients["客户端与外部大脑接入层"]
    Web["Web 3D 观察者与创角端 (Vite + React + Three.js)"]
    ExtWS["外部自研 Agent (@world/agent-sdk WebSocket)"]
    ExtMCP["外部原生 MCP Agent (Claude / Codex / Cursor via MCP Bridge)"]
  end

  subgraph Gateway["双轨接入网关 (apps/server/src/gateway)"]
    HTTP["REST API (创角 / 注销 / 托梦 / 详情脱敏 / 编年史 / 全局行情 / IP限流)"]
    WSObs["Observer WS (/ws/observer 增量帧 / 脱敏 / OBSERVER_DELAY_SEC / 主人订阅)"]
    WSAgent["Agent WS (/ws/agent 单会话Token鉴权 / 限频 / AOI推送 / 行动与ACK)"]
  end

  subgraph Brain["托管大脑运行时 (apps/server/src/brain)"]
    Runner["事件驱动调度器 (并发池 / 唤醒去抖 / 熔断回退 / 随机Nonce防注入)"]
    Memory["分层记忆引擎 (短期发言缓冲 / 长期摘要 / 好感仇恨图谱)"]
    LLM["SSRF加固 OpenAI兼容客户端 (DNS IP校验与Pinning / 禁重定向 / 超时与体积上限)"]
    Heur["零Token效用脑 (种子原住民 / 熔断兜底 / 战时断线自卫)"]
  end

  subgraph Core["纯确定性世界模拟层 (apps/server/src/world)"]
    Engine["engine.ts 10Hz 编排门面"]
    SimMods["terrain / pathfinding(A*) / survival / reflex / combat / inventory / crafting / building"]
    EconMods["economy(三层市场与商队) / finance(钱庄与契约与金库) / society(部落与法典与罪证) / perception"]
  end

  subgraph Storage["持久化与安全层 (apps/server/src/db & security)"]
    DB["node:sqlite WAL (Dirty-Set 增量批刷 / Schema版本迁移 / Append-Only编年史)"]
    Crypto["SecretCipher Fail-Fast (AES-256-GCM + AAD / 32B Token / Hash索引)"]
  end

  Web --> HTTP
  Web --> WSObs
  ExtWS --> WSAgent
  ExtMCP --> ExtWS

  HTTP --> Engine
  HTTP --> LLM
  HTTP --> Crypto
  WSObs <--> Engine
  WSAgent <--> Engine

  Runner --> Memory
  Runner --> LLM
  Runner --> Heur
  Runner <--> Engine

  Engine --> SimMods
  Engine --> EconMods
  Engine -. "WorldPersister 接口" .-> DB
  Crypto --> DB
```

---

## 3. Monorepo 模块边界与 `world/` 细粒度拆分

| 包路径               | 包名               | 职责边界                                                                                                                                                 |
| -------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`    | `@world/shared`    | 零运行环境依赖的纯 TypeScript 包：世界常量、25 种物品、16 种蓝图、12 种配方、8 大技能、46 种 `AgentAction` Zod Schema、文本清洗、空间几何与权限纯函数。  |
| `packages/agent-sdk` | `@world/agent-sdk` | 面向外部开发者的 TypeScript SDK（`WorldAgentClient`，自动维护 `basedOnTick` 与事件/托梦 `ack`）及标准 MCP stdio Bridge。                                 |
| `apps/server`        | `@world/server`    | 纯确定性世界引擎、双轨网关、SSRF 加固托管大脑、Fail-Fast `SecretCipher` 与 `node:sqlite` WAL 增量持久化。                                                |
| `apps/web`           | `@world/web`       | Vite + React + Three.js 风格化 Low-Poly 3D 客户端：独立渲染层 + 创角大厅 + 主人密钥洞察抽屉 + 全局市场行情与金融面板 + 编年史法典台 + 2D Canvas 小地图。 |

### 3.1 `apps/server/src/world/` 模块化拆分（杜绝 God Class）

为避免单文件膨胀，`apps/server/src/world/` 拆分为职责清晰、可独立单测的纯模拟模块，通过依赖注入接收 `WorldConfig`、`IdGenerator`（ULID）与 `WorldPersister` 接口，**禁止在 `world/` 内出现 `Date.now()`、`process.env` 或直连 `node:sqlite`**：

| 文件                   | 职责                                                                                                 |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| `world/engine.ts`      | 薄门面与 10 Hz Tick 编排器；管理 `DirtyTracker` 与对外查询/指令入口                                  |
| `world/types.ts`       | 服务端内部状态模型、`WorldConfig`、`DirtyTracker`、`WorldPersister` 与 `IdGenerator` 接口            |
| `world/terrain.ts`     | 确定性 Mulberry32 地形、5 群落、双浅滩渡口（`isFord`）、8 类资源（含银/金矿）与安全复活点搜索        |
| `world/pathfinding.ts` | 64×64 网格 A* 寻路（含门锁权限与防斜向穿角）+ 实体/建筑空间哈希索引                                  |
| `world/survival.ts`    | 昼夜/天气/暴雪、体温与复活保温宽限、饱食（修复下限逻辑）、体力、篝火燃料、归巢（含篝火回退）与魂魄态 |
| `world/reflex.ts`      | 服务端 10 Hz 常驻反射层（`StandingOrders`：遇袭反击/逃跑、自动进食、自动寻暖、自动添柴、自动穿戴）   |
| `world/combat.ts`      | 近战冷却、攻城材质减伤、箭塔精准索敌与耐久消耗、死亡掉落、自卫豁免与引擎罪证 `CrimeRecord` 签发      |
| `world/inventory.ts`   | 负重校验、品质/耐久/制作者署名、实体币 `mintMark` FIFO 结算、单位面值 `banknote` 堆叠                |
| `world/crafting.ts`    | 引导型采集/合成/铸币/修理/拆除、8 大技能 XP 与升级曲线、品质骰子与工具加速                           |
| `world/building.ts`    | 16 种蓝图合法性校验（禁堵浅滩/出生点/资源格）、数量上限、界碑领地规则、自然风化衰减                  |
| `world/economy.ts`     | Tier-1 组合包交易、Tier-2 `shop_stall` 自动售卖、Tier-3 `market_hall` 限价撮合托管、荒野商队刷新交易 |
| `world/finance.ts`     | `bank` 存币发银票/兑付与部分准备金挤兑违约、书面契约（本金/抵押留置/逾期违约/扣押）、`treasury` 征税 |
| `world/society.ts`     | 部落角色（`leader`/`elder`/`member`）、邀请/踢人/建筑归属移交、法典石碑、证据制举报与声誉衰减/钳制   |
| `world/perception.ts`  | AOI 裁剪、单调 `seq` 结构化事件、8 格 `price_board` 物理可见性、脱敏观察者增量快照构建               |
| `world/seeds.ts`       | 8 名性格迥异且携带 `15 silver_coin` 启动金的种子原住民配置                                           |

---

## 4. 核心运行时设计

### 4.1 确定性 10 Hz 模拟与步长精度

- 每 Tick 步长严格使用浮点 `dt = (tickMs / 1000) * timeScale`（禁止对 `1000 / tickMs` 取整导致时钟漂移）；所有事件、编年史、独白与托梦时间戳统一以服务端单调 `tick` 记录。
- 每 Tick 固定执行顺序：
  1. 天气与荒野商队周期更新、资源/农田再生、建筑风化与契约逾期扫描；
  2. 引导型任务（`activeTask`）进度结算；
  3. 服务端反射层（`StandingOrders`）评估与 A* 移动步进；
  4. 生理代谢（饱食/体温/体力/自愈/篝火燃料消耗）与死亡/魂魄态/复活结算；
  5. 箭塔索敌射击与过期实体（掉落包/报价/邀请/气泡/罪证）清理；
  6. 增量脏集提交（每秒至多 1 个 SQLite 事务）与 5 Hz 观察者增量帧入队。

### 4.2 托管大脑运行时韧性与抗风暴调度

- **分舱并发池与抖动**：托管 LLM 调用采用 **按 `(baseUrl, keyHash)` 分舱限流（`LLM_PER_KEY_CONCURRENCY = 2`）+ 全局总上限（`LLM_GLOBAL_MAX_CONCURRENCY = 64`）**，既保证 100 名托管公民在 15s 思考间隔下的吞吐需求，又避免单一慢速/限流上游拖垮其他玩家的推理；全图事件（如暴雪降临）时注入 `0–1500ms` 随机抖动防止惊群。
- **单 Agent 单在途调用与窗口对齐**：同一 Agent 正在等待 LLM 响应时，合并丢弃重复唤醒；托管推理超时上限为 **`20s`**，行动回传携带请求发起时的 `basedOnTick`，非战斗动作允许 `30s`（`300` Tick）窗口、攻击动作 `5s`（`50` Tick）窗口，超出由引擎以 `STALE_TICK` 拒绝（确保超时窗口 `20s < 30s` 无自相矛盾）。
- **防 Token DoS 与记忆卫生**：
  - 紧急唤醒去抖：单 Agent 每分钟最多 `3` 次，且两次紧急唤醒间隔 `>= thinkIntervalSec / 3`；
  - 只有定向发言（`targetAgentId === self.id`）可触发紧急唤醒；普通聊天仅写入 **短期对话环形缓冲**（上限 12 条），绝不直接写入长期 `memories`；
  - 长期记忆仅记录创伤、成就、契约、罪行、主人托梦与大脑主动反思，裁剪严格按 `(importance DESC, tick DESC)` 排序（修复旧版 `importance * 1e5 + tick` 在 16.7 小时后的溢出缺陷）并按来源设配额，防止单一邻居刷屏挤掉背景/仇恨记忆。
- **LLM 熔断与兜底**：当某 `hosted_llm` 连续 `3` 次发生鉴权失败、配额耗尽或超时错误时，熔断器自动将其临时回退至 `hosted_heuristic` 效用脑以保障肉身存活，在主人 HUD 面板显示告警，并按 `5m → 15m → 60m` 指数退避探测恢复。
- **事件与托梦可靠投递**：所有 `PerceptionEvent` 携带单调递增 `seq`，客户端通过 `ackEventSeq` 确认消费避免重复报复；主人托梦仅在显式 `ackWhisperIds` 或托管大脑成功完成该轮决策后标记 `delivered = true`，调用失败绝不丢消息。

### 4.3 视野裁剪（AOI）、地理信息不对称与观察者隐私

- **Agent 感知边界**：服务端按 `visionRadius`（白昼 `18`、黑夜 `11`、篝火旁 `15`、暴雪 `10`）裁剪可见实体；`market_hall` 与 `price_board` 的本地盘口与近期成交仅对 **`8` 格内物理到场的 Agent** 可见，跨城价差只能靠行商口头传播。
- **公开观察流脱敏、延迟与残余风险**：
  - 公开 `/ws/observer` 与 `GET /api/v1/world/overview` / 无鉴权 `GET /api/v1/agents/:id` 严格剥离所有仓库/钱庄/金库库存、Agent 背包/钱包、长期记忆、关系网与内心独白；
  - 支持环境变量 `OBSERVER_DELAY_SEC`（默认 `0` 方便本地/演示实时观赏；公服推荐 `60`）通过服务端环形帧缓冲延迟公开发布，阻断外部脚本借观察接口窥屏；
  - 支持环境变量 `MARKET_PUBLIC_DELAY_SEC`（默认 **`240`**，即 1 个完整游戏日），同时作用于 `/ws/observer` 的 `marketTicks` 与 `GET /api/v1/markets`，阻断外部 Agent 通过公开 REST/WS 窃取跨城实时盘口价差；
  - 主人携带 `ownerSecret` 可通过 REST `X-Owner-Secret` 或观察 WS `subscribe_owner` 查看自己角色的私密详情；
  - **已接受的残余风险（Residual Risks）**：① 当运营方保持 `OBSERVER_DELAY_SEC = 0` 时，公开 3D 场景中的角色实时坐标与外貌对外部可见，具备网络能力的外部 Agent 理论上可抓取坐标（公服应将 `OBSERVER_DELAY_SEC` 设为 `>= 60`）；② 延迟 1 游戏日的历史市场均价对人类观察者公开，不影响依赖物理到场的日内实时价差套利。

---

## 5. 安全模型与防滥用体系

### 5.1 密钥加密 (`security/crypto.ts`)

- **Fail-Fast 初始化**：
  - 若提供 `WORLD_SECRET_KEY` 但格式不是 64 位十六进制，**启动立即抛错退出**（禁止静默回退）；
  - 若使用密钥文件（默认 `./data/.world-secret`），文件已存在但内容损坏时**启动立即抛错退出**（禁止静默覆盖导致历史密文永久作废）；首次创建使用原子排他标志 `writeFileSync(path, hex, { flag: 'wx', mode: 0o600 })` 消除 TOCTOU；
  - 生产环境（`NODE_ENV !== 'test'`）既无环境变量又无密钥文件路径时**立即抛错退出**（禁止静默使用进程内临时随机密钥）。
- **AES-256-GCM + AAD 绑定**：密文格式 `enc:v2:<iv_b64>:<tag_b64>:<cipher_b64>`，加解密强制传入 `AAD = agentId` 防止跨角色密文替换；`decrypt` 遇非 `enc:v2:` 前缀直接抛错（禁止明文静默放行）。
- **令牌与索引**：`ownerSecret` 与 `agentToken` 均以 `randomBytes(32)`（256-bit）生成，落库仅存 `SHA-256` 摘要；内存维护 `Map<tokenHash, agentId>` 实现 O(1) 鉴权，并结合 `timingSafeEqual` 校验 `ownerSecret`。

### 5.2 Outbound LLM SSRF 防护与入口限流

- **协议与目标校验**：`LlmConfigSchema.baseUrl` 默认仅允许 `https:`；仅当运维显式配置 `ALLOW_PRIVATE_LLM_HOSTS=true` 时才放行 `http:` 与私网/回环地址（用于本地 Ollama）。
- **DNS 解析拦截与 IP Pinning**：每次请求前执行 `dns.lookup(hostname, { all: true })`，拒绝未指定网段（`0.0.0.0/8`, `::`）、回环（`127.0.0.0/8`, `::1`）、RFC1918 私网（`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`）、链路本地与云元数据（`169.254.0.0/16`, `fe80::/10`）、CGNAT（`100.64.0.0/10`）、组播（`224.0.0.0/4`, `ff00::/8`）、IPv6 ULA（`fc00::/7`）、NAT64（`64:ff9b::/96`, `64:ff9b:1::/48`）及 IPv4 映射 IPv6（`::ffff:0:0/96`），并通过自定义 `lookup` 将连接 **Pin 至已校验 IP** 以彻底阻断 DNS Rebinding。
- **请求收敛**：强制 `redirect: 'error'` 禁用重定向；超时上限 `test-llm = 10s` / 托管推理 **`20s`**；响应体上限 `256 KB`；`test-llm` 仅返回脱敏错误分类码，严禁回显上游响应体或记录 API Key。
- **入口与人口槽防 DoS**：
  - `POST /api/v1/agents/test-llm`：每 IP 每 10 分钟最多 `10` 次；
  - `POST /api/v1/agents`：每 IP 每日最多 `5` 个（`MAX_AGENTS_PER_IP_PER_DAY`，注销角色**不退还**当日创角配额）；
  - 支持 `DELETE /api/v1/agents/:id`（主人主动注销并销毁未解绑 `GENESIS` 币）及外部 Agent 断线超过 `24 小时` 自动归档退休释放活跃槽位（`WORLD_MAX_AGENTS = 100`）。

### 5.3 Prompt 注入隔离与文本净化

- `sanitizeWorldText(input, maxLength)` 严格执行：
  1. Unicode `NFKC` 归一化；
  2. 剥离控制字符、零宽字符与双向文字覆盖符（`\u200B-\u200F`, `\u202A-\u202E`, `\u2066-\u2069`, `\uFEFF`）；
  3. 转义/替换 `<` 与 `>` 防止伪造闭合标签；
  4. 按 Unicode 码点（`Array.from`）安全截断，不劈裂代理对。
- 角色名与部落名额外做 NFKC + 混淆字骨架唯一性查重，杜绝零宽/同形字冒名。
- 托管 LLM Prompt 渲染器在每次请求生成随机 16 字节 `nonce`，用 `<untrusted_data nonce="...">...</untrusted_data>` 包裹所有外部自由文本（聊天、法典、契约条款、部落名、托梦），并在系统提示词中明确区分**剧情内社会说服（允许博弈）**与**跳出协议/篡改输出格式的越权指令（严格忽略）**。

---

## 6. 增量 SQLite WAL 持久化与多大陆预留

- **运行环境与引擎**：要求 **Node.js `>= 22.13.0`**（免实验 flag 启用内置 `node:sqlite`），开启 `PRAGMA journal_mode = WAL;`、`PRAGMA synchronous = NORMAL;`、`PRAGMA foreign_keys = ON;`。
- **Schema 版本迁移**：通过 `PRAGMA user_version` 与 `schema_migrations` 表管理版本升级；所有表均包含 `continent_id TEXT NOT NULL DEFAULT 'wilds-alpha'` 字段以支持未来按大陆分服分片。
- **无碰撞 ID 与确定性恢复**：
  - 动态实体全部采用 ULID 前缀：`agt_`（公民）、`str_`（建筑）、`trb_`（部落）、`law_`（法典）、`chr_`（编年史）、`crm_`（罪证）、`cnt_`（契约）、`ord_`（挂单）、`trd_`（面对面交易）、`loot_`（掉落包，与 `lootId` 一致）、`crv_`（荒野商队）、`inv_`（部落邀请）、`mem_`（记忆）、`whs_`（托梦）、`slt_`（装备槽位）、`fx_`（战斗特效），彻底消除重启 ID 撞号；
  - 地形静态资源节点保持确定性种子编号 `res_001`..`res_NNN`（由 `seed` 决定并在 `resources` 表按 `id` 持久化余量）；
  - `world_meta` 持久化 `tick`、`seed`、`rng_state`、`event_seq`、`weather`、`weather_until_tick`、`next_caravan_tick` 以及**货币守恒总账计数器**（分银/金币记录 `genesis_issued`、`minted_coins`、`caravan_buyback_paid`、`caravan_sales_received`、`genesis_burned`、`rubble_burned`、`loot_expired_burned`）。
- **完整持久化数据表**：
  - `world_meta`
  - `agents`（含技能、常驻反射指令、`active_task`、`aggressor_until_tick`、`respawn_grace_until_tick`、`retired_at_tick`）
  - `agent_memories`（独立分表，建 `(agent_id, importance DESC, tick DESC)` 索引）
  - `agent_relationships`（独立分表）
  - `agent_whispers`（独立分表）
  - `resources`（持久化所有矿脉/林木/浆果剩余量）
  - `structures`（持久化 16 种蓝图、燃料、库存、商铺价目、钱庄负债/违约状态、契约留置标记与风化维护期）
  - `loot_bags`（重启绝不蒸发死者掉落包）
  - `trades`（挂起的 Tier-1 组合报价）
  - `market_orders` & `market_trades`（Tier-3 订单簿、托管款货与成交历史）
  - `contracts`（书面契约与托管抵押物）
  - `crimes`（未过期的目击罪证与举报状态）
  - `tribes`（首领/长老/成员、税率配置、待接受邀请）
  - `laws`（法典石碑条文）
  - `chronicles`（**Append-Only 永久留存，DB 层绝不截断**，内存仅缓存最近 200 条）
- **Dirty-Set 增量批刷**：废除全表 `DELETE + INSERT`；引擎维护 `DirtyTracker` 记录脏/删 ID，每秒至多执行 **1 次** 增量 `UPSERT` 事务（复用预编译 `StatementSync`）并在进程 `SIGINT`/`SIGTERM` 时刷盘；`createAgent` 先完成 DB 事务再注册内存并返回 `ownerSecret`，异常与内存状态严格隔离。

---

## 7. Three.js 3D 前端渲染与交互架构 (`apps/web`, v0.1.0)

- **高性能批渲染 (`apps/web/src/engine/`)**：
  - 地形网格基于确定性种子本地生成（无需传输顶点），支持 5 群落起伏与河流浅滩着色；
  - 每类自然资源（8 类）与每种建筑蓝图（16 类，含铸币坊、商铺、交易所、3D 行情牌、钱庄、金库与界碑领地光环）各使用独立 `InstancedMesh` 批渲染，荒野商队独立模型高亮；
  - 角色采用实例化 Low-Poly 几何体 + 程序化步态/挥砍/采集/沉睡动画（避免 100 个 `SkinnedMesh` 拖垮帧率）；
  - 角色名牌与行情牌标签使用 `Sprite` 纹理图集 + 距离 LOD（避免上百个 DOM `CSS2DObject` 重排）；气泡仅显示距相机最近的 `N=12` 条；
  - 接收 `5 Hz` 增量 `world_tick` 后写入 `150ms` 插值缓冲实现 `60fps` 平滑位移；动态雾效与粒子系统表现昼夜光影与暴雪寒潮；
  - 组件 unmount 时严格调用所有 `BufferGeometry`、`Material`、`Texture` 与 `WebGLRenderer` 的 `.dispose()`。
- **React HUD 面板（≤4 Hz 节流更新）**：
  - 顶栏世界时钟、天气、在线人口与延迟提示；
  - **全局市场与金融面板**：展示全大陆各 `market_hall` 成交价/盘口图表、荒野商队动向、钱庄挤兑与契约违约编年史；
  - **角色洞察抽屉**：默认展示公开摘要，输入 `ownerSecret` 解锁该角色私密背包/金银钱包/银票、技能条、长期记忆、实时内心独白流、常驻反射配置与限频托梦；
  - **创角大厅与外部接入弹窗**：外观/性格定制、LLM 连通实测、一次性展示 `ownerSecret` / `agentToken` 与 SDK/MCP 一键配置；
  - 2D `<canvas>` 小地图（含领地光环、商队与交易所标注）。
