
<!-- BEGIN cco-managed -->
## coco — Agent Routing

- **Default**: Use Claude's built-in agent types (general-purpose, Explore, Plan, etc.) for all subagents and team members. Do NOT use Codex agent types unless explicitly requested.
- **Codex dispatch**: Only use `Codex`, `Codex-Implementer`, `Codex-Reviewer`, or `Codex-Investigator` agent types when the user explicitly asks for Codex delegation, a Codex worker, or a mixed Claude/Codex team.
- **Always use the built-in Agent tool** with `subagent_type` set to the appropriate Codex agent type. Each produces a native Agent card.
- **Mixed teams**: Use `cco route --role-key <role> --cwd <project>` to check which roles go to Codex vs Claude. Only dispatch Codex agents for roles routed to `codex`.
- **Role routing config**: See `.claude/role-routing.json` for the project's role-to-executor mapping.

### Codex agent type mapping

| `subagent_type` | Agent Name | Use for |
|---|---|---|
| `codex-worker` | Codex | General Codex dispatch |
| `codex-implementer` | Codex-Implementer | Code changes, bug fixes |
| `codex-reviewer` | Codex-Reviewer | Reviews, audits |
| `codex-investigator` | Codex-Investigator | Investigation, root cause |

### Team coordination via CLI

All team operations use the `cco` CLI (via Bash in agent subprocesses), not MCP:

- `cco team-context --team-name <name> --cwd <path>` — read team state
- `cco mailbox --team-name <name> --cwd <path>` — read mailbox
- `cco send-message` (stdin JSON) — send team messages
- `cco cancel --task-id <id> --cwd <path>` — cancel a task

## coco — Team Mode Triggers

When the user's request matches any of these patterns, invoke the `coco` skill to retrieve the appropriate usage pattern before proceeding:

- **Keywords**: "agent team", "mixed team", "组队", "组 team", "混合团队", "Codex worker", "parallel workers", "team coordination", "dispatch to Codex"
- **Intent signals**: requests involving multiple coordinated agents, multi-step workflows with handoffs, or explicit Claude + Codex collaboration

<!-- END cco-managed -->
