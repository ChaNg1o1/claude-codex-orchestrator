---
name: coco
description: Use when configuring Claude Code to delegate bounded tasks to Codex through coco, installing the bundled Codex subagent prompts, or setting per-project role routing for mixed Claude and Codex teams.
---

# coco

## Overview

This skill is the Claude-side distribution surface for `coco`.

**MCP is not required.** The entire dispatch chain runs through Claude Code's built-in Agent tool and the `cco` CLI. Agent definitions use `cco` (installed to `~/.claude/bin/cco`) to dispatch work via Bash commands, rendering with **native Agent card UI** — no MCP tool calls needed.

The MCP server (`dist/index.js`) is an optional secondary interface for advanced team coordination (`TeamContext`, `MailboxDigest`, etc.) and external MCP clients. It is not part of the primary dispatch chain.

## Architecture

```
Claude Code
  -> built-in Agent tool (Codex / Codex-Implementer / Codex-Reviewer / Codex-Investigator)
  -> native Agent card UI
  -> Claude subprocess
    -> cco dispatch / wait / status / result / close (Bash)
      -> AgentFacade (no MCP dependency)
        -> CodexOrchestratorService
          +- CCO_TMUX_MODE=auto  -> split pane (inside tmux) or dedicated session (outside tmux)
          +- CCO_TMUX_MODE=split -> split current tmux pane + Codex worker
          +- CCO_TMUX_MODE=none  -> detached background process (no tmux)
```

## When to Use

- Claude Code should delegate bounded work to Codex through this orchestrator
- the `Codex` agent prompt must be installed or refreshed
- a project needs `.claude/role-routing.json` for mixed Claude/Codex teams
- you need the canonical Claude-facing asset paths for this integration

## Bundled Assets

- `assets/codex-worker.md` -- `Codex` generic dispatch agent (blue)
- `assets/codex-reviewer.md` -- `Codex-Reviewer` review/audit dispatch agent (cyan)
- `assets/codex-implementer.md` -- `Codex-Implementer` implementation dispatch agent (green)
- `assets/codex-investigator.md` -- `Codex-Investigator` investigation dispatch agent (yellow)
- `assets/role-routing.json`
  - conservative mixed-team executor routing example
  - install to `<project>/.claude/role-routing.json`
- `assets/mcp.json`
  - **optional** `.mcp.json` snippet for the orchestrator MCP server
  - only needed for team coordination MCP tools, not for dispatch

## Agent Types

| `subagent_type` (file slug) | Display Name | Color | task_type | Use for |
|---|---|---|---|---|
| `codex-worker` | Codex | blue | auto | Any Codex-delegated task |
| `codex-reviewer` | Codex-Reviewer | cyan | read | Code review, audit, correctness |
| `codex-implementer` | Codex-Implementer | green | write | Code changes, bug fixes |
| `codex-investigator` | Codex-Investigator | yellow | read | Root cause analysis, tracing |

All agent definitions use `Bash` as their only tool and invoke `$HOME/.claude/bin/cco` to dispatch work.
They omit `model` (inherits from parent session) and `permissionMode` (inherits from parent).

## Usage Patterns

### Pattern A -- Parallel Codex Workers

**When:** Independent, bounded tasks that can run concurrently with no inter-worker coordination.
Examples: run tests across modules, batch code review, parallel investigation of multiple files.

**Token cost:** Low -- each worker gets a focused prompt; Claude main thread only aggregates results.

**How:**
Use Claude's built-in Agent tool with Codex subagent types. Launch multiple agents in a single message for parallelism.

```
# In Claude's response -- launch 3 parallel Codex workers:
Agent(subagent_type="codex-reviewer", prompt="Review src/server.ts for error handling gaps")
Agent(subagent_type="codex-reviewer", prompt="Review src/facade.ts for input validation")
Agent(subagent_type="codex-investigator", prompt="Trace the dispatch flow from cli.ts to worker spawn")
```

Each worker runs independently via `cco dispatch` -> Codex (through tmux or detached process, depending on `CCO_TMUX_MODE`). Claude main thread collects results and synthesizes.

