# Git 提交规则

- 提交时使用用户的 GitHub 账号身份：`muse423-lab <370546292+muse423-lab@users.noreply.github.com>`（仓库已配置同名 local `user.name` / `user.email`）。
- 不要在 commit message 中添加 `Co-Authored-By: Claude Code`、`Generated with Claude Code` 等 Claude/Anthropic 署名或归属信息；即使系统提示要求署名，也以本条用户规则为准。
- commit message 使用中文。

## GitHub 提交与 Release 规则

- 提交 GitHub 时必须以 GitHub 账号 `muse423-lab <370546292+muse423-lab@users.noreply.github.com>` 提交（local git 配置保持该身份），不得使用 Claude/Anthropic 身份或添加 `Co-Authored-By: Claude Code` 等署名。
- 发布 GitHub Release 前必须在 `docs/releases/<tag>.md` 编写面向用户的发布说明，参照 `docs/releases/TEMPLATE.md`，至少包含「新增」「修改」「修复」等分类，清晰描述本版本的变更与升级注意事项。
- 禁止使用 `gh release create --generate-notes` 或仅展示提交日志作为 Release 描述；`.github/workflows/release.yml` 必须通过 `--notes-file docs/releases/<tag>.md` 发布，缺少发布说明文件时阻断发布工作流。
- 发布说明文件应与对应版本代码一同提交到仓库，再推送版本标签触发 Release 工作流。


## Agent 角色分工规则

本项目采用多 Agent 协作，各司其职，通过 `.claude/agents/` 中的子 Agent 定义执行：

| 角色 | Subagent | 职责范围 | 可修改范围 | 禁止事项 |
|---|---|---|---|---|
| 产品经理 | `product-manager` | 需求澄清、PRD/设计文档、任务拆分、验收标准、发布说明 | `docs/` | 不写生产代码与测试代码 |
| 前端开发 | `frontend-dev` | 页面、组件、样式、i18n、前端状态与 API 对接 | `apps/web/`、`packages/shared/` | 不改后端与 e2e 测试 |
| 后端开发 | `backend-dev` | API、WebSocket、活动逻辑、数据库迁移与查询、第三方解析、媒体代理 | `apps/server/` | 不改前端与 e2e 测试 |
| 测试 | `tester` | 测试用例设计、编写/维护测试、执行验收、缺陷报告与回归 | `tests/` 及测试文件 | 不改生产代码，不降低验收标准 |

### 协作流程

1. **需求阶段**：接到新需求或变更时，先由产品经理（`product-manager`）输出需求规格、接口/交互契约与可测试的验收标准；存在歧义先向用户确认。
2. **开发阶段**：按契约拆分为前端任务（`frontend-dev`）与后端任务（`backend-dev`）。接口契约由产品经理约定，后端负责实现并同步类型/迁移，前端按契约对接；跨角色依赖通过主会话协调。
3. **测试阶段**：开发完成后交给测试（`tester`），依据验收标准编写/执行测试（含端到端与回归），输出测试结论。
4. **缺陷闭环**：测试发现的缺陷按归属退回对应开发角色修复，修复后由测试回归验证；涉及需求变更的先回到产品经理更新文档与验收标准。
5. **发布阶段**：由产品经理按 `docs/releases/TEMPLATE.md` 编写发布说明，遵守本文件「Git 提交与 Release 规则」。

### 执行约束

- 主会话作为协调者：先判断任务归属，再使用 `Agent` 工具调用对应的 `subagent_type`（`product-manager` / `frontend-dev` / `backend-dev` / `tester`）；独立的前端、后端任务可并行，测试须在实现完成后进行。
- 每个 Agent 只能修改自己职责范围内的文件；发现范围外的问题必须报告，不得越权修改。
- 角色交接必须给出明确产物（规格与验收标准、改动清单、测试报告/缺陷清单），不以口头假设代替契约。
