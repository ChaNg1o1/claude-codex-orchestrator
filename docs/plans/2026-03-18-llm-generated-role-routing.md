# LLM-Generated Role Routing Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add native-like team metadata, project-level role executor policy, and team runtime artifacts so Claude can generate roles while users choose which executor owns each role.

**Architecture:** Keep Claude as the only orchestrator. Store user-facing routing policy in `.claude/role-routing.json`, operational team state in `.cco/teams/<team>/`, and keep Codex execution on the existing durable tmux-backed runtime. Extend the `Agent` facade so `team_name` no longer fails and Codex teammates emit native-looking metadata and observability.

**Tech Stack:** TypeScript, Node.js, SQLite task store, tmux orchestration, MCP server, node:test

---

### Task 1: Add Role Policy And Team Runtime Paths

**Files:**
- Modify: `src/paths.ts`
- Modify: `src/types.ts`
- Test: `tests/paths.test.ts`

**Step 1: Write the failing test**

Add expectations for:

- `<projectRoot>/.claude/role-routing.json`
- `<projectRoot>/.cco/teams/<team>/config.json`
- `<projectRoot>/.cco/teams/<team>/task-list.json`
- `<projectRoot>/.cco/teams/<team>/mailbox.ndjson`

**Step 2: Run test to verify it fails**

Run: `pnpm test -- --test-name-pattern "paths"`
Expected: FAIL because the new resolvers do not exist.

**Step 3: Write minimal implementation**

Add path helpers such as:

```ts
export function resolveRoleRoutingConfigPath(projectRoot: string): string {
  return path.join(resolveProjectRoot(projectRoot), '.claude', 'role-routing.json')
}

export function resolveTeamRuntimeDir(projectRoot: string, teamName: string): string {
  return path.join(resolveProjectControlDir(projectRoot), 'teams', teamName)
}
```

Add type definitions for:

- `ExecutorKind`
- `CanonicalRoleKey`
- `RoleRoutingConfig`
- `TeamRuntimeConfig`
- `TeamTaskList`
- `TeamMailboxEvent`

**Step 4: Run test to verify it passes**

Run: `pnpm test -- --test-name-pattern "paths"`
Expected: PASS

**Step 5: Commit**

```bash
git add src/paths.ts src/types.ts tests/paths.test.ts
git commit -m "feat: add role routing and team runtime paths"
```

### Task 2: Implement Role Routing Config Load And Save

**Files:**
- Create: `src/role-routing.ts`
- Modify: `src/service.ts`
- Modify: `tests/service.test.ts`

**Step 1: Write the failing test**

Add service-level coverage for:

- missing config returns defaults
- saving executor mapping persists to `.claude/role-routing.json`
- reloading returns the saved mapping

**Step 2: Run test to verify it fails**

Run: `pnpm test -- --test-name-pattern "role routing|service"`
Expected: FAIL because no routing helpers exist.

**Step 3: Write minimal implementation**

Implement helpers like:

```ts
export function loadRoleRoutingConfig(projectRoot: string): RoleRoutingConfig { ... }
export function saveRoleRoutingConfig(projectRoot: string, config: RoleRoutingConfig): void { ... }
export function resolveExecutor(config: RoleRoutingConfig, roleKey: CanonicalRoleKey): ExecutorKind | null { ... }
```

Expose service methods:

```ts
getRoleRouting(projectRoot: string): RoleRoutingConfig
upsertRoleRouting(projectRoot: string, roleKey: CanonicalRoleKey, executor: ExecutorKind): RoleRoutingConfig
```

**Step 4: Run test to verify it passes**

Run: `pnpm test -- --test-name-pattern "role routing|service"`
Expected: PASS

**Step 5: Commit**

```bash
git add src/role-routing.ts src/service.ts tests/service.test.ts
git commit -m "feat: persist project role routing policy"
```

### Task 3: Extend Agent Input Schema For Team Metadata

**Files:**
- Modify: `src/server.ts`
- Modify: `tests/server.test.ts`

**Step 1: Write the failing test**

Add assertions that:

- `Agent` accepts `team_name` when `name` is also present
- `Agent` rejects `team_name` without `name`
- `Agent` accepts optional `role_key`, `executor`, and `team_goal`

**Step 2: Run test to verify it fails**

Run: `pnpm test -- --test-name-pattern "Agent facade"`
Expected: FAIL because `team_name` still hard-fails.

**Step 3: Write minimal implementation**

Update the schema with optional team fields and remove:

```ts
if (input.name || input.team_name) {
  throw new Error(...)
}
```

Replace with validation like:

```ts
if (input.team_name && !input.name) {
  throw new Error('name is required when team_name is provided')
}
```

**Step 4: Run test to verify it passes**

Run: `pnpm test -- --test-name-pattern "Agent facade"`
Expected: PASS

**Step 5: Commit**

```bash
git add src/server.ts tests/server.test.ts
git commit -m "feat: accept native-like team metadata on Agent facade"
```

### Task 4: Persist Team Runtime State On Codex Teammate Launch

**Files:**
- Create: `src/team-runtime.ts`
- Modify: `src/service.ts`
- Modify: `src/server.ts`
- Modify: `tests/service.test.ts`

**Step 1: Write the failing test**

Add a dispatch test that launches an `Agent` request with:

```json
{
  "cwd": "/tmp/demo",
  "prompt": "Review the patch.",
  "team_name": "default",
  "name": "reviewer",
  "role_key": "review",
  "executor": "codex"
}
```

Assert that:

- `.cco/teams/default/config.json` exists
- `.cco/teams/default/task-list.json` exists
- the teammate record stores name, role key, executor, and tmux target

**Step 2: Run test to verify it fails**

Run: `pnpm test -- --test-name-pattern "team runtime|service"`
Expected: FAIL because team runtime files are not written.

**Step 3: Write minimal implementation**

Implement:

```ts
ensureTeamRuntime(projectRoot, teamName)
recordTeamMemberLaunch(...)
recordTeamTask(...)
appendTeamMailboxEvent(...)
```

Call these from the teammate-aware `Agent` dispatch path after `dispatchTask()` succeeds.

**Step 4: Run test to verify it passes**

Run: `pnpm test -- --test-name-pattern "team runtime|service"`
Expected: PASS

**Step 5: Commit**

```bash
git add src/team-runtime.ts src/service.ts src/server.ts tests/service.test.ts
git commit -m "feat: record codex teammate runtime state"
```

### Task 5: Add Team-Aware Agent Facade Metadata And Results

**Files:**
- Modify: `src/agent-facade.ts`
- Modify: `src/types.ts`
- Modify: `src/server.ts`
- Modify: `tests/server.test.ts`

**Step 1: Write the failing test**

Add assertions that teammate launches return:

- `name`
- `team_name`
- `role_key`
- `executor`
- `is_splitpane`

in the `Agent`, `AgentStatus`, and `AgentResult` payloads.

**Step 2: Run test to verify it fails**

Run: `pnpm test -- --test-name-pattern "AgentStatus|AgentResult|Agent facade"`
Expected: FAIL because teammate metadata is not persisted or returned.

**Step 3: Write minimal implementation**

Extend `AgentFacadeMetadata` with team fields and update payload builders so they emit native-like fields.

Example:

```ts
teamName: string | null
memberName: string | null
roleKey: CanonicalRoleKey | null
executor: ExecutorKind | null
isSplitpane: boolean
```

**Step 4: Run test to verify it passes**

Run: `pnpm test -- --test-name-pattern "AgentStatus|AgentResult|Agent facade"`
Expected: PASS

**Step 5: Commit**

```bash
git add src/agent-facade.ts src/types.ts src/server.ts tests/server.test.ts
git commit -m "feat: return native-like teammate metadata"
```

### Task 6: Inject Compact Team Context Into Worker Prompts

**Files:**
- Modify: `src/prompt-builder.ts`
- Modify: `src/shared-context.ts`
- Modify: `src/worker-runner.ts`
- Modify: `tests/prompt-builder.test.ts`

**Step 1: Write the failing test**