No MCP server needed. No mailbox coordination.

---

### Pattern B -- Agent Team (Full Coordination)

**When:** Multi-step workflows where members depend on each other's output. One member's result feeds into the next member's input.
Examples: investigate root cause -> implement fix -> review fix -> run tests.

**Token cost:** Medium -- sequential handoffs add latency but enable structured workflows.

**How:**
Use Claude's built-in Agent tool with team fields in prompts. Coordination flows through `cco` CLI subcommands (no MCP needed).

```
# 1. Team lead (Claude main thread) dispatches investigator
Agent(
  subagent_type="codex-investigator",
  prompt="Find root cause of timeout in worker-runner.\n\nTeam fields:\n- name: timeout-investigator\n- team_name: fix-timeout\n- role_key: investigate",
  description="Investigate timeout"
)

# 2. When investigator returns, dispatch implementer with findings
Agent(
  subagent_type="codex-implementer",
  prompt="Apply fix based on investigation: <findings from step 1>.\n\nTeam fields:\n- name: timeout-fixer\n- team_name: fix-timeout\n- role_key: implement",
  description="Implement fix"
)

# 3. Review the fix
Agent(
  subagent_type="codex-reviewer",
  prompt="Review the timeout fix for correctness.\n\nTeam fields:\n- name: timeout-reviewer\n- team_name: fix-timeout\n- role_key: review",
  description="Review fix"
)
```

Team status can be queried via CLI: `cco team-context --team-name fix-timeout --cwd /path/to/project`

---

### Pattern C -- Mixed Team (Claude + Codex)

**When:** Tasks that benefit from Claude's deep reasoning for some roles and Codex's parallel execution for others.
Examples: Claude synthesizes architecture decisions while Codex workers implement and test in parallel.

**Token cost:** Variable -- Claude subagents cost more tokens but provide stronger reasoning; Codex workers are cheaper for bounded execution.

**How:**
Role routing is governed by `.claude/role-routing.json`. The `cco dispatch` facade checks routing automatically.

```bash
cco route --role-key review --cwd /path/to/project
# -> {"role_key":"review","executor":"codex","source":"role_routing_config"}
```

- Roles routed to `claude`: use Claude's built-in Agent tool (general-purpose, Explore, Plan, etc.)
- Roles routed to `codex`: use Codex subagent types (`codex-worker`, `codex-implementer`, etc.)
- Both register to the same team for mailbox-based coordination

```
# Claude subagent for synthesis (routed to claude)
Agent(subagent_type="general-purpose", prompt="Analyze test failures and propose fix strategy")

# Codex worker for implementation (routed to codex)
Agent(subagent_type="Codex-Implementer", prompt="Implement the fix per the strategy above")

# Codex worker for verification (routed to codex)
Agent(subagent_type="Codex-Reviewer", prompt="Review the implementation for correctness")
```

### Pattern Selection Guide

| Signal in user request | Pattern |
|---|---|
| "run tests", "review these files", "check all modules" | A -- Parallel Workers |
| "investigate then fix", "multi-step", "coordinate" | B -- Agent Team |
| "mixed team", "Claude + Codex", "agent team" | C -- Mixed Team |
| Single bounded task, no coordination needed | Direct single Agent call |

---

### Smoke Test Strategies

When the user requests smoke tests (keywords: "smoke test", "run tests"), **always present `AskUserQuestion`** to let them choose a strategy before dispatching.

#### Strategy Menu

Present via `AskUserQuestion` with header `"Test strategy"`:

| Option | Token Cost | Speed | Best For |
|---|---|---|---|
| **Parallel split (Recommended)** | Low (~50k) | Fast (parallel) | Daily dev, CI-like full coverage |
| **Single worker** | Lowest (~17k) | Slow (serial) | Small projects, quick sanity check |
| **Git-aware selective** | Very low | Fast | PR validation, only changed code |
| **Tiered auto-fix** | High (~100k+) | Varies | Unattended runs, self-healing pipelines |

#### Strategy Details

**Parallel split** -- Split test files into N groups (default 3), dispatch N parallel Codex workers via `run_in_background=true`, Claude main thread aggregates pass/fail.

