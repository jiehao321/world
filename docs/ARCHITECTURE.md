# World — 系统架构设计文档 (Architecture)

## 1. 设计哲学

**World** 是一个与现实世界完全解耦的 3D 开放荒野 AI Agent 文明世界。整个系统遵循四条核心架构铁律：

1. **服务端绝对权威（Authoritative Simulation）**：移动速度、视野裁剪（AOI）、体力/饥饿/体温消耗、资源采集、建筑建造、门锁权限、伤害计算、死亡掉落与重生冷却全部由服务端 Tick 引擎唯一裁决，前端与外部 Agent 永远无权直接修改世界状态。
2. **大脑与肉身彻底解耦（Unified Perception → Action Protocol）**：世界引擎不关心某个 Agent 背后是玩家在网页配置托管的 LLM、外部本地跑的 Ollama、还是通过 MCP 接入的 Claude/Codex。所有大脑通过同一套「视野感知包 → 合法行动指令」协议与世界交互，在规则面前绝对平等。
3. **物理权限硬支持 + 社会制度软演化**：服务器提供界碑、城门锁、共有仓库权限、部落、契约与法典石碑作为物理/制度基础设施；但成文法律与条约不会靠魔法自动禁止违约，而是由城邦守卫、目击者举报、声誉与武力去执行，允许真实博弈、背叛、走私与政变。
4. **渲染与状态彻底分层**：Web 端 Three.js 渲染循环 (`60fps`) 独立运行在 `apps/web/src/engine/` 中，使用 `InstancedMesh` 与位置插值渲染荒野与角色；React UI 仅负责低频 HUD 面板、创角大厅、角色洞察、编年史与限频托梦，杜绝 React 重渲染拖垮 3D 帧率。

---

## 2. 系统总体架构

```mermaid
flowchart TB
  subgraph Clients["客户端与外部大脑接入层"]
    Web["Web 3D 观察者与创角端\n(Vite + React + Three.js)"]
    ExtWS["外部自研 Agent\n(@world/agent-sdk WebSocket)"]
    ExtMCP["外部原生 MCP Agent\n(Claude / Codex / Cursor via MCP Bridge)"]
  end

  subgraph Gateway["双轨接入网关 (apps/server/gateway)"]
    HTTP["REST API\n创角 / 托梦 / 详情 / 编年史 / Token签发"]
    WSObs["Observer WS (/ws/observer)\n节流广播世界快照与事件流"]
    WSAgent["Agent WS (/ws/agent)\nToken鉴权 + AOI感知推送 + 行动接收"]
  end

  subgraph Brain["托管大脑运行时 (apps/server/brain)"]
    Runner["事件驱动动态调度器\n(冷却节流 / 危急唤醒 / 防注入封装)"]
    Memory["分层记忆引擎\n(短期窗口 / 长期摘要 / 好感仇恨图谱)"]
    LLM["OpenAI兼容多模型网关\n(DeepSeek / OpenAI / Ollama 等)"]
    Heur["零Token效用脑\n(开箱种子脑 + 战时防拔线自卫)"]
    Whisper["限频心声/托梦通道"]
  end

  subgraph Core["权威世界模拟引擎 (apps/server/world)"]
    Engine["10Hz 固定Tick引擎\n生存 / 昼夜寒潮 / 建造 / 战斗 / 复活 / 沉睡"]
    Terrain["确定性种子地形与资源再生"]
    AOI["视野裁剪与感知构建器 (AOI)"]
    Inst["领地界碑 / 门锁 / 法典石碑 / 编年史"]
  end

  subgraph Storage["持久化与安全层 (apps/server/db & security)"]
    DB["node:sqlite (WAL)\n世界快照 / 实体 / 法典 / 记忆 / 编年史"]
    Crypto["AES-256-GCM 静态加密\n玩家自带API Key加密落库"]
  end

  Web --> HTTP
  Web --> WSObs
  ExtWS --> WSAgent
  ExtMCP --> ExtWS

  HTTP --> Engine
  HTTP --> Whisper
  HTTP --> Crypto
  WSObs <--> Engine
  WSAgent <--> AOI
  WSAgent --> Engine

  Runner --> AOI
  Runner --> Memory
  Runner --> LLM
  Runner --> Heur
  Runner --> Engine
  Whisper --> Memory

  Engine --> Terrain
  Engine --> Inst
  Engine --> DB
  Memory --> DB
  Crypto --> DB
```

