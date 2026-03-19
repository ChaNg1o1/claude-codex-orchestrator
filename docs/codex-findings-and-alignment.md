# Codex Reverse-Engineering Findings For Claude/Codex Alignment

**Date:** 2026-03-18

## Summary

We inspected the published `@openai/codex` npm package, the shipped macOS arm64 binary, and the upstream open-source Codex repository to understand how to align this orchestrator more deeply with Codex while preserving Claude Code compatibility and improving token efficiency.

The key conclusion is:

- The npm package is only a thin launcher.
- The real CLI implementation lives in a native Rust binary.
- The binary and open-source source tree both confirm that Codex is organized around a **thread-backed agent runtime**, a **multi-agent control plane**, and a **tool-driven collaboration surface**.
- For this project, the highest-value alignment target is **protocol and lifecycle compatibility**, not literal reimplementation of Codex internals.

---

## What We Actually Inspected

### Published npm package

Package inspected:

- `@openai/codex@0.115.0`

Findings:

- `bin/codex.js` is a launcher that resolves a platform-specific package and execs the native binary.
- The platform package for macOS arm64 contains:
  - `vendor/aarch64-apple-darwin/codex/codex`
  - `vendor/aarch64-apple-darwin/path/rg`

Relevant launcher behavior:

- selects target triple from `process.platform` and `process.arch`
- resolves an optional dependency like `@openai/codex-darwin-arm64`
- prepends bundled helper binaries to `PATH`
- spawns the native `codex` executable and forwards signals

Implication:

- reverse engineering the npm wrapper itself is not useful beyond confirming packaging and entrypoint behavior
- meaningful alignment must come from the native binary and the Rust source tree

---

## Binary-Level Findings

### Binary format

The shipped binary is:

- Mach-O 64-bit executable arm64
- roughly 102 MB on macOS arm64

### radare2 findings

Using `r2` against the native binary confirmed that the release binary still preserves many Rust symbol names.

High-signal symbol groups observed:

- `codex_core::agent::control::*`
- `codex_core::agent::role::*`
- `codex_core::agent::status::*`
- `codex_core::thread_manager::*`
- `codex_core::tools::handlers::multi_agents::*`
- `codex_core::tools::handlers::agent_jobs::*`
- `codex_core::config::agent_roles::*`
- `codex_core::external_agent_config::*`

Representative symbol examples:

- `codex_core::thread_manager::ThreadManager::agent_control`
- `codex_core::tools::handlers::multi_agents::build_agent_spawn_config`
- `codex_core::tools::handlers::multi_agents::build_agent_resume_config`
- `codex_core::tools::handlers::agent_jobs::build_worker_prompt`
- `codex_core::config::agent_roles::parse_agent_role_file_contents`
- `codex_core::client::ModelClient::build_subagent_headers`

Implication:

- the native binary strongly corroborates the source-level model of Codex as a thread-based multi-agent system
- `radare2` is useful for binary/source consistency checks, but the open-source Rust code is the primary source of truth

---

## Source-Level Findings From The Open-Source Codex Repo

Repository inspected:

- `https://github.com/openai/codex`

Primary workspace:

- `codex-rs/`

The highest-value crates and files for our purposes were:

- `codex-rs/core/src/agent/control.rs`
- `codex-rs/core/src/thread_manager.rs`
- `codex-rs/core/src/tools/handlers/multi_agents/*.rs`
- `codex-rs/core/src/tools/handlers/agent_jobs.rs`
- `codex-rs/core/src/tools/spec.rs`
- `codex-rs/core/src/config/agent_roles.rs`
- `codex-rs/protocol/src/protocol.rs`
- `codex-rs/state/src/*`

---

## Codex Runtime Model

### 1. Agent == thread-backed session

Codex does not appear to model agents as a separate top-level runtime primitive independent of threads.

Instead:

- each agent is effectively a thread-backed Codex session
- `ThreadManager` owns live thread registration and lifecycle
- `AgentControl` acts as the control plane on top of thread management

This means the most faithful conceptual mapping is:

- **thread** = execution instance
- **agent** = thread with lineage, role, and collaboration semantics

### 2. Parent/child relationships are expressed through source metadata

Codex uses structured source metadata rather than a standalone team tree object.

Important protocol concepts include:

- `SessionSource`
- `SubAgentSource`
- thread spawn depth
- parent thread id
- nickname / role metadata

This is important because it means Codex agent hierarchy is encoded as **lineage metadata**, not only as UI state.

### 3. Multi-agent behavior is tool-driven

The collaboration surface is exposed through tools, not a separate ad hoc subsystem.

Important tool handlers:

- spawn agent
- send input
- wait for agent
- close agent
- resume agent
- spawn workers on CSV
- report agent job result

This is a crucial design clue for this project:

- the best alignment target is a **Claude-facing tool surface that maps cleanly onto Codex execution semantics**

---

## Collaboration Semantics We Should Mirror

### Spawn

Codex child spawn logic applies several layers:

1. parent effective config
2. runtime overrides from the current turn
3. role-specific config
4. optional model / reasoning overrides
5. depth limits and collab feature suppression

Implication for this project:

- our `Agent` facade should not just launch a task
- it should preserve explicit lineage and role-aware runtime metadata

### Wait

Codex supports waiting for agent terminal states through explicit lifecycle tracking.

Implication:

- `AgentWait` should reflect agent-native lifecycle semantics, not only task polling

### Resume

Codex has a real resume concept tied to persisted rollout/session state.

Implication:

- resumability should be modeled as a first-class part of the agent contract and handoff path

### Close

Codex explicitly distinguishes shutdown/close from mere completion.

Implication:

- closed/resumable/terminal states should remain distinct in our synthetic native-like API

---

## Batch Workers vs Interactive Subagents