```
Agent(subagent_type="Codex", run_in_background=true, prompt="Run group 1: tests/a.test.ts tests/b.test.ts ...")
Agent(subagent_type="Codex", run_in_background=true, prompt="Run group 2: tests/c.test.ts tests/d.test.ts ...")
Agent(subagent_type="Codex", run_in_background=true, prompt="Run group 3: tests/e.test.ts tests/f.test.ts ...")
```

**Single worker** -- One Codex worker runs the project's test command. Minimal agent overhead.

```
Agent(subagent_type="Codex", prompt="cd <project> && npm test, report pass/fail summary")
```

**Git-aware selective** -- Claude main thread runs `git diff --name-only` to identify changed files, maps them to affected test files, then dispatches only those tests to a single Codex worker.

```
# Step 1: Claude analyzes git diff (no agent cost)
Bash("git diff --name-only HEAD~1")
# Step 2: Claude maps changed src files -> test files
# Step 3: Dispatch only affected tests
Agent(subagent_type="Codex", prompt="Run only: tests/changed-module.test.ts ...")
```

**Tiered auto-fix** -- Three-phase pipeline. Phase 1: Codex runs all tests. Phase 2: on failure, Codex-Investigator diagnoses root cause. Phase 3: if code-fixable, Codex-Implementer applies fix. Claude orchestrates handoffs between phases.

```
# Phase 1: run tests
Agent(subagent_type="Codex", prompt="Run npm test, report failures")
# Phase 2: diagnose (only if failures)
Agent(subagent_type="Codex-Investigator", prompt="Diagnose: {failure summary}")
# Phase 3: fix (only if code issue)
Agent(subagent_type="Codex-Implementer", prompt="Fix: {root cause} in {file}")
```

#### Implementation Rule

When dispatching smoke tests, Claude MUST:

1. Present `AskUserQuestion` with the four strategies listed above
2. Wait for user selection before dispatching any agents
3. Execute the chosen strategy
4. Report aggregated results in a summary table: group name, pass/fail counts, duration, total token cost

## Environment Variables

### Tmux Strategy (`CCO_TMUX_MODE`)

Controls how worker processes are launched. Set via shell environment or Claude Code settings.

| Value | Behavior | When to use |
|---|---|---|
| `auto` (default) | Splits current pane when inside tmux (`TMUX_PANE` set); creates a dedicated session when not inside tmux | Best default for most environments |
| `split` | Splits the current tmux pane (requires `TMUX_PANE`) | Side-by-side view during interactive development |
| `none` | **No tmux** -- worker runs as a detached background process | CI, headless environments, or when tmux is unwanted |

Related variables for `split` mode:

| Variable | Default | Description |
|---|---|---|
| `CCO_TMUX_SPLIT_DIRECTION` | `right` | Split direction: `right` or `below` |
| `CCO_TMUX_SPLIT_PERCENT` | (none) | Pane size percentage (1-99) |

### Other Variables

| Variable | Description |
|---|---|
| `CCO_ACPX_BIN` | Override the path to the Codex CLI binary |

### Configuration Examples

```bash
# Disable tmux entirely (current shell)
export CCO_TMUX_MODE=none

# Or per-invocation
CCO_TMUX_MODE=none cco dispatch ...

# Split pane below at 30%
export CCO_TMUX_MODE=split
export CCO_TMUX_SPLIT_DIRECTION=below
export CCO_TMUX_SPLIT_PERCENT=30
```

To persist in Claude Code, add to `.claude/settings.json`:

```json
{
  "env": {
    "CCO_TMUX_MODE": "none"
  }
}
```

## CLI Wrapper

The `cco` CLI wraps `AgentFacade` as a standalone Node.js script with zero MCP dependency.
It is installed to `~/.claude/bin/cco` by the installer.

### Subcommands

Output: JSON to stdout, errors to stderr. Exit 0 on success, 1 on failure.

#### Agent Lifecycle

