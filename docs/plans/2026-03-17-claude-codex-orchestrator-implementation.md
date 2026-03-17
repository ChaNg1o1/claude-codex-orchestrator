# Claude Codex Orchestrator Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a standalone MCP server that dispatches reliable Codex tasks through `acpx`, supervises them via `tmux`, and stores task state and artifacts under each target repo’s `.cco/` directory.

**Architecture:** The server validates MCP requests, persists task metadata in SQLite, selects shared workspace or isolated git worktree, launches a `worker-runner` inside tmux, and returns structured task status/results to Claude Code. Durable artifacts on disk are the source of truth for logs and final outputs; tmux is only the supervision surface.

**Tech Stack:** TypeScript, Node.js 25, `@modelcontextprotocol/sdk`, `zod`, built-in `node:sqlite`, `tmux`, `acpx`, native `node:test`.

---

### Task 1: Initialize project scaffolding

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `.gitignore`
- Create: `src/`
- Create: `tests/`

**Step 1: Write the failing test**

Create `tests/project-layout.test.ts` asserting that package metadata exposes:
- `type: module`
- `bin` entry for the CLI
- scripts for `build`, `test`, and `start`

**Step 2: Run test to verify it fails**

Run: `node --test tests/project-layout.test.ts`
Expected: FAIL because files do not exist yet.

**Step 3: Write minimal implementation**

Create minimal `package.json`, `tsconfig.json`, and `.gitignore`.

**Step 4: Run test to verify it passes**

Run: `node --test tests/project-layout.test.ts`
Expected: PASS.

### Task 2: Create shared domain types and path helpers

**Files:**
- Create: `src/types.ts`
- Create: `src/paths.ts`
- Test: `tests/paths.test.ts`

**Step 1: Write the failing test**

Cover:
- `.cco` root derivation
- task artifact directory derivation
- blackboard path derivation
- worktree path derivation

**Step 2: Run test to verify it fails**

Run: `node --test tests/paths.test.ts`
Expected: FAIL because helpers are missing.

**Step 3: Write minimal implementation**

Implement stable path helper functions and core type definitions.

**Step 4: Run test to verify it passes**

Run: `node --test tests/paths.test.ts`
Expected: PASS.

### Task 3: Implement the SQLite task store

**Files:**
- Create: `src/store.ts`
- Test: `tests/store.test.ts`

**Step 1: Write the failing test**

Cover:
- database initialization
- task insertion
- allowed and forbidden state transitions
- blackboard version increment
- idempotent finalization

**Step 2: Run test to verify it fails**

Run: `node --test tests/store.test.ts`
Expected: FAIL because store is missing.

**Step 3: Write minimal implementation**

Implement:
- schema creation
- task insert/load/list/update methods
- transition guard logic
- blackboard metadata table

**Step 4: Run test to verify it passes**

Run: `node --test tests/store.test.ts`
Expected: PASS.

### Task 4: Implement workspace policy and git worktree planning

**Files:**
- Create: `src/workspace.ts`
- Test: `tests/workspace.test.ts`

**Step 1: Write the failing test**

Cover:
- read task in non-git repo -> shared
- write task in git repo -> isolated
- write task in non-git repo -> reject unless shared fallback enabled
- deterministic worktree directory naming

**Step 2: Run test to verify it fails**

Run: `node --test tests/workspace.test.ts`
Expected: FAIL.

**Step 3: Write minimal implementation**

Implement policy selection and shell command planning for worktree creation.

**Step 4: Run test to verify it passes**

Run: `node --test tests/workspace.test.ts`
Expected: PASS.

### Task 5: Implement blackboard publication and prompt builder

**Files:**
- Create: `src/blackboard.ts`
- Create: `src/prompt-builder.ts`
- Test: `tests/prompt-builder.test.ts`

**Step 1: Write the failing test**

Cover prompt inclusion of:
- task metadata
- workspace rules
- blackboard version and content
- output contract
- prohibition on cross-task coordination

**Step 2: Run test to verify it fails**

Run: `node --test tests/prompt-builder.test.ts`
Expected: FAIL.

**Step 3: Write minimal implementation**

Implement:
- blackboard snapshot publish/load
- deterministic prompt rendering

**Step 4: Run test to verify it passes**

Run: `node --test tests/prompt-builder.test.ts`
Expected: PASS.

### Task 6: Implement tmux planning and launch helpers

**Files:**
- Create: `src/tmux.ts`
- Test: `tests/tmux.test.ts`

**Step 1: Write the failing test**

Cover:
- project session name derivation
- per-task window naming
- command generation for background launch
- parse helpers for pane metadata

