# Result Handoff And Token Discipline Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a continuation-ready task handoff artifact and strengthen RTK-style progressive-disclosure rules so Claude can consume worker output cheaply and reliably.

**Architecture:** Keep the existing three-plane model intact. `MCP` remains the control plane, `.cco/skills` remains the knowledge plane, and tmux/status artifacts remain the observability plane. Add a normalized `handoff.json` artifact as the compact completion boundary between Codex workers and Claude, and publish an additional workflow capsule so worker prompts can stay small while still enforcing context/token discipline.

**Tech Stack:** TypeScript, Node.js, SQLite task store, tmux orchestration, MCP server, node:test

---

### Task 1: Save A Continuation-Ready Handoff Artifact

**Files:**
- Create: `src/result-handoff.ts`
- Modify: `src/types.ts`
- Modify: `src/paths.ts`
- Modify: `src/worker-runner.ts`
- Test: `tests/tmux-worker-smoke.test.ts`

**Step 1: Write the failing test**

Extend the smoke test so it expects:
- `.cco/tasks/<task>/handoff.json`
- normalized `changedFiles`
- continuation summary / recommended next prompt
- `resultPayloadPath` to point at `handoff.json`

**Step 2: Run test to verify it fails**

Run: `pnpm test -- --test-name-pattern "service can launch a real tmux-backed worker-runner using a fake acpx binary"`
Expected: FAIL because `handoff.json` does not exist yet.

**Step 3: Write minimal implementation**

Implement:
- `TaskHandoffArtifact` and normalized result payload types
- `handoffPath` in task artifacts
- result normalization that accepts both legacy `result.json` and richer future payloads
- `handoff.json` generation in `worker-runner.ts`

**Step 4: Run test to verify it passes**

Run: `pnpm test -- --test-name-pattern "service can launch a real tmux-backed worker-runner using a fake acpx binary"`
Expected: PASS

### Task 2: Expose Handoff Through Service And MCP

**Files:**
- Modify: `src/service.ts`
- Modify: `src/server.ts`
- Modify: `tests/service.test.ts`
- Modify: `tests/server.test.ts`

**Step 1: Write the failing test**

Add assertions that:
- waited dispatch returns `handoff`
- a new MCP tool exposes `handoff.json`
- reconcile prefers normalized handoff when present

**Step 2: Run test to verify it fails**

Run: `pnpm test -- --test-name-pattern "server lists the expected MCP tools|service publishes blackboard and dispatches a write task with durable artifacts"`
Expected: FAIL because the service/server do not expose handoff yet.

**Step 3: Write minimal implementation**

Implement:
- `getTaskHandoff(projectRoot, taskId)`
- `dispatchTask(...wait=true)` returning handoff when available
- MCP tool `get_codex_task_handoff`

**Step 4: Run test to verify it passes**

Run: `pnpm test -- --test-name-pattern "server lists the expected MCP tools|service publishes blackboard and dispatches a write task with durable artifacts"`
Expected: PASS

### Task 3: Strengthen RTK-Style Workflow / Token Discipline

**Files:**
- Modify: `src/shared-context.ts`
- Modify: `src/prompt-builder.ts`
- Modify: `tests/prompt-builder.test.ts`
- Modify: `README.md`

**Step 1: Write the failing test**

Add assertions that:
- shared context publishes a workflow/discipline capsule
- prompt explicitly asks for compact continuation-oriented output
- README documents `handoff.json` and the workflow capsule

**Step 2: Run test to verify it fails**

Run: `pnpm test -- --test-name-pattern "shared context publication writes current and versioned manifests with capsules|task prompt uses shared context manifest instead of inlining raw blackboard content"`
Expected: FAIL because the workflow capsule and compact output contract do not exist yet.

**Step 3: Write minimal implementation**

Implement:
- a static workflow capsule in `.cco/skills/.../capsules`
- updated prompt contract for low-noise verification / follow-up / continuation output
- README artifact documentation

**Step 4: Run test to verify it passes**

Run: `pnpm test -- --test-name-pattern "shared context publication writes current and versioned manifests with capsules|task prompt uses shared context manifest instead of inlining raw blackboard content"`
Expected: PASS

### Task 4: Final Regression

**Files:**
- Modify only if verification exposes regressions

**Step 1: Run focused suite**

Run: `pnpm test`
Expected: PASS

**Step 2: Run build**

Run: `pnpm build`
Expected: PASS

**Step 3: Summarize user-facing outcome**

Capture:
- new artifact paths
- MCP tool additions
- any remaining reliability gaps