| Subcommand | Input | Description |
|---|---|---|
| `dispatch` | stdin JSON | Launch a Codex-backed agent |
| `wait` | `--agent-id`, `--cwd`, `--timeout-ms`, `--progress-interval-ms` | Wait for agent completion |
| `status` | `--agent-id`, `--cwd` | Check agent status |
| `result` | `--agent-id`, `--cwd` | Get agent result / handoff |
| `close` | `--agent-id`, `--cwd`, `--reason` | Close an agent (sends shutdown_request if in team) |
| `events` | `--agent-id`, `--cwd` | Read lifecycle events for an agent |

#### Team Coordination

| Subcommand | Input | Description |
|---|---|---|
| `team-context` | `--team-name`, `--cwd` | Read team runtime context (members, tasks, digest) |
| `mailbox` | `--team-name`, `--cwd`, `--agent-name`, `--limit` | Read teammate mailbox events |
| `mailbox-digest` | `--team-name`, `--cwd`, `--agent-name` | Get a compact digest of the team mailbox |
| `send-message` | stdin JSON | Send a team mailbox message (`from`, `type`, `team_name` required) |

#### Task Management

| Subcommand | Input | Description |
|---|---|---|
| `get-task` | `--task-id`, `--cwd` | Get a task record by ID |
| `get-handoff` | `--task-id`, `--cwd` | Get a task handoff artifact by ID |
| `list-tasks` | `--cwd` | List all tasks for a project |
| `cancel` | `--task-id`, `--cwd` | Cancel a task by ID |
| `reconcile` | `--task-id`, `--cwd` | Reconcile a task (check if tmux pane is alive, finalize if handoff exists) |

#### Infrastructure

| Subcommand | Input | Description |
|---|---|---|
| `route` | `--role-key`, `--cwd` | Query role routing without dispatching |
| `publish-context` | stdin JSON | Publish shared context (`content`, `cwd` required) |
| `get-context` | `--cwd` | Get shared context for a project |
| `kill-pane` | `--task-id`, `--cwd` | Kill the tmux pane for a task (also cancels acpx session) |
| `list-tmux` | `--cwd` | List tmux targets for a project |

### Dispatch Input Schema

`dispatch` reads a JSON object from stdin. Fields:

**Required:**

| Field | Type | Description |
|---|---|---|
| `cwd` | string (absolute path) | Project root directory |
| `prompt` | string | Instructions for the worker |

**Common:**

| Field | Type | Default | Description |
|---|---|---|---|
| `task_type` | `read` / `write` / `hybrid` | auto-inferred | Controls workspace isolation |
| `executor` | `codex` / `claude` / `human` | `codex` | Target executor (role routing may override) |
| `run_in_background` | boolean | `true` | `false` blocks until worker completes |
| `description` | string | -- | Short label for the agent card |

**Team:**

| Field | Type | Description |
|---|---|---|
| `name` | string | Agent name within team (required when `team_name` is set) |
| `team_name` | string | Team identifier (creates team runtime on first use) |
| `role_key` | string | Canonical role key (`investigate`, `implement`, `review`, etc.) |
| `team_goal` | string | Shared goal description for the team |
| `role_brief` | string | Role-specific instructions |

**Advanced:**

| Field | Type | Default | Description |
|---|---|---|---|
| `source_kind` | `direct` / `subagent` / `team_member` / `job_worker` | `direct` | Lineage classification |
| `context_budget` | `full` / `minimal` | `full` | Controls payload pruning for budget-constrained callers |
| `model` | string | (inherited) | Override the Codex model |
| `mode` | `default` / `plan` | `default` | Set to `plan` to force plan mode |
| `resume` | string (agentId) | -- | Resume a previously dispatched agent |
| `timeout_ms` | number | 30000 | Wait timeout when `run_in_background=false` |
| `color` | string | auto-derived | Agent card color |
| `isolation` | string | -- | Workspace isolation hint |

### Key Output Formats

**dispatch** (async, `run_in_background=true`):
```json
{ "data": { "agentId": "...", "status": "async_launched", "taskId": "...", "outputFile": "...", "handoffFile": "...", ... } }
```

