# Claude Codex Orchestrator Design

## Goal

Build a standalone MCP server that lets Claude Code delegate work to Codex through `acpx`/`codex-acp` with:

- Claude Code as the only orchestrator and decision-maker
- reliable task execution and recovery
- automatic tmux visibility for every Codex worker
- shared blackboard context with controlled write semantics
- isolated worktrees for write tasks by default
- structured task status, logs, and completion payloads returned to Claude

## User-Confirmed Product Decisions

- Claude Code stays the orchestrator.
- Execution path is `Claude Code subagent -> MCP tool -> orchestrator -> acpx -> codex-acp -> Codex`.
- Read/research tasks may use the shared project workspace.
- Write/code-changing tasks should use isolated git worktrees by default.
- Task communication is mixed:
  - workers can read a shared blackboard
  - only Claude publishes synthesized shared context and makes routing decisions
- tmux behavior is mixed:
  - create background pane/session by default
  - expose pane/session identifiers to Claude and the user
  - long-running or failed tasks must be inspectable via tmux
- The implementation should be a heavier scheduler, not a thin wrapper.

## High-Level Architecture

The system is a standalone TypeScript project that exposes MCP tools over stdio. Each tool call targets an arbitrary project root on disk. Runtime state and artifacts are stored inside the target project under `.cco/`, not inside the orchestrator repository, so a single orchestrator instance can serve many codebases safely.

The orchestrator has six core parts:

1. `MCP server`
   - exposes tools such as task dispatch, polling, blackboard publication, and tmux inspection
   - validates input, applies policies, and returns structured results
2. `Task store`
   - SQLite-backed metadata database under `<projectRoot>/.cco/state.sqlite`
   - authoritative source of task lifecycle, workspace selection, tmux metadata, and result summaries
3. `Workspace manager`
   - resolves project state, git capabilities, and whether to use shared cwd or isolated worktree
   - creates deterministic worktree paths for write tasks
4. `tmux supervisor`
   - allocates or reuses a dedicated session/window layout for Codex workers
   - launches worker-runner processes inside panes
5. `worker-runner`
   - runs inside tmux
   - ensures the `acpx` session
   - launches the actual Codex prompt flow
   - writes durable logs and final result artifacts atomically
6. `Prompt builder`
   - composes deterministic Codex prompts with task brief, execution contract, workspace policy, blackboard context, and output contract

## Target Project Layout

Each delegated project gets a local control directory:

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
    task-<taskId>/
  state.sqlite
