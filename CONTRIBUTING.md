# Contributing to World

欢迎参与 **World — 3D Agent 荒野文明世界** 的开发！

## 快速开始

1. 确保本地具备 `Node.js >= 22` 和 `pnpm >= 10`。
2. 安装依赖：
   ```bash
   pnpm install
   ```
3. 启动本地开发（后端 `:8787` + 前端 `:5173`）：
   ```bash
   pnpm dev
   ```

## 开发前必读

- 系统架构：[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)
- 通信与接入协议：[docs/PROTOCOL.md](./docs/PROTOCOL.md)
- 玩法与数值手册：[docs/GAME_DESIGN.md](./docs/GAME_DESIGN.md)
- 代码规范：[docs/CODING_STANDARDS.md](./docs/CODING_STANDARDS.md)
- Git 分支与提交规范：[docs/GIT_WORKFLOW.md](./docs/GIT_WORKFLOW.md)

## 提交前验证门禁

请确保以下全量检查通过后再合并分支或提 PR：

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```