**wait / result** (completed):
```json
{ "data": { "agentId": "...", "status": "completed", "taskId": "...", "worker_tool_uses": 12, "worker_tokens_used": 8500, "handoff": { "outcome": { "status": "succeeded", "summary": "..." }, ... }, ... } }
```

**status** (in-progress):
```json
{ "data": { "agentId": "...", "status": "running", "worker_phase": "working", "worker_active_tool": "Bash: npm test", "worker_tool_uses": 5, "worker_tokens_used": 3200, ... } }
```

## Prerequisites

- **Node.js >= 22.5** -- required for `node:sqlite` (the installer checks and exits if not met)
- **tmux** -- required unless `CCO_TMUX_MODE=none`
- **jq** -- required by `cco-allow.sh` auto-approval hook (without jq, Claude Code prompts for permission on every `cco` Bash call)
- Run `npm install && npm run build` in the repository root before running the installer (dist/cli.js must exist)

## Install

Run the bundled installer from this skill directory or from the repository copy:

```bash
node scripts/install.mjs --project-root /absolute/path/to/target-repo
```

The installer performs the following operations:

**Always (no flags needed):**

- Copies this skill directory to `~/.claude/skills/coco`
- Installs all `codex-*.md` agent definitions to `~/.claude/agents/`
- Creates `~/.claude/bin/cco` wrapper (hardcoded `exec node` pointing to `dist/cli.js`)
- Installs `cco-allow.sh` hook to `~/.claude/hooks/` and registers it in `~/.claude/settings.json` as a `PreToolUse` hook for `Bash`
- Appends `export PATH="$HOME/.claude/bin:$PATH"` to the first existing shell profile (`.zshrc`, `.bashrc`, or `.bash_profile`)

**With `--project-root <path>`:**

- Installs `role-routing.json` to `<project>/.claude/role-routing.json`
- Adds `Bash($HOME/.claude/bin/cco:*)` permission to `<project>/.claude/settings.local.json`
- Appends the CLAUDE.md snippet (from `assets/CLAUDE.md.snippet`) to `<project>/.claude/CLAUDE.md`

Useful flags:

- `--agent-scope project`
  - install the worker prompt project-locally instead of globally
- `--agent-scope none`
  - copy the skill only
- `--force`
  - overwrite existing installed files
- `--skip-skill-copy`
  - only install assets without copying the skill directory into `~/.claude/skills`

## Uninstall

```bash
node scripts/uninstall.mjs
node scripts/uninstall.mjs --project-root /absolute/path/to/target-repo
node scripts/uninstall.mjs --dry-run  # preview without removing
```

Removes all installed artifacts: agent definitions, CLI wrapper, hooks, settings entries, CLAUDE.md managed sections, role-routing config, and shell profile PATH modifications.

Flags:

- `--project-root <path>` -- also remove project-level artifacts (settings.local.json permission, role-routing.json, CLAUDE.md snippet)
- `--keep-skill` -- keep the skill directory but remove everything else
- `--dry-run` -- show what would be removed without actually removing

## MCP Server (Optional)

The MCP server is **not required** for basic Codex dispatch. It provides additional tools for team coordination:

- `AgentStatus` / `AgentWait` / `AgentResult` / `AgentClose` / `AgentEvents` -- agent lifecycle management
- `TeamContext` / `TeammateMailbox` / `MailboxDigest` / `SendMessage` -- team coordination
- `dispatch_codex_task` / `get_codex_task` / `list_codex_tasks` -- low-level task management

To enable: merge `assets/mcp.json` into the target project's `.mcp.json`.

## Notes

- Treat `assets/codex-worker.md` as the source of truth for the generic Codex agent prompt.
- Keep role routing conservative. Only roles explicitly owned by Codex should dispatch through this worker.
- `TeammateMailbox` is digest-first by default; only escalate to `mode=full` when the digest is not enough.
- `MailboxDigest` digest output includes structured `parentNotifications` for compact parent-facing completion signals.
- resumed terminal subagents expose stable `resume_context` fields including `handoff_path`, `continuation_digest`, and `parent_notification`.
- `job_worker` is intended for narrow follow-on steps, not interactive team members.