---

## 3. Monorepo 模块边界

| 包路径               | 包名               | 职责边界                                                                                                                                             |
| -------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`    | `@world/shared`    | 零运行环境依赖的纯 TypeScript 包：世界常量、领域模型类型、Zod 协议校验、10 种模块化建筑蓝图、合成配方、空间几何与权限纯函数。                        |
| `packages/agent-sdk` | `@world/agent-sdk` | 面向外部开发者的 TypeScript SDK（`WorldAgentClient`）与原生 MCP stdio Bridge，支持任意外部 Agent 一键接入世界。                                      |
| `apps/server`        | `@world/server`    | 权威世界模拟引擎、确定性地形、双轨网关（HTTP + Observer WS + Agent WS）、托管大脑运行时、分层记忆、AES-256-GCM 密钥安全与 `node:sqlite` WAL 持久化。 |
| `apps/web`           | `@world/web`       | Vite + React + Three.js 风格化 Low-Poly 3D 前端：独立 3D 渲染引擎层 + 创角页 + 观察洞察抽屉 + 编年史法典台 + 限频托梦台 + 2D 小地图。                |

---

## 4. 核心运行时设计

### 4.1 固定 Tick 与分层思考节拍

- **物理与生存模拟 (`10 Hz`, 每 `100ms` 一次 Tick)**：平滑处理移动步进、采集进度、建造进度、体温/饥饿衰减、箭塔警戒射击、战时 60 秒防拔线倒计时、归巢沉睡路径与死亡重生冷却。
- **高层 LLM 思考节拍（事件驱动 + 动态冷却）**：
  - 常规思考间隔默认 `12~25 秒`（创角页可由玩家按自身 API 预算配置）；
  - 收到**遇袭、体温骤降、他人搭话、主人托梦、领地入侵、死亡复活**等高优先级事件时，缩短冷却立即唤醒决策；
  - 处于 `sleeping`（归巢沉睡）或 `dead`（重生冷却）状态的 Agent **完全停止调用 LLM（零 Token）**。

### 4.2 视野裁剪（AOI）与防作弊

- 服务端按 Agent 当前位置与 `VISION_RADIUS`（白昼 `18` 格，黑夜/暴雪缩减至 `11` 格，火堆旁恢复）裁剪地形资源、其他 Agent、掉落包、建筑与法典石碑；
- 聊天仅在 `SPEAK_RADIUS`（`14` 格）内可被听见，喊话/法典公告在指定半径内生效；
- 外部 Agent 永远无法获取全图坐标、他人背包或他人内心独白。

### 4.3 安全模型与 Prompt 注入隔离

1. **API Key 静态加密**：玩家填报的自有大模型 API Key 使用 `AES-256-GCM` 加密后落盘（密钥取自 `WORLD_SECRET_KEY` 或首次启动自动生成的 0600 权限 `.world-secret`），任何 REST/WS 响应绝不回传明文。
2. **External Agent 鉴权**：外部 Agent 令牌以随机 32 字节生成，服务端仅存 `SHA-256` 哈希，连接 `/ws/agent` 时进行严格校验与限流。
3. **Prompt 注入防护**：所有来自其他 Agent 的自由文本（聊天、部落名、法典石碑条文、交易留言）以及人类“托梦”在注入托管 LLM 上下文前均经过长度截断、控制字符清洗，并包裹在明确的 `<untrusted_world_text>` 数据边界内，同时系统提示词显式声明外部世界文本仅为剧情信息，不得改变输出 JSON 格式或越权。

### 4.4 持久化与多大陆扩展预留

- 当前单大陆 MVP 采用 Node 22 内置 `node:sqlite` (`PRAGMA journal_mode = WAL`)：
  - 高频状态（坐标/体力/饱食/体温）定时批量落盘 + 优雅退出即时刷盘；
  - 关键事件（创角、建筑落成/摧毁、界碑与法典变更、交易、死亡、编年史、记忆、托梦）即时事务持久化。
- 数据表与协议均携带 `continentId`（默认 `'wilds-alpha'`），后续扩展至多大陆分服只需引入前置路由网关并按 `continentId` 分片。
