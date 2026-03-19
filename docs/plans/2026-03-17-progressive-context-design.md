# Progressive Context Design

## Problem

The original orchestrator serialized the full shared blackboard directly into every worker prompt. That was simple, but it had three costs:

1. it wasted tokens on repeated context the worker might never need
2. it reduced effective context window for the real task
3. it pushed the system toward an MCP-style "dump everything up front" model instead of Claude Skills / RTK-style progressive disclosure

## Goal

Keep Claude as the only orchestrator, but move worker startup context to a small, inspectable, disk-backed knowledge pack:

- `MCP` stays the control plane
- `.cco/skills` becomes the knowledge plane
- the worker prompt becomes a compact index, not a full snapshot

## Chosen approach

Use a deterministic local context pack derived from each published blackboard version:

- authoritative source remains `.cco/blackboard/latest.md` plus versioned history
- publish a matching `.cco/skills/current/manifest.json`
- store versioned copies under `.cco/skills/history/<version>/`
- generate three small capsules:
  - `summary.md`
  - `constraints.md`
  - `references.md`

The prompt includes:

- task metadata
- shared-context manifest path
- short capsule summaries
- raw blackboard paths only as fallback references
- explicit token-discipline rules

## Why this approach

Compared with keeping the old inline-blackboard prompt:

- much smaller initial prompt
- more inspectable and debuggable than hidden summarization
- deterministic and reproducible without extra model calls
- compatible with existing MCP surface and task store

Compared with adding a full retrieval subsystem or secondary agent:

- lower complexity
- no new runtime dependency
- no extra coordination layer

## Data layout

```text
.cco/
  blackboard/
    latest.md
    history/0001.md
  skills/
    current/
      manifest.json
      capsules/
        summary.md
        constraints.md
        references.md
    history/
      0001/
        manifest.json
        capsules/
```

## Retrieval policy

Workers are instructed to:

1. read `manifest.json` first
2. use capsule summaries as default context
3. open raw blackboard snapshots only when capsules are insufficient
4. prefer narrow commands such as `rg`, `sed -n`, `git diff --stat`, and `git status --short`
5. rerun overly broad commands with tighter scopes

## Reliability considerations

- blackboard remains the source of truth
- context pack is deterministic and can be regenerated from the latest snapshot
- versioned context-pack history stays aligned with blackboard versions
- request artifacts record manifest/capsule metadata for debugging

## Verification

- prompt-builder test verifies prompts reference the manifest instead of raw blackboard text
- service test verifies dispatch artifacts include shared-context metadata
- path tests verify stable `.cco/skills` layout
- full `pnpm test` and `pnpm build` must pass
