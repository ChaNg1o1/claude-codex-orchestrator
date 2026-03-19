# Tmux Worker Observability Design

## Goal

Make delegated Codex workers readable to a human operator inside tmux without losing the raw protocol stream needed for debugging and future automation.

## Problem

The existing worker pane printed the `acpx --format json --json-strict` stream directly. That preserved machine detail but was poor for live monitoring:

- phases were not obvious
- active work and blockers were hard to spot
- tool activity was buried in JSON
- permission stalls were easy to miss

## Design

Use a three-layer observability model:

1. `progress.ndjson`
   - raw source of truth
   - append the unmodified `acpx` stdout stream
2. `pane.log`
   - human-readable operator log
   - write the same lines that tmux shows
   - summarize phases, session readiness, tool start/finish, chunked agent messages, chunked thinking, permission requests, usage updates, and terminal state
3. `status.json`
   - compact state snapshot
   - update after every meaningful event with current phase, active tool, token usage, recent activity, and final status

## Implementation Notes

- Add a dedicated `WorkerEventObserver` in `src/worker-observability.ts`.
- Move worker stdout/stderr handling through the observer instead of writing raw stdout directly to the pane.
- Keep `progress.ndjson` machine-first and `pane.log` human-first.
- Start each pane with a small ASCII header describing task, workspace, artifacts, and session.
- Coalesce chunked `agent_message_chunk` and `agent_thought_chunk` updates into sentence-like log lines so the pane does not degenerate into token-by-token spam.

## Borrowed Ideas

The design borrows the useful parts of existing agent observability systems without importing their operational weight:

- trace/source-of-truth separation from Langfuse-style tracing
- live state snapshots from AgentSight-style process monitoring
- operator-focused recent activity / active task view from terminal-first agent monitors

## Rejected Alternatives

### 1. Print raw JSON only

Rejected because it is not operable in tmux.

### 2. Build a separate dashboard service first

Rejected for v1 because it adds deployment complexity and does not solve the immediate tmux readability problem.

### 3. Disable JSON output from `acpx`

Rejected because raw structured events are too valuable for debugging and future automation.

## Validation

- add a pure observer test that feeds representative `acpx` events and asserts:
  - raw NDJSON is preserved
  - pane output is human-readable
  - status snapshot is updated
- extend the tmux-backed smoke test to assert that `pane.log` exists and shows readable lifecycle output
