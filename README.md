# Claude Codex Orchestrator

[English](#english) | [中文](#中文)

---

## 中文

Claude Codex Orchestrator 是一个独立的 MCP stdio server，用来让 Claude Code 以**可持久、可观测、可恢复**的方式把有边界的任务委派给 Codex，同时仍然由 Claude 负责统一编排。

```text
Claude Code subagent -> MCP tool -> orchestrator -> acpx -> codex-acp -> Codex
```

### 核心能力

- 为每个项目在 `<projectRoot>/.cco/` 下持久化任务状态
- 维护只读共享 blackboard，由 Claude 统一发布上下文
- 基于渐进式上下文披露生成 worker-facing context pack，减少初始上下文体积
- 写任务默认使用隔离 git worktree
- 通过 `acpx codex` 启动 Codex worker
- 所有 worker 都可通过 tmux 观察
- 暴露类原生 Claude 风格的 Agent facade：`Agent`、`AgentClose`、`AgentStatus`、`AgentWait`、`AgentResult`、`AgentEvents`
- 暴露 digest-first 团队协作面：`TeamContext`、`TeammateMailbox`、`MailboxDigest`、`SendMessage`
- 支持 `source_kind=job_worker` 的窄任务 worker，默认走更严格的最小上下文与更紧凑的 completion payload

### 适用场景

- 需要让 Claude Code 安全委派子任务给 Codex
- 希望任务状态、结果和日志具备可检查性与可恢复性
- 希望在多 worker 场景下保持 Claude 作为唯一调度者
- 希望把团队协作默认收敛到 digest，而不是反复读取完整 mailbox 历史

### 环境要求

- Node.js 22+
- `pnpm`
- `tmux`
- `acpx`
- 可用的 `codex-acp` / `acpx codex` 环境

### 安装

```bash
pnpm install
pnpm build
```

开发模式：

```bash
pnpm dev
```

### 验证

```bash
pnpm test
pnpm build
pnpm benchmark -- --iterations 3
```

### MCP 配置示例

生产环境：

```json
{
  "mcpServers": {
    "claude-codex-orchestrator": {
      "command": "node",
      "args": [
        "/ABSOLUTE/PATH/TO/claude-codex-orchestrator/dist/index.js"
      ]
    }
  }
}
```

开发环境：

```json
{
  "mcpServers": {
    "claude-codex-orchestrator": {
      "command": "node",
      "args": [
        "--import",
        "tsx",
        "/ABSOLUTE/PATH/TO/claude-codex-orchestrator/src/index.ts"
      ]
    }
  }
}
```

更多示例见 `examples/claude-code/` 与 `skills/claude-codex-orchestrator/`。

### 协作约定

- `TeammateMailbox` 默认返回 digest-first 视图；只有确实需要原始消息时才显式传 `mode=full`
- `MailboxDigest` / `TeammateMailbox` 的 digest 现在会暴露结构化 `parentNotifications`，让父 agent 不必扫描完整 mailbox 就能消费子任务完成信号
- `AgentClose` 表示显式 close 请求；`closed=true` 只在 close 请求后进入 terminal 才成立
- resumed terminal subagent 的 `resume_context` 会稳定带上 `handoff_path`、`continuation_digest` 和 `parent_notification`
- `job_worker` 用于极窄、可批量串联的任务，默认抑制不必要的 team runtime 协调元数据

---

## English

Claude Codex Orchestrator is a standalone MCP stdio server that gives Claude Code a **durable, inspectable, and recoverable** way to delegate bounded work to Codex while keeping Claude as the only orchestrator.

```text
Claude Code subagent -> MCP tool -> orchestrator -> acpx -> codex-acp -> Codex
```

### Core capabilities

- Stores per-project task state under `<projectRoot>/.cco/`
- Publishes a read-only shared blackboard that Claude controls
- Builds a progressive-disclosure worker context pack to keep initial prompts small
- Runs write tasks in isolated git worktrees by default
- Launches Codex workers through `acpx codex`
- Exposes every worker through tmux for observability
- Provides a native-like Claude-facing facade: `Agent`, `AgentClose`, `AgentStatus`, `AgentWait`, `AgentResult`, `AgentEvents`
- Provides digest-first team coordination tools: `TeamContext`, `TeammateMailbox`, `MailboxDigest`, `SendMessage`
- Supports narrow `source_kind=job_worker` dispatches with stricter minimal-context defaults and compact completion payloads

### When to use it

- You want Claude Code to safely delegate bounded tasks to Codex
- You need durable task state, logs, and result handoff artifacts
- You want Claude to remain the single coordinator in a multi-worker flow
- You want mailbox coordination to stay digest-first instead of replaying full mailbox history by default

### Requirements

- Node.js 22+
- `pnpm`
- `tmux`
- `acpx`
- A working `codex-acp` setup behind `acpx codex`

### Install

```bash
pnpm install
pnpm build
```

For local development:

```bash
pnpm dev
```

### Verify

```bash
pnpm test
pnpm build
pnpm benchmark -- --iterations 3
```

### MCP configuration example

Production:

```json
{
  "mcpServers": {
    "claude-codex-orchestrator": {
      "command": "node",
      "args": [
        "/ABSOLUTE/PATH/TO/claude-codex-orchestrator/dist/index.js"
      ]
    }
  }
}
```

Development:

```json
{
  "mcpServers": {
    "claude-codex-orchestrator": {
      "command": "node",
      "args": [
        "--import",
        "tsx",
        "/ABSOLUTE/PATH/TO/claude-codex-orchestrator/src/index.ts"
      ]
    }
  }
}
```

See `examples/claude-code/` and `skills/claude-codex-orchestrator/` for ready-to-copy examples.

### Collaboration conventions

- `TeammateMailbox` is digest-first by default; pass `mode=full` only when the digest says you need raw mailbox history
- `MailboxDigest` and the digest view of `TeammateMailbox` now expose structured `parentNotifications` so parent agents can react to child completion without replaying the full mailbox
- `AgentClose` represents an explicit close request; `closed=true` is only set after that request later reaches a terminal task state
- resumed terminal subagents return a stable `resume_context` with `handoff_path`, `continuation_digest`, and `parent_notification`
- `job_worker` is for narrow batch-style work and suppresses unnecessary interactive team-runtime baggage by default