```

This keeps artifacts colocated with the code they describe, simplifies cleanup, and prevents cross-project leakage.

## Task Model

Each task is immutable at submission except for lifecycle state and result fields.

Core task attributes:

- `taskId`
- `projectRoot`
- `title`
- `instructions`
- `taskType`
  - `read`
  - `write`
  - `hybrid`
- `workspaceMode`
  - `shared`
  - `isolated`
- `status`
  - `queued`
  - `launching`
  - `running`
  - `succeeded`
  - `failed`
  - `cancel_requested`
  - `cancelled`
- `priority`
- `blackboardVersion`
- `tmuxSession`
- `tmuxWindow`
- `tmuxPane`
- `acpxSessionName`
- `workspacePath`
- `resultSummary`
- `resultPayloadPath`
- `errorCode`
- `errorMessage`
- `createdAt`
- `updatedAt`
- `startedAt`
- `finishedAt`

### State Transitions

Allowed transitions:

- `queued -> launching`
- `launching -> running`
- `launching -> failed`
- `running -> succeeded`
- `running -> failed`
- `running -> cancel_requested`
- `cancel_requested -> cancelled`
- `cancel_requested -> failed`

Unexpected terminal writes are rejected by the store to prevent duplicate completion.

## Workspace Policy

The workspace manager chooses execution mode using explicit task intent plus repository facts.

Rules:

1. `read` tasks default to shared project root.
2. `write` tasks default to isolated git worktree if the target is a git repo.
3. `hybrid` tasks default to isolated if they are allowed to modify files.
4. If the target is not a git repo:
   - shared mode is allowed for read tasks
   - write tasks are rejected unless the caller explicitly allows shared writes
5. Existing user changes in the main worktree are never reverted or normalized.
6. Isolated worktrees are created from the current HEAD of the target repo and never auto-merged back.

This gives Codex a clean branch-like environment for edits while keeping Claude in control of synthesis and integration.

## Blackboard Model

The blackboard is a shared read-only context channel for workers.

Rules:

- Only Claude may publish or update blackboard entries through the MCP tool.
- Workers receive the current blackboard snapshot path and version inside their prompt.
- Workers are told explicitly that blackboard content is read-only and advisory.
- Workers may write private notes only inside their own task directory.
- Claude can republish synthesized findings from earlier tasks to a new blackboard revision.

This avoids worker-to-worker mutation races and preserves Claude as the coordination authority.

## tmux Model

tmux is used for visibility and operational resilience, not as a parsing layer.

Design:

- one orchestrator tmux session per target project, derived from a stable hash
- one window per active task
- one pane running exactly one worker-runner process

Why this model:

- operators can inspect a live Codex worker anytime
- worker stdout remains visible even if the MCP request ends
- long-running tasks survive MCP client disconnects
- we do not need brittle PTY scraping for task results because the worker writes artifacts directly

Default launch policy:

- create background window without stealing focus
- return `session/window/pane` metadata immediately

## Worker-Runner Contract

The worker-runner is a normal Node CLI launched inside tmux with a task id.

Responsibilities:

1. load task spec from `.cco/tasks/<taskId>/request.json`
2. mark task `launching -> running`
3. ensure `acpx` session exists with deterministic name `task-<taskId>`
4. build and persist prompt file
5. run `acpx codex` using:
   - `--cwd <workspacePath>`
   - `--format json`
   - `--json-strict`
   - `sessions ensure --name <taskId>` or equivalent bootstrap flow
6. write raw NDJSON events to `progress.ndjson`
7. render concise human-readable status to pane stdout
8. on completion, synthesize:
   - final summary
   - patch diff if isolated workspace changed files
   - structured `result.json`
9. update SQLite atomically to terminal state

The orchestrator never needs to scrape tmux output for correctness.

## acpx Usage Contract

The orchestrator treats `acpx` as the stable structured transport layer.

Important choices:

- use `codex` built-in target, which maps to `npx @zed-industries/codex-acp`
- use persistent named sessions per task
- prefer JSON NDJSON output with `--json-strict`
- keep task-specific state outside the event stream
- support cooperative cancel via `acpx codex cancel -s <taskId>`

## MCP Tool Surface

Initial tool set:

### `dispatch_codex_task`

Creates a new task and optionally waits for completion.

Inputs:

- `projectRoot`
- `title`
- `instructions`
- `taskType`
- `allowSharedWriteFallback`
- `wait`
- `timeoutSeconds`
- `priority`

Outputs:

- `taskId`
- `status`
- `workspacePath`
- `workspaceMode`
- `tmux`
- `blackboardVersion`
- `result` when `wait=true` and task completes within timeout

### `get_codex_task`

Returns the full current task state plus result metadata.

### `list_codex_tasks`

Lists tasks for a project root, optionally filtered by status.

### `publish_shared_context`

Publishes a new blackboard snapshot and version.

### `get_shared_context`

Returns current blackboard content and version.

### `cancel_codex_task`

Requests cooperative cancellation.

### `list_tmux_targets`

Returns tmux session/window/pane metadata for active tasks.

## Reliability and Recovery Design

### Durable State

- task metadata is committed to SQLite before launching worker-runner
- request/prompt/result files are written atomically using temp file + rename
- worker-runner is idempotent on restart when it sees terminal state

### Crash Recovery

On any status query or new dispatch, the orchestrator reconciles task state:

- if SQLite says `running` but tmux pane is gone and no result exists, mark failed with `worker_lost`
- if result file exists but store is non-terminal, finalize from artifact
- if tmux exists and result absent, treat as still running

### Concurrency Control

- one SQLite file per project
- store uses explicit transaction boundaries for state transitions
- task ids are monotonic and collision-resistant
- blackboard publication increments version in a single transaction

### Cancellation

- `cancel_requested` is durable before `acpx cancel` is attempted
- if cancel succeeds and worker exits cleanly, state becomes `cancelled`
- if cancel races with natural completion, terminal success/failure wins and the cancel request is recorded in logs

### Edge Cases

- target project path does not exist
- target project is not git and write isolation is required
- `tmux` missing or not executable
- `acpx` missing
- `acpx` session ensure succeeds but prompt execution fails
- worker pane exists but process exits before first status write
- blackboard file corrupted
- worktree already exists from abandoned prior run
- project has dirty working tree
- prompt timeout on MCP side while worker continues in tmux

For each of these, the tool response must be explicit and machine-readable.

## Security and Safety Boundaries

- all paths must be absolute and under the provided `projectRoot`
- task artifacts live only under `.cco/`
- blackboard is never executable
- worker prompts explicitly forbid self-orchestration, cross-task mutation, or tmux manipulation
- no destructive git commands are issued automatically
- isolated worktree cleanup is manual or via future GC tool, not eager deletion

## Testing Strategy

Unit tests:

- task state transitions
- workspace policy selection
- prompt composition
- tmux command planning
- artifact path derivation

Integration tests:

- dispatch read task into temp non-git project
- dispatch write task into temp git repo and verify worktree path
- simulate worker result finalization
- simulate worker loss and reconcile failure
- publish blackboard and ensure prompt includes versioned snapshot

Manual verification:

- run MCP server over stdio
- dispatch a real Codex task against a temp repo
- confirm tmux pane exists
- confirm result returns to caller
- confirm patch diff exists for isolated write task

## Non-Goals for First Cut

- automatic merge-back from worktrees
- worker-to-worker direct messaging
- multi-pane collaborative sessions per task
- remote execution across hosts
- web dashboard
- priority preemption

Those can come later without changing the core contract.