Add assertions that teammate prompts include:

- team name
- teammate name
- canonical role key
- executor
- short role brief
- task-list and team-config references

without inlining large team state.

**Step 2: Run test to verify it fails**

Run: `pnpm test -- --test-name-pattern "task prompt"`
Expected: FAIL because team-aware prompt sections do not exist.

**Step 3: Write minimal implementation**

Add a compact section such as:

```md
Team context:
- Team: default
- Teammate: reviewer
- Role key: review
- Executor: codex
- Team config: .../.cco/teams/default/config.json
- Team task list: .../.cco/teams/default/task-list.json
```

Keep the existing progressive-disclosure rules unchanged.

**Step 4: Run test to verify it passes**

Run: `pnpm test -- --test-name-pattern "task prompt"`
Expected: PASS

**Step 5: Commit**

```bash
git add src/prompt-builder.ts src/shared-context.ts src/worker-runner.ts tests/prompt-builder.test.ts
git commit -m "feat: add compact team context to codex worker prompts"
```

### Task 7: Add Team-Aware Observability

**Files:**
- Modify: `src/worker-observability.ts`
- Modify: `src/worker-runner.ts`
- Modify: `tests/worker-observability.test.ts`
- Modify: `tests/tmux-worker-smoke.test.ts`

**Step 1: Write the failing test**

Add checks that pane and status output include:

- team name
- teammate name
- role key
- executor
- phase / recent activity

**Step 2: Run test to verify it fails**

Run: `pnpm test -- --test-name-pattern "worker observability|tmux-backed worker-runner"`
Expected: FAIL because team fields are absent from pane/status output.

**Step 3: Write minimal implementation**

Extend pane header and status snapshot writers with team-aware fields while keeping `progress.ndjson` raw.

**Step 4: Run test to verify it passes**

Run: `pnpm test -- --test-name-pattern "worker observability|tmux-backed worker-runner"`
Expected: PASS

**Step 5: Commit**

```bash
git add src/worker-observability.ts src/worker-runner.ts tests/worker-observability.test.ts tests/tmux-worker-smoke.test.ts
git commit -m "feat: surface team context in tmux observability"
```

### Task 8: Update Claude-Facing Docs And Local Agent Prompt

**Files:**
- Modify: `README.md`
- Modify: `examples/claude-code/codex-worker-agent.md`
- Modify: `/Users/chang1o/.claude/agents/codex-worker.md`

**Step 1: Write the failing doc/test expectation**

Add assertions or manual checks that docs explain:

- LLM-generated role labels vs canonical role keys
- project-level executor mapping
- teammate launch semantics
- mixed Claude/Codex routing expectations

**Step 2: Run the focused verification**

Run: `pnpm test -- --test-name-pattern "server lists the expected MCP tools|Agent facade"`
Expected: PASS after earlier tasks

**Step 3: Write minimal documentation and prompt updates**

Update the agent prompt so Claude:

- generates role labels
- maps each to a canonical role key
- looks up executor policy
- only calls `Agent` for Codex-owned roles
- uses compact role briefs

**Step 4: Verify manually**

Inspect the files and confirm the examples use the new fields consistently.

**Step 5: Commit**

```bash
git add README.md examples/claude-code/codex-worker-agent.md /Users/chang1o/.claude/agents/codex-worker.md
git commit -m "docs: describe llm-generated role routing and codex teammates"
```

### Task 9: Final Regression

**Files:**
- Modify only if verification exposes regressions

**Step 1: Run full tests**

Run: `pnpm test`
Expected: PASS

**Step 2: Run build**

Run: `pnpm build`
Expected: PASS

**Step 3: Smoke-check artifacts**

Verify that a teammate launch produces:

- `.claude/role-routing.json`
- `.cco/teams/<team>/config.json`
- `.cco/teams/<team>/task-list.json`
- `.cco/tasks/<task>/handoff.json`

**Step 4: Summarize remaining gaps**

Capture:

- what is natively aligned
- what remains approximate versus Anthropic internals
- any deferred mailbox/resume richness