**Step 2: Run test to verify it fails**

Run: `node --test tests/tmux.test.ts`
Expected: FAIL.

**Step 3: Write minimal implementation**

Implement shell command planning and metadata parsing utilities.

**Step 4: Run test to verify it passes**

Run: `node --test tests/tmux.test.ts`
Expected: PASS.

### Task 7: Implement the worker-runner contract

**Files:**
- Create: `src/worker-runner.ts`
- Create: `src/acpx.ts`
- Test: `tests/worker-runner.test.ts`

**Step 1: Write the failing test**

Cover:
- prompt file generation
- `acpx` command construction with `--format json --json-strict`
- result finalization path
- isolated workspace diff generation planning

**Step 2: Run test to verify it fails**

Run: `node --test tests/worker-runner.test.ts`
Expected: FAIL.

**Step 3: Write minimal implementation**

Implement:
- runner bootstrap
- acpx argv planning
- NDJSON append/write helpers
- result artifact synthesis helpers

**Step 4: Run test to verify it passes**

Run: `node --test tests/worker-runner.test.ts`
Expected: PASS.

### Task 8: Implement orchestration service layer

**Files:**
- Create: `src/service.ts`
- Test: `tests/service.test.ts`

**Step 1: Write the failing test**

Cover:
- dispatch end-to-end planning
- launch metadata persistence
- wait vs async response behavior
- cancellation request persistence
- reconcile worker-lost state

**Step 2: Run test to verify it fails**

Run: `node --test tests/service.test.ts`
Expected: FAIL.

**Step 3: Write minimal implementation**

Implement service methods used by MCP tools:
- dispatch
- get
- list
- cancel
- publish blackboard
- list tmux targets
- reconcile status

**Step 4: Run test to verify it passes**

Run: `node --test tests/service.test.ts`
Expected: PASS.

### Task 9: Implement MCP server and stdio entrypoint

**Files:**
- Create: `src/server.ts`
- Create: `src/index.ts`
- Test: `tests/server.test.ts`

**Step 1: Write the failing test**

Cover:
- tool list exposure
- input validation failures
- dispatch/get/list tool wiring
- blackboard tool wiring

**Step 2: Run test to verify it fails**

Run: `node --test tests/server.test.ts`
Expected: FAIL.

**Step 3: Write minimal implementation**

Implement:
- MCP server class
- zod schemas
- stdio boot entrypoint

**Step 4: Run test to verify it passes**

Run: `node --test tests/server.test.ts`
Expected: PASS.

### Task 10: Add real integration test on a temporary repo

**Files:**
- Create: `tests/integration/dispatch.test.ts`

**Step 1: Write the failing test**

Create a temp git repo and verify:
- write task chooses isolated workspace
- task artifacts are created under `.cco/tasks/<taskId>`
- prompt file includes blackboard snapshot
- tmux launch command is planned correctly

Use fakes for process execution where real `acpx` calls would be unstable in CI.

**Step 2: Run test to verify it fails**

Run: `node --test tests/integration/dispatch.test.ts`
Expected: FAIL.

**Step 3: Write minimal implementation**

Adjust service/wiring as needed until the integration test passes.

**Step 4: Run test to verify it passes**

Run: `node --test tests/integration/dispatch.test.ts`
Expected: PASS.

### Task 11: Install dependencies and make the build work

**Files:**
- Modify: `package.json`
- Modify: source imports as needed

**Step 1: Write the failing test**

No new test. Use the existing build as the executable proof.

**Step 2: Run build to verify it fails**

Run: `pnpm install && pnpm build`
Expected: initial failure until dependency or config issues are fixed.

**Step 3: Write minimal implementation**

Install and wire:
- `@modelcontextprotocol/sdk`
- `zod`
- `typescript`
- `tsx`
- `@types/node`

**Step 4: Run build to verify it passes**

Run: `pnpm build`
Expected: PASS.

### Task 12: End-to-end manual verification

**Files:**
- No new code required unless verification reveals issues

**Step 1: Start the MCP server**

Run: `pnpm start`

**Step 2: Run a local smoke script or direct service invocation**

Dispatch:
- one read task against a temp directory
- one write task against a temp git repo

Verify:
- SQLite state created
- `.cco/tasks/<taskId>` artifacts created
- tmux pane exists
- result object is returned or pollable

**Step 3: If verification fails, add the minimal missing test first**

Reproduce the issue in `tests/integration/` before fixing production code.

**Step 4: Re-run the full verification suite**

Run:
- `node --test`
- `pnpm build`
- manual smoke check

Expected: all green and reproducible.
