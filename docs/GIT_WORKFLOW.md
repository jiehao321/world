# World — Git 分支管理与提交规范 (Git Workflow)

## 1. 分支模型

本项目采用清晰的 **主干保护 + 集成开发 + 特性分支** 模型：

| 分支模式        | 用途                         | 生命周期与合并规则                                                                         |
| --------------- | ---------------------------- | ------------------------------------------------------------------------------------------ |
| `main`          | 稳定发布主干                 | 仅接受来自 `develop` 或 `hotfix/*` 的已全量验证合并，每次发布打语义化标签（如 `v0.1.0`）。 |
| `develop`       | 日常集成分支                 | 所有特性/重构/基础设施分支的合入目标，保持持续可构建、可测试绿灯。                         |
| `feat/<scope>`  | 新功能模块开发               | 从 `develop` 切出，通过完整门禁后以 `--no-ff` 合回 `develop`。                             |
| `fix/<scope>`   | Bug 修复                     | 从 `develop` 切出，附回归测试后合回 `develop`。                                            |
| `chore/<scope>` | 架构文档、工程配置、发布准备 | 从 `develop` 切出，验证通过后合回 `develop`。                                              |
| `docs/<scope>`  | 纯文档修订                   | 从 `develop` 切出并合回。                                                                  |

## 2. Conventional Commits 规范

所有提交信息遵循 `<type>(<scope>): <imperative summary>` 格式：

- `feat`: 新功能（如 `feat(world-engine): implement hypothermia and blizzard cycle`）
- `fix`: 缺陷修复（如 `fix(ws): preserve 60s combat lock on disconnect`）
- `docs`: 文档更新（如 `docs(arch): add system architecture and protocol spec`）
- `chore`: 工程配置、依赖、发布（如 `chore(infra): configure pnpm monorepo and eslint`）
- `refactor`: 重构（不改变外部行为）
- `test`: 补充或修正自动化测试

## 3. 本项目首期发布分支路线

1. `chore/infra-architecture-docs` → `develop`
2. `feat/shared-protocol` → `develop`
3. `feat/world-engine` → `develop`
4. `feat/agent-runtime-sdk` → `develop`
5. `feat/3d-web-client` → `develop`
6. `chore/e2e-verification-release` → `develop` → `main` (`v0.1.0`)
