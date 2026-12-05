# World — Git 分支管理与提交规范 (Git Workflow)

## 1. 分支模型

本项目采用 **主干保护 + 集成开发 + 特性分支** 模型：

| 分支模式        | 用途                         | 生命周期与合并规则                                                                         |
| --------------- | ---------------------------- | ------------------------------------------------------------------------------------------ |
| `main`          | 稳定发布主干                 | 仅接受来自 `develop` 或 `hotfix/*` 的已全量验证合并，每次发布打语义化标签（如 `v0.1.0`）。 |
| `develop`       | 日常集成分支                 | 所有特性/重构/基础设施分支的合入目标，保持持续可构建、可测试绿灯。                         |
| `feat/<scope>`  | 新功能模块开发               | 从 `develop` 切出，小步原子提交，通过完整门禁后以 `--no-ff` 合回 `develop`。               |
| `fix/<scope>`   | 缺陷与安全修复               | 从 `develop` 切出，必须附带对应回归测试后合回 `develop`。                                  |
| `chore/<scope>` | 架构文档、工程配置、发布准备 | 从 `develop` 切出，验证通过后合回 `develop`。                                              |
| `docs/<scope>`  | 纯文档修订                   | 从 `develop` 切出并合回。                                                                  |

---

## 2. 小步提交与 Conventional Commits 规范

- 每个逻辑子任务完成后立即小步提交，避免大量核心实现长期处于 untracked 状态跨阶段堆积。
- 所有提交信息严格遵循 `<type>(<scope>): <imperative summary>` 格式：
  - `feat`: 新功能（如 `feat(economy): implement three-tier marketplace and specie coinage`）
  - `fix`: 缺陷与安全修复（如 `fix(survival): prevent offline death loop with soul state`）
  - `docs`: 文档更新（如 `docs(arch): integrate banking, contracts and security fixes`）
  - `chore`: 工程配置、依赖、发布（如 `chore(infra): require node >=22.13 and typecheck tests`）
  - `refactor`: 重构（如 `refactor(world): split monolithic engine into pure simulation modules`）
  - `test`: 补充或修正自动化测试与仿真回归

---

## 3. 强制 CI 与合并前门禁

所有合入 `develop` 与 `main` 的分支必须在本地及 `.github/workflows/ci.yml` 中全量通过以下 5 项强制检查：

1. **格式检查**：`pnpm format:check`
2. **代码静态检查**：`pnpm lint`（禁止 `any`、空 `catch`、`console.log`）
3. **全量类型检查**：`pnpm typecheck`（覆盖全部包与 `*.test.ts` 测试文件）
4. **全量自动化测试与仿真回归**：`pnpm test`（含单元测试、安全/SSRF/加密测试、**货币守恒不变量审计**、重启无损与防 ID 撞号回归测试、以及多日平衡仿真测试）
5. **全栈生产构建**：`pnpm build`（`@world/shared`、`@world/agent-sdk`、`@world/server`、`@world/web` Three.js 生产包）

---

## 4. 首期发布分支路线 (`v0.1.0`)

> 说明：初版 Step 1（`chore/infra-architecture-docs`）与 Step 2（`feat/shared-protocol`）已合入 `develop`；v2 深度架构升级在 `develop` 之上通过新特性/重构分支小步推进，旧 `feat/world-engine` 中未跟踪的单体 `engine.ts` 废弃重写，并将 Step 3 拆分为 3a / 3b / 3c 三个可独立验收的阶段以严格控制范围膨胀。

1. `docs/v2-architecture-spec` → `develop`（v2 全套设计文档定稿与交叉复审闭环 + Node `>=22.13.0`/测试类型检查/CI 基础设施校准）
2. `refactor/shared-protocol-v2` → `develop`（升级 `@world/shared` 至 25 物品、16 蓝图、12 配方、8 技能、46 行动 Zod Schema、强化文本净化与权限纯函数）
3. **Step 3a** `feat/world-engine-core` → `develop`（15 模块纯确定性骨架、64×64 A* 寻路、平衡生存与魂魄态、10 Hz 反射层、战斗/证据制犯罪/箭塔、部落治理、Dirty-Set WAL 持久化与 Fail-Fast 加密 + 重启回归 & 10 日生存仿真门禁）
4. **Step 3b** `feat/world-engine-economy` → `develop`（8 技能 `100×L²` 与 `Σ<=32`、品质耐久负重、银/金矿与铸币坊、三层物理市场、8 格 `price_board`、荒野商队含收购预算上限 + 货币守恒审计）
5. **Step 3c** `feat/world-engine-finance` → `develop`（钱庄存币/银票/部分准备金挤兑、书面契约与防诈骗/抵押扣押/攻毁结算、部落金库自动征税 + 全经济货币守恒与 10 日仿真门禁）
6. **Step 4** `feat/agent-runtime-sdk` → `develop`（SSRF 加固 LLM 客户端、分舱并发池/去抖/熔断/Nonce 防注入托管大脑、双轨脱敏延迟网关含 `OBSERVER_DELAY_SEC` & `MARKET_PUBLIC_DELAY_SEC`、IP 限流、TypeScript SDK 与 MCP Bridge）
7. **Step 5** `feat/3d-web-client` → `develop`（Three.js Low-Poly 3D 批渲染客户端、16 种建筑与商队渲染、全局市场金融面板、主人密钥私密洞察抽屉、创角大厅与 2D 小地图）
8. **Step 6** `chore/e2e-verification-release` → `develop` → `main`（全链路端到端验证、打标 `v0.1.0` 并推送 GitHub）
