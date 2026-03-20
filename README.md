# coco

让 Claude Code 把有边界的任务委派给 Codex，使用原生 Agent 卡片 UI，支持持久化、可观测、可恢复。

## 一键安装

> **面向 Claude Code / coding agent：** 读完本节即可完成安装，无需阅读其他文件。

### 前置条件

```bash
node --version    # >= 22.5
tmux -V           # 必须安装
npm install -g acpx   # Codex CLI wrapper
```

macOS 缺 tmux：`brew install tmux`；Linux：`apt install tmux`。

### 安装

```bash
# 克隆、构建、安装 — 三步合一
git clone https://github.com/ChaNg1o1/coco.git && cd coco
npm install && npm run build
node skills/coco/scripts/install.mjs --force --project-root /absolute/path/to/target-repo
```

安装器会写入以下文件（全部幂等，`--force` 覆盖已有）：

| 位置 | 内容 |
|---|---|
| `~/.claude/agents/codex-*.md` | 4 个 Codex agent 类型定义 |
| `~/.claude/bin/cco` | CLI wrapper（19 个子命令） |
| `~/.claude/hooks/cco-allow.sh` | subagent Bash 自动授权 hook |
| `~/.claude/settings.json` | hook 注册（非破坏性合并） |
| `~/.claude/skills/coco/` | skill 文档 |
| `<project>/.claude/role-routing.json` | 混合团队角色路由 |
| `<project>/.claude/CLAUDE.md` | agent routing 指令 |
| `<project>/.claude/settings.local.json` | cco Bash 权限 |

安装完成后**重启 Claude Code**，Codex agent 类型立即可用。

### 验证

```bash
~/.claude/bin/cco 2>&1 | head -1          # CLI 正常
ls ~/.claude/agents/codex-*.md             # 4 个 agent 定义
ls ~/.claude/hooks/cco-allow.sh            # hook 存在
```

测试：对 Claude Code 说 "Use Codex to review src/cli.ts" → 应出现 cyan 色 Codex-Reviewer 卡片。

### 卸载

```bash
node skills/coco/scripts/uninstall.mjs --project-root /absolute/path/to/target-repo
```

---

## 它做了什么

```text
Claude Code
  → 内置 Agent tool (Codex / Codex-Implementer / Codex-Reviewer / Codex-Investigator)
  → 原生 Agent 卡片 UI（颜色、状态、折叠）
  → Claude 子进程
    → cco CLI (Bash)         ← 零 MCP 依赖
      → AgentFacade
        → CodexOrchestratorService
          → tmux + Codex worker
```

**MCP 不是必须的。** 主要 dispatch 链路完全通过 `cco` CLI + 内置 Agent tool 实现。MCP server 仅用于高级团队协调场景。

## Agent 类型

| 名称 | `subagent_type` | 颜色 | 用途 |
|---|---|---|---|
| **Codex** | `codex-worker` | blue | 任何 Codex 委派任务 |
| **Codex-Implementer** | `codex-implementer` | green | 代码修改、bug 修复 |
| **Codex-Reviewer** | `codex-reviewer` | cyan | 代码审查、审计 |
| **Codex-Investigator** | `codex-investigator` | yellow | 根因分析、探索 |

## CLI (`cco`)

`cco` 直接调用 `AgentFacade`，无 MCP / JSON-RPC 开销。

### Agent 生命周期

```bash
cco dispatch          # stdin JSON → 启动 agent
cco wait              # --agent-id --cwd → 等待完成
cco status            # --agent-id --cwd → 查看状态
cco result            # --agent-id --cwd → 获取结果/handoff
cco close             # --agent-id --cwd → 关闭 agent
cco events            # --agent-id --cwd → 读取事件流
cco reconcile         # --task-id --cwd → 协调任务状态
```

### 团队协作

```bash
cco team-context      # --team-name --cwd → 读取团队状态
cco mailbox           # --team-name --cwd → 读取邮箱
cco mailbox-digest    # --team-name --cwd → 邮箱摘要
cco send-message      # stdin JSON → 发送消息
```

### 任务管理

```bash
cco get-task          # --task-id --cwd
cco get-handoff       # --task-id --cwd
cco list-tasks        # --cwd
cco cancel            # --task-id --cwd
```

### 基础设施

```bash
cco route             # --role-key --cwd → 查询角色路由
cco publish-context   # stdin JSON → 发布共享上下文
cco get-context       # --cwd
cco kill-pane         # --task-id --cwd
cco list-tmux         # --cwd
```

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `CCO_TMUX_MODE` | `auto` | `auto` / `split` / `none` — worker 进程启动方式 |
| `CCO_TMUX_SPLIT_DIRECTION` | `right` | split 模式方向：`right` / `below` |
| `CCO_TMUX_SPLIT_PERCENT` | - | pane 大小百分比 (1-99) |
| `CCO_ACPX_BIN` | - | 覆盖 acpx 二进制路径 |

禁用 tmux：`export CCO_TMUX_MODE=none` 或写入 `.claude/settings.json` 的 `env` 字段。

## MCP Server（可选）

仅在需要高级团队协调时启用。合并到目标项目的 `.mcp.json`：

```json
{
  "mcpServers": {
    "coco": {
      "command": "node",
      "args": ["/absolute/path/to/coco/dist/index.js"]
    }
  }
}
```

## 开发

```bash
npm run build          # TypeScript → dist/
npm test               # 全部测试
npm run benchmark      # 性能基准
npm run dev            # tsx 开发模式
```

## 故障排查

| 问题 | 解决 |
|---|---|
| subagent 中 Bash 权限被拒绝 | 检查 `~/.claude/hooks/cco-allow.sh` 存在且已注册，或 `--force` 重装 |
| `cco: command not found` | subagent 用 `$HOME/.claude/bin/cco`，不依赖 PATH |
| `acpx: command not found` | `npm install -g acpx` |
| Agent 类型不出现 | 重启 Claude Code |
| tmux 报错 | 确认 tmux 已安装且不在嵌套 tmux 中 |