One especially useful Codex finding is that it distinguishes two important classes of delegated work:

### Interactive subagents

These are regular child agents with parent-child collaboration semantics.

Characteristics:

- parent lineage
- role metadata
- explicit collaboration lifecycle
- completion notifications back to the parent flow

### Batch/job workers

These are durable worker-style agents used for bulk execution.

Characteristics:

- persistent job/item state
- explicit result reporting contract
- stronger separation between runtime completion and durable result completion

Implication for this project:

- we should not treat all delegated tasks as one uniform thing
- at minimum, we should distinguish:
  - direct agent
  - subagent
  - team member
  - job worker

That is exactly why this project now carries `AgentSourceKind` in its metadata model.

---

## Protocol Findings

Codex’s Rust protocol layer shows a structured event model with clear lifecycle events and collaboration events.

Important categories observed in the protocol:

- turn started / complete / aborted
- item started / completed
- reasoning / message deltas
- tool begin/end events
- collaboration spawn / interaction / wait / close / resume events

Implication:

- a native-like facade should expose a stable **lifecycle event stream**
- event consumers should not need to parse raw pane logs for coordination state

This project already had synthetic lifecycle events; our alignment work extends them with:

- source kind
- parent agent id
- root agent id
- depth
- context budget

This is the right direction.

---

## Config And Role Findings

Codex roles are not merely labels.

They behave like config overlays with metadata such as:

- description
- nickname candidates
- role config fragments
- model/reasoning constraints in some cases

Implication:

- canonical role information should remain explicit in this project
- role metadata should shape both routing and token budget defaults

This directly informed the addition of:

- role-aware context budget defaults
- lineage + role naming in the collaboration contract

---

## Token Efficiency Findings

The most important practical takeaway is that Codex itself is not optimized by dumping everything into every prompt. The architecture implies selective context transfer.

For this project, the best token-efficiency strategy is:

### 1. Treat collaboration as a contract, not a transcript

Agents should exchange:

- lineage
- role
- executor
- compact summary
- compact continuation
- selected context references

They should not exchange full raw workspace or mailbox state by default.

### 2. Use progressive disclosure for shared context

This project already had a strong design here:

- manifest
- summary capsule
- constraints capsule
- references capsule
- workflow capsule
- raw blackboard only on escalation

This maps very well onto the “capsule first, raw later” behavior we want.

### 3. Keep handoffs continuation-ready and compact

A continuation artifact should be small enough that Claude can resume without replaying the whole task.

This directly motivated the tighter continuation/handoff contract now in the codebase.

### 4. Summarize mailbox state before consuming it

If team collaboration is stored as ndjson mailbox events, agents should default to a digest, not full history replay.

This directly motivated the new mailbox digest support.

---

## What We Changed In This Project Based On These Findings

The following implementation decisions were directly informed by the Codex investigation:

### Agent metadata now carries explicit collaboration semantics

Added concepts:

- `AgentSourceKind`
- `AgentLineage`
- `CollaborationContract`
- `ContextBudgetPolicy`

Rationale:

- Codex models hierarchy and delegation through source/lineage metadata
- our facade should do the same

### Lifecycle events now include lineage and budget fields

Added synthetic event metadata such as:

- `source_kind`
- `parent_agent_id`
- `root_agent_id`
- `depth`
- `context_budget`

Rationale:

- this makes the event stream more like a real collaboration protocol
- callers can reason about subagents without opening raw task files

### Prompt generation was tightened around a collaboration contract

Prompt changes now emphasize:

- source kind
- depth
- context budget
- parent agent identity
- capsule-first retrieval
- compact intermediate state

Rationale:

- Codex alignment matters more at the semantic layer than at the exact phrase layer
- prompt bloat is the enemy of both token efficiency and clean delegation

### Handoff/continuation has been made more compact

Continuation behavior now prefers:

- short summary
- small context path sets
- narrower next-step prompts

Rationale:

- Claude should continue from a compact contract, not a full replay

### Team mailbox digest support was added

The system can now build a mailbox digest that summarizes:

- latest summaries
- likely unread-like items
- shutdown/decision-needed signals

Rationale:

- digest-first collaboration is much cheaper than replaying mailbox history

---

## Practical Alignment Guidance Going Forward

### We should keep doing

- Claude-native control surface
- Codex-native execution substrate
- compact result/handoff contracts
- capsule-first context loading
- digest-first team coordination

### We should avoid

- stuffing raw blackboard snapshots into prompts by default
- turning every delegated task into an unstructured transcript replay
- coupling team UX directly to raw mailbox/event files
- trying to clone every Codex internal implementation detail literally

### The right abstraction boundary

The best boundary for this repository is:

- **Claude-facing API and orchestration semantics remain primary**
- **Codex execution semantics inform runtime contracts and metadata design**
- **token efficiency is enforced through manifest/capsule/handoff discipline**

---

## Recommended Next Steps

1. Continue migrating remaining tests to the new collaboration-contract prompt wording.
2. Expand digest-first consumption in `TeamContext` and `TeammateMailbox` clients.
3. Consider a dedicated `MailboxDigest` tool if team workflows begin to rely on digests heavily.
4. Keep lineage metadata stable and versioned; it is now part of the de facto protocol surface.
5. If we later add richer resume/close semantics, model them at the agent contract layer first rather than at the raw tmux/task layer.

---

## Bottom Line

Codex is best understood as:

- a native Rust CLI
- built around thread-backed sessions
- with a control plane for multi-agent delegation
- and a tool-driven collaboration protocol

For this orchestrator, the correct response is not to reproduce Codex internals mechanically, but to align with its **delegation semantics, lifecycle model, and context discipline**.

That is the path that gives us:

- better Claude/Codex interoperability
- cleaner agent contracts
- lower token usage
- better continuation quality
