---
name: claude-codex-orchestrator
description: Use when configuring Claude Code to delegate bounded tasks to Codex through the claude-codex-orchestrator, installing the bundled codex-worker subagent prompt, or setting per-project role routing for mixed Claude and Codex teams.
---

# Claude Codex Orchestrator

## Overview

This skill is the Claude-side distribution surface for `claude-codex-orchestrator`.
The bundled agent prompts, role-routing policy example, and MCP config snippet live in this skill so setup does not depend on copying snippets out of the README.
Agent definitions use the `cco` CLI wrapper (installed to `~/.claude/bin/cco`) to dispatch work via Bash commands, producing clean native-looking UI output instead of MCP tool calls.
It assumes digest-first team coordination, explicit close semantics, and supports narrow `job_worker` dispatches for compact batch-style delegation.

## When to Use

- Claude Code should delegate bounded work to Codex through this orchestrator
- the `codex-worker` agent prompt must be installed or refreshed
- a project needs `.claude/role-routing.json` for mixed Claude/Codex teams
- you need the canonical Claude-facing asset paths for this integration

## Bundled Assets

- `assets/codex-worker.md` — generic Codex dispatch agent
- `assets/codex-reviewer.md` — review/audit dispatch agent
- `assets/codex-implementer.md` — implementation dispatch agent
- `assets/codex-investigator.md` — investigation dispatch agent
- `assets/role-routing.json`
  - conservative mixed-team executor routing example
  - install to `<project>/.claude/role-routing.json`
- `assets/mcp.json`
  - mergeable `.mcp.json` snippet for the orchestrator MCP server

## Agent Types

| subagent_type | Role | task_type | Use for |
|---|---|---|---|
| codex-worker | generic | auto | Any Codex-delegated task |
| codex-reviewer | review | read | Code review, audit, correctness |
| codex-implementer | implement | write | Code changes, bug fixes |
| codex-investigator | investigate | read | Root cause analysis, tracing |

All agent definitions use `Bash` as their only tool and invoke `$HOME/.claude/bin/cco` to dispatch work.
They omit `model` (inherits from parent session) and `permissionMode` (inherits from parent).

## CLI Wrapper

The `cco` CLI wraps the orchestrator server's `callTool()` method as a standalone Node.js script.
It is installed to `~/.claude/bin/cco` by the installer.

### Subcommands

| Subcommand | Input | Description |
|---|---|---|
| `dispatch` | stdin JSON | Launch a Codex-backed agent |
| `wait` | `--agent-id`, `--cwd`, `--timeout-ms` | Wait for agent completion |
| `status` | `--agent-id`, `--cwd` | Check agent status |
| `result` | `--agent-id`, `--cwd` | Get agent result |
| `close` | `--agent-id`, `--cwd`, `--reason` | Close an agent |
| `publish-context` | stdin JSON | Publish shared context |

Output: JSON to stdout, errors to stderr. Exit 0 on success, 1 on failure.

## Install

Run the bundled installer from this skill directory or from the repository copy:

```bash
node scripts/install.mjs --project-root /absolute/path/to/target-repo
```

Default behavior:

- copies this skill to `~/.claude/skills/claude-codex-orchestrator`
- installs all `codex-*.md` agent definitions to `~/.claude/agents/`
- creates `~/.claude/bin/cco` wrapper pointing to the built CLI
- installs `role-routing.json` to `<project>/.claude/role-routing.json` when `--project-root` is provided

Useful flags:

- `--agent-scope project`
  - install the worker prompt project-locally instead of globally
- `--agent-scope none`
  - copy the skill only
- `--force`
  - overwrite existing installed files
- `--skip-skill-copy`
  - only install assets without copying the skill directory into `~/.claude/skills`

## Notes

- Treat `assets/codex-worker.md` as the source of truth for the worker prompt.
- The repository `examples/claude-code/` files are convenience mirrors of these assets.
- Keep role routing conservative. Only roles explicitly owned by Codex should dispatch through this worker.
- `TeammateMailbox` is digest-first by default; only escalate to `mode=full` when the digest is not enough.
- `MailboxDigest` digest output includes structured `parentNotifications` for compact parent-facing completion signals.
- resumed terminal subagents expose stable `resume_context` fields including `handoff_path`, `continuation_digest`, and `parent_notification`.
- `job_worker` is intended for narrow follow-on steps, not interactive team members.
