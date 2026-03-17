# Claude Codex Orchestrator

Claude Code delegates bounded tasks to Codex through:

```text
Claude Code subagent -> MCP tool -> orchestrator -> acpx -> codex-acp -> Codex
```

This project is a standalone MCP stdio server that gives Claude Code a durable, inspectable, high-reliability way to hand work to Codex while keeping Claude as the only orchestrator.

## What it does

- Stores per-project task state under `<projectRoot>/.cco/`
- Publishes a read-only shared blackboard that only Claude updates
- Runs write tasks in isolated git worktrees by default
- Falls back to an isolated snapshot-baseline repo when a git repo exists but has no resolvable `HEAD` yet
- Runs each Codex worker through `acpx codex`
- Exposes every worker through tmux
- Returns structured task state back to Claude through MCP
- Supports both built `dist/` runtime and `tsx`-based dev runtime

## Runtime model

Each delegated target repo gets a local control directory:

```text
<projectRoot>/.cco/
  blackboard/
    latest.md
    history/
  tasks/
    <taskId>/
      request.json
      prompt.md
      progress.ndjson
      pane.log
      result.json
      patch.diff
      summary.md
  worktrees/
  state.sqlite
```

Claude remains the coordinator:

- workers can read the shared blackboard
- workers cannot update the blackboard
- workers do not orchestrate other workers
- Claude decides what context gets republished between tasks

## Requirements

- Node.js 22+ recommended
- `pnpm`
- `tmux`
- `acpx`
- a working `codex-acp` setup behind `acpx codex`

## Install

```bash
pnpm install
pnpm build
```

For local development:

```bash
pnpm dev
```

`pnpm dev` works without a build; the orchestrator will launch the TypeScript worker through `node --import tsx`.

## Claude Code MCP configuration

Claude Code loads project MCP config from `.mcp.json`.

Production example:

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

Development example:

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

Ready-to-copy examples live in [examples/claude-code/.mcp.json](/Users/chang1o/Code/claude-codex-orchestrator/examples/claude-code/.mcp.json).

## Claude Code subagent example

From the Claude Code 2.1.72 decompiled client, agent files are loaded from:

- `~/.claude/agents`
- `<project>/.claude/agents`

An example subagent prompt is provided at [examples/claude-code/codex-worker-agent.md](/Users/chang1o/Code/claude-codex-orchestrator/examples/claude-code/codex-worker-agent.md).

The intended workflow is:

1. Claude decides whether work should be delegated.
2. Claude optionally republishes synthesized context with `publish_shared_context`.
3. The subagent calls `dispatch_codex_task`.
4. Claude or the subagent polls `get_codex_task` and `reconcile_codex_task`.
5. Claude reads `summary.md`, `result.json`, and optional `patch.diff`, then decides what to do next.

## tmux behavior

The orchestrator supports two operational tmux modes plus an auto mode:

- `auto` (default)
  - if the MCP server was started inside tmux and `TMUX_PANE` exists, workers open in a new split pane
  - otherwise workers open in a background window under a project-specific tmux session
- `window`
  - always launch in a background window
- `split`
  - force split-pane mode
  - requires `TMUX_PANE`

Environment variables:

- `CCO_TMUX_MODE=auto|window|split`
- `CCO_TMUX_SPLIT_DIRECTION=right|below`
- `CCO_ACPX_BIN=/absolute/path/to/acpx`

Example:

```bash
CCO_TMUX_MODE=split CCO_TMUX_SPLIT_DIRECTION=right node dist/index.js
```

## MCP tools

- `dispatch_codex_task`
- `get_codex_task`
- `list_codex_tasks`
- `publish_shared_context`
- `get_shared_context`
- `cancel_codex_task`
- `list_tmux_targets`
- `reconcile_codex_task`

## Reliability properties

What is covered by automated verification in this repo:

- MCP stdio handshake and real tool calls
- SQLite-backed task state transitions
- blackboard publication
- workspace selection and git worktree planning
- tmux window mode and split-pane planning
- a real tmux-backed worker-runner smoke using a fake `acpx` binary

What still depends on your environment:

- real `acpx codex` authentication/session health
- real Codex output semantics through `codex-acp`
- whatever merge workflow Claude uses after consuming `patch.diff`

## Verification

```bash
pnpm test
pnpm build
```
