# Installation Guide

This document is designed for **Claude Code to read and execute automatically**.
Tell Claude Code: "Please read INSTALLATION.md and complete the installation."

## Prerequisites

Before installing, verify these are available:

```bash
node --version    # Must be >= 22
tmux -V           # Must be installed
```

If `tmux` is missing, install it first:
- macOS: `brew install tmux`
- Ubuntu/Debian: `sudo apt install tmux`

## Step 1 — Install dependencies and build

```bash
npm install
npm run build
```

Verify the build succeeded by checking `dist/cli.js` exists.

## Step 2 — Install everything

One command installs all components:

```bash
node skills/coco/scripts/install.mjs --force --project-root "$(pwd)"
```

This installs:
- `~/.claude/agents/codex-*.md` → 4 Codex agent type definitions
- `~/.claude/bin/cco` → CLI wrapper (19 subcommands)
- `~/.claude/hooks/cco-allow.sh` → PreToolUse hook for subagent Bash permission auto-approval
- `~/.claude/settings.json` → hook registration (non-destructive, preserves existing hooks)
- `~/.claude/skills/coco/` → skill documentation
- `.claude/role-routing.json` → project-level role routing config
- `.claude/CLAUDE.md` → agent routing instructions for Claude
- `.claude/settings.local.json` → project-level cco permission (fallback)

## Step 3 — Restart Claude Code

```bash
# Exit current session, then start a new one
```

After restart, the Codex agent types are available. By default Claude uses its built-in agents for all tasks — Codex agents are only used when you explicitly ask.

## Step 4 — Verify

```bash
# CLI works
~/.claude/bin/cco 2>&1 | head -1

# Agent definitions installed
ls ~/.claude/agents/codex-*.md

# Hook installed
ls ~/.claude/hooks/cco-allow.sh

# Role routing installed
cat .claude/role-routing.json | head -3
```

## Post-install verification

| Agent Type | `subagent_type` | Color | Use |
|---|---|---|---|
| Codex | `codex-worker` | blue | General Codex dispatch |
| Codex-Implementer | `codex-implementer` | green | Code changes, bug fixes |
| Codex-Reviewer | `codex-reviewer` | cyan | Code review, audits |
| Codex-Investigator | `codex-investigator` | yellow | Root cause analysis |

Test: "Use Codex to review src/cli.ts" → should spawn a Codex-Reviewer agent card.

## Troubleshooting

- **Bash permission denied in subagents** — Verify `~/.claude/hooks/cco-allow.sh` exists and is registered in `~/.claude/settings.json` under `hooks.PreToolUse`. Re-run the installer with `--force` to fix.
- **`cco: command not found`** — The wrapper is at `~/.claude/bin/cco`. Subagents use `$HOME/.claude/bin/cco`, so PATH is not required.
- **`acpx: command not found`** — Install with `npm install -g acpx`.
- **Agent types not showing** — Restart Claude Code. Agent definitions are loaded at startup.
- **tmux errors** — Ensure tmux is installed and not running inside a nested tmux session.
- **MCP tools showing up** — Ensure `.mcp.json` does not contain `coco`. MCP is not needed.
