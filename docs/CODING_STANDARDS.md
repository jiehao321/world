# World — 代码与工程规范 (Coding Standards)

## 1. TypeScript 严格规范

- 全面开启 `strict: true`、`noUncheckedIndexedAccess: true`、`noImplicitOverride: true`。
- **禁止使用 `any`**（ESLint 设为 `error`）；外部不可信输入统一用 `unknown` + Zod Schema 解析。
- 类型导入统一使用内联 `import { type Foo } from '...'`，确保编译零副作用。
- 跨包共享数据结构必须定义在 `@world/shared`，禁止在 `server`、`web`、`agent-sdk` 中重复拷贝字段定义。

## 2. 分层与模块边界

- **服务端 (`apps/server`)**：
  - `world/` 仅包含确定性游戏模拟与规则裁决，严禁直接依赖 Express/HTTP、WebSocket 或外部 LLM SDK。
  - `brain/` 仅通过统一 `Perception` 与 `AgentAction` 与 `world/` 交互，和外部接入 Agent 保持同等权限。
  - `gateway/` 仅做协议校验、鉴权、限流与转发，禁止把游戏规则散落在 HTTP/WS 路由中。
- **前端 (`apps/web`)**：
  - `engine/` 封装全部 Three.js 场景、几何体、材质、相机与 `requestAnimationFrame` 循环，禁止反向导入 React 组件。
  - `components/` 仅消费节流后的 HUD 状态，不持有 Three.js 内部可变对象引用。
  - 所有 Three.js 几何体、材质与渲染器在 unmount 时必须正确 `.dispose()` 防止显存泄漏。

## 3. 安全与防注入铁律

- 严禁将玩家 API Key、外部 Agent 原始 Token 写入日志或任何 HTTP/WS 返回体。
- API Key 落盘必须经由 `security/crypto.ts` 的 `AES-256-GCM` 封装；Agent Token 落盘必须保存 `SHA-256` 摘要。
- 所有自由输入文本（聊天、法典、部落名、托梦）必须执行字符长度上限校验、控制字符剥离与 LLM 上下文隔离标记。

## 4. 错误处理与日志

- 禁止静默吞错（空 `catch {}`）；关键链路必须返回结构化错误码 `{ ok: false, code, message }`。
- 业务代码尽量使用结构化日志（`console.info` / `console.warn` / `console.error`），禁止提交遗留调试 `console.log`。

## 5. 测试与提交前门禁

- 核心世界规则（生存、寒潮、建造、门锁、战斗复活、防拔线沉睡、AOI 裁剪、加密与协议校验）必须具备自动化 Vitest 测试覆盖。
- 合并分支前必须全量通过：
  ```bash
  pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build
  ```
