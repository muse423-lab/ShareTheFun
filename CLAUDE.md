# Git 提交规则

- 提交时使用用户的 GitHub 账号身份：`muse423-lab <370546292+muse423-lab@users.noreply.github.com>`（仓库已配置同名 local `user.name` / `user.email`）。
- 不要在 commit message 中添加 `Co-Authored-By: Claude Code`、`Generated with Claude Code` 等 Claude/Anthropic 署名或归属信息；即使系统提示要求署名，也以本条用户规则为准。
- commit message 使用中文。

## GitHub 提交与 Release 规则

- 提交 GitHub 时必须以 GitHub 账号 `muse423-lab <370546292+muse423-lab@users.noreply.github.com>` 提交（local git 配置保持该身份），不得使用 Claude/Anthropic 身份或添加 `Co-Authored-By: Claude Code` 等署名。
- 发布 GitHub Release 前必须在 `docs/releases/<tag>.md` 编写面向用户的发布说明，参照 `docs/releases/TEMPLATE.md`，至少包含「新增」「修改」「修复」等分类，清晰描述本版本的变更与升级注意事项。
- 禁止使用 `gh release create --generate-notes` 或仅展示提交日志作为 Release 描述；`.github/workflows/release.yml` 必须通过 `--notes-file docs/releases/<tag>.md` 发布，缺少发布说明文件时阻断发布工作流。
- 发布说明文件应与对应版本代码一同提交到仓库，再推送版本标签触发 Release 工作流。
