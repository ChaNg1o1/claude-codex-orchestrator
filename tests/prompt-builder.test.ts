import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'

import { loadBlackboardSnapshotFromPath, publishBlackboardSnapshot } from '../src/blackboard.js'
import { resolveTaskArtifacts } from '../src/paths.js'
import { buildTaskPrompt } from '../src/prompt-builder.js'
import { publishSharedContextArtifacts } from '../src/shared-context.js'

test('blackboard publication writes a versioned snapshot and refreshes latest.md', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-blackboard-'))

  try {
    const published = publishBlackboardSnapshot({
      projectRoot,
      version: 3,
      content: 'Shared facts:\n- API branch is frozen\n- reuse the existing auth helpers',
    })

    assert.equal(published.historyPath, path.join(projectRoot, '.cco', 'blackboard', 'history', '0003.md'))
    assert.equal(
      readFileSync(published.historyPath, 'utf8'),
      'Shared facts:\n- API branch is frozen\n- reuse the existing auth helpers'
    )
    assert.equal(
      readFileSync(path.join(projectRoot, '.cco', 'blackboard', 'latest.md'), 'utf8'),
      'Shared facts:\n- API branch is frozen\n- reuse the existing auth helpers'
    )
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('shared context publication writes current and versioned manifests with capsules', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-context-pack-'))

  try {
    const blackboard = publishBlackboardSnapshot({
      projectRoot,
      version: 4,
      content: [
        'Known facts:',
        '- Checkout timeout only appears on CI',
        '- Do not modify billing flows',
        '- Inspect src/checkout/runner.ts before touching helpers',
      ].join('\n'),
    })
    const published = publishSharedContextArtifacts({
      projectRoot,
      version: 4,
      content: readFileSync(blackboard.latestPath, 'utf8'),
      historyPath: blackboard.historyPath,
    })

    assert.equal(published.manifest.version, 4)
    assert.equal(
      published.manifestPath,
      path.join(projectRoot, '.cco', 'skills', 'current', 'manifest.json')
    )
    assert.match(
      readFileSync(path.join(projectRoot, '.cco', 'skills', 'current', 'capsules', 'summary.md'), 'utf8'),
      /Checkout timeout only appears on CI/
    )
    assert.match(
      readFileSync(path.join(projectRoot, '.cco', 'skills', 'history', '0004', 'capsules', 'references.md'), 'utf8'),
      /src\/checkout\/runner\.ts/
    )
    assert.match(
      readFileSync(path.join(projectRoot, '.cco', 'skills', 'current', 'capsules', 'workflow.md'), 'utf8'),
      /Open manifest\.json first/
    )
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('blackboard loader returns null only for missing files and throws on real read errors', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-blackboard-read-'))

  try {
    assert.equal(loadBlackboardSnapshotFromPath(path.join(projectRoot, 'missing.md')), null)

    const directoryPath = path.join(projectRoot, 'not-a-file')
    mkdirSync(directoryPath)

    assert.throws(
      () => loadBlackboardSnapshotFromPath(directoryPath),
      /EISDIR|illegal operation on a directory/i
    )
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('task prompt uses shared context manifest instead of inlining raw blackboard content', () => {
  const artifacts = resolveTaskArtifacts('/tmp/demo-repo', 'task-200')
  const prompt = buildTaskPrompt({
    taskId: 'task-200',
    title: 'Investigate flaky checkout test',
    instructions: 'Find the source of nondeterminism and fix it safely.',
    taskType: 'write',
    workspaceMode: 'isolated',
    workspacePath: '/tmp/demo-repo/.cco/worktrees/task-task-200',
    blackboardVersion: 4,
    sharedContextManifestPath: '/tmp/demo-repo/.cco/skills/current/manifest.json',
    sharedContextManifest: {
      schemaVersion: 1,
      kind: 'cco-shared-context',
      version: 4,
      generatedAt: '2026-03-17T00:00:00.000Z',
      source: {
        latestBlackboardPath: '/tmp/demo-repo/.cco/blackboard/latest.md',
        historyBlackboardPath: '/tmp/demo-repo/.cco/blackboard/history/0004.md',
      },
      retrievalPolicy: [
        'Start with manifest.json, then open only the capsule or raw snapshot you need.',
      ],
      capsules: [
        {
          id: 'summary',
          title: 'Summary',
          path: '/tmp/demo-repo/.cco/skills/current/capsules/summary.md',
          summary: ['Checkout timeout only appears on CI', 'Billing flows are frozen'],
          itemCount: 2,
        },
        {
          id: 'constraints',
          title: 'Constraints',
          path: '/tmp/demo-repo/.cco/skills/current/capsules/constraints.md',
          summary: ['Do not modify billing flows'],
          itemCount: 1,
        },
        {
          id: 'workflow',
          title: 'Workflow',
          path: '/tmp/demo-repo/.cco/skills/current/capsules/workflow.md',
          summary: ['Open manifest.json first, then only the capsule or raw artifact you actually need.'],
          itemCount: 4,
        },
      ],
      references: [
        {
          id: 'blackboard_latest',
          title: 'Latest blackboard snapshot',
          path: '/tmp/demo-repo/.cco/blackboard/latest.md',
          note: 'Use only when a capsule is insufficient.',
        },
      ],
    },
    agentFacade: {
      schemaVersion: 1,
      kind: 'cco-native-agent-request',
      agentId: 'agent-team-200',
      agentType: 'reviewer',
      description: 'Checkout review',
      prompt: 'Review the patch only.',
      runInBackground: true,
      model: null,
      cwd: '/tmp/demo-repo',
      taskType: 'read',
      name: 'checkout-reviewer',
      teamName: 'checkout',
      roleKey: 'review',
      executor: 'codex',
      teamGoal: 'Stabilize checkout with a mixed Claude and Codex team.',
      roleBrief: 'Review correctness, regressions, and missing tests only.',
      planModeRequired: true,
      color: 'cyan',
      collaborationContract: {
        schemaVersion: 1,
        sourceKind: 'subagent',
        contextBudget: 'minimal',
        summaryPreference: 'compact',
        defaultEscalationPath: 'capsule_then_raw',
      },
      lineage: {
        agentId: 'agent-team-200',
        parentAgentId: 'team-lead',
        rootAgentId: 'agent-team-200',
        depth: 1,
        sourceKind: 'subagent',
        roleName: 'review',
      },
      teamContext: {
        teamName: 'checkout',
        teamFilePath: '/tmp/demo-repo/.cco/teams/checkout',
        teamConfigPath: '/tmp/demo-repo/.cco/teams/checkout/config.json',
        taskListPath: '/tmp/demo-repo/.cco/teams/checkout/task-list.json',
        mailboxPath: '/tmp/demo-repo/.cco/teams/checkout/mailbox.ndjson',
        leadAgentId: 'team-lead',
        teammates: {
          'team-lead': {
            name: 'team-lead',
            agentType: 'team-lead',
            color: null,
            tmuxSessionName: null,
            tmuxWindowName: null,
            tmuxPaneId: null,
            cwd: '/tmp/demo-repo',
            spawnedAt: '2026-03-17T00:00:00.000Z',
            taskId: null,
            roleKey: null,
            executor: null,
            status: 'managed_externally',
            backendType: 'team-lead',
          },
          'agent-team-200': {
            name: 'checkout-reviewer',
            agentType: 'reviewer',
            color: 'cyan',
            tmuxSessionName: '(current)',
            tmuxWindowName: 'task-agent-team-1-review',
            tmuxPaneId: '%31',
            cwd: '/tmp/demo-repo',
            spawnedAt: '2026-03-17T00:00:00.000Z',
            taskId: 'task-agent-team-1',
            roleKey: 'review',
            executor: 'codex',
            status: 'running',
            backendType: 'codex',
          },
        },
      },
    },
    artifacts,
  })

  assert.match(prompt, /Task ID: task-200/)
  assert.match(prompt, /Workspace mode: isolated/)
  assert.match(prompt, /\/tmp\/demo-repo\/\.cco\/worktrees\/task-task-200/)
  assert.match(prompt, /Blackboard version: 4/)
  assert.match(prompt, /Collaboration contract:/)
  assert.match(prompt, /Team: checkout/)
  assert.match(prompt, /Source kind: subagent/)
  assert.match(prompt, /Context budget: minimal/)
  assert.match(prompt, /Agent: checkout-reviewer/)
  assert.match(prompt, /Canonical role: review/)
  assert.match(prompt, /Executor: codex/)
  assert.match(prompt, /Agent depth: 1/)
  assert.match(prompt, /Parent agent: team-lead/)
  assert.match(prompt, /Team goal: Stabilize checkout with a mixed Claude and Codex team\./)
  assert.match(prompt, /Role brief: Review correctness, regressions, and missing tests only\./)
  assert.match(prompt, /Mailbox path: \/tmp\/demo-repo\/\.cco\/teams\/checkout\/mailbox\.ndjson/)
  assert.match(prompt, /Active roster snapshot:/)
  assert.match(prompt, /team-lead \| team-lead \| team-lead \| managed_externally/)
  assert.match(prompt, /checkout-reviewer \| reviewer \| codex \| running/)
  assert.match(prompt, /Manifest: \/tmp\/demo-repo\/\.cco\/skills\/current\/manifest\.json/)
  assert.match(
    prompt,
    /Summary capsule: Checkout timeout only appears on CI \| Billing flows are frozen \(\/tmp\/demo-repo\/\.cco\/skills\/current\/capsules\/summary\.md\)/
  )
  assert.match(
    prompt,
    /Constraints capsule: Do not modify billing flows \(\/tmp\/demo-repo\/\.cco\/skills\/current\/capsules\/constraints\.md\)/
  )
  assert.match(
    prompt,
    /Workflow capsule: Open manifest\.json first, then only the capsule or raw artifact you actually need\. \(\/tmp\/demo-repo\/\.cco\/skills\/current\/capsules\/workflow\.md\)/
  )
  assert.match(
    prompt,
    /Raw references are withheld for minimal-budget workers; open manifest\.json and escalate to a specific reference only if capsule summaries are insufficient\./
  )
  assert.match(
    prompt,
    /Prefer TeamContext, MailboxDigest, and the default digest view from TeammateMailbox over opening raw runtime files\./
  )
  assert.match(prompt, /Use SendMessage only for concise, high-signal coordination\./)
  assert.match(
    prompt,
    /Read mailbox digests first; request TeammateMailbox mode=full only when the digest indicates you need more detail\./
  )
  assert.match(prompt, /If your context budget is minimal, do not proactively read raw blackboard snapshots or long logs\./)
  assert.match(prompt, /Treat the shared context package as read-only context\./)
  assert.match(prompt, /Default to capsule summaries and the handoff summary; escalate only when they are insufficient\./)
  assert.match(prompt, /Open manifest\.json first, then only the capsule or reference file you actually need\./)
  assert.match(prompt, /Prefer targeted reads and narrow searches over loading whole files or logs\./)
  assert.match(prompt, /Keep intermediate notes compact so Claude can continue from the handoff without replaying the whole task\./)
  assert.match(prompt, /Do not write task artifact files yourself/)
  assert.match(prompt, /Return your final structured outcome in your final assistant message, prefixed exactly with CCO_RESULT_JSON: \./)
  assert.match(prompt, /The runtime will persist the parsed result to .*result\.json, normalize it into .*handoff\.json, and derive .*summary\.md\./)
  assert.match(prompt, /Do not wrap the final JSON in code fences/)
  assert.match(prompt, /optional `changedFiles`, optional compact `verification`/)
  assert.match(prompt, /If you change files, summarize the exact edits and verification performed\./)
  assert.doesNotMatch(prompt, /Plan mode required:/)
  assert.doesNotMatch(prompt, /Current teammate registry:/)
  assert.doesNotMatch(prompt, /Latest blackboard snapshot: \/tmp\/demo-repo\/\.cco\/blackboard\/latest\.md/)
  assert.doesNotMatch(prompt, /Use `TeamContext` when you need a fresh view of the roster or task list\./)
  assert.doesNotMatch(prompt, /Use `TeammateMailbox` to read recent updates instead of tailing mailbox files directly\./)
  assert.doesNotMatch(prompt, /Write your final structured outcome to .*result\.json/)
  assert.doesNotMatch(prompt, /Write a concise human summary to .*summary\.md/)
  assert.doesNotMatch(prompt, /This verbose raw blackboard paragraph should never be inlined/)
})

test('expanded budget prompt keeps raw references visible for deeper investigation', () => {
  const artifacts = resolveTaskArtifacts('/tmp/demo-repo', 'task-201')
  const prompt = buildTaskPrompt({
    taskId: 'task-201',
    title: 'Deep investigation',
    instructions: 'Reconstruct the full failure path before proposing follow-up work.',
    taskType: 'read',
    workspaceMode: 'shared',
    workspacePath: '/tmp/demo-repo',
    blackboardVersion: 7,
    sharedContextManifestPath: '/tmp/demo-repo/.cco/skills/current/manifest.json',
    sharedContextManifest: {
      schemaVersion: 1,
      kind: 'cco-shared-context',
      version: 7,
      generatedAt: '2026-03-18T00:00:00.000Z',
      source: {
        latestBlackboardPath: '/tmp/demo-repo/.cco/blackboard/latest.md',
        historyBlackboardPath: '/tmp/demo-repo/.cco/blackboard/history/0007.md',
      },
      retrievalPolicy: [
        'Start with manifest.json, then open only the capsule or raw snapshot you need.',
      ],
      capsules: [
        {
          id: 'summary',
          title: 'Summary',
          path: '/tmp/demo-repo/.cco/skills/current/capsules/summary.md',
          summary: ['Checkout timeout only appears on CI'],
          itemCount: 1,
        },
      ],
      references: [
        {
          id: 'blackboard_latest',
          title: 'Latest blackboard snapshot',
          path: '/tmp/demo-repo/.cco/blackboard/latest.md',
          note: 'Use only when a capsule is insufficient.',
        },
      ],
    },
    agentFacade: {
      schemaVersion: 1,
      kind: 'cco-native-agent-request',
      agentId: 'agent-team-201',
      agentType: 'investigator',
      description: 'Deep investigation',
      prompt: 'Investigate all plausible failure paths.',
      runInBackground: true,
      model: null,
      cwd: '/tmp/demo-repo',
      taskType: 'read',
      name: 'checkout-investigator',
      teamName: 'checkout',
      roleKey: 'investigate',
      executor: 'codex',
      teamGoal: 'Stabilize checkout with a mixed Claude and Codex team.',
      roleBrief: 'Inspect deeper context before suggesting follow-up work.',
      planModeRequired: false,
      color: 'yellow',
      collaborationContract: {
        schemaVersion: 1,
        sourceKind: 'subagent',
        contextBudget: 'expanded',
        summaryPreference: 'compact',
        defaultEscalationPath: 'capsule_then_raw',
      },
      lineage: {
        agentId: 'agent-team-201',
        parentAgentId: 'team-lead',
        rootAgentId: 'agent-team-201',
        depth: 1,
        sourceKind: 'subagent',
        roleName: 'investigate',
      },
      teamContext: {
        teamName: 'checkout',
        teamFilePath: '/tmp/demo-repo/.cco/teams/checkout',
        teamConfigPath: '/tmp/demo-repo/.cco/teams/checkout/config.json',
        taskListPath: '/tmp/demo-repo/.cco/teams/checkout/task-list.json',
        mailboxPath: '/tmp/demo-repo/.cco/teams/checkout/mailbox.ndjson',
        leadAgentId: 'team-lead',
        teammates: {},
      },
    },
    artifacts,
  })

  assert.match(prompt, /Latest blackboard snapshot: \/tmp\/demo-repo\/\.cco\/blackboard\/latest\.md/)
  assert.doesNotMatch(
    prompt,
    /Raw references are withheld for minimal-budget workers; open manifest\.json and escalate to a specific reference only if capsule summaries are insufficient\./
  )
})

test('job worker prompt suppresses interactive team coordination overhead', () => {
  const artifacts = resolveTaskArtifacts('/tmp/demo-repo', 'task-202')
  const prompt = buildTaskPrompt({
    taskId: 'task-202',
    title: 'Run narrow batch worker',
    instructions: 'Apply one narrow change and stop.',
    taskType: 'write',
    workspaceMode: 'isolated',
    workspacePath: '/tmp/demo-repo/.cco/worktrees/task-task-202',
    blackboardVersion: 10,
    sharedContextManifestPath: '/tmp/demo-repo/.cco/skills/current/manifest.json',
    sharedContextManifest: {
      schemaVersion: 1,
      kind: 'cco-shared-context',
      version: 10,
      generatedAt: '2026-03-18T00:00:00.000Z',
      source: {
        latestBlackboardPath: '/tmp/demo-repo/.cco/blackboard/latest.md',
        historyBlackboardPath: '/tmp/demo-repo/.cco/blackboard/history/0010.md',
      },
      retrievalPolicy: ['Start with manifest.json.'],
      capsules: [
        {
          id: 'summary',
          title: 'Summary',
          path: '/tmp/demo-repo/.cco/skills/current/capsules/summary.md',
          summary: ['One narrow change only'],
          itemCount: 1,
        },
      ],
      references: [
        {
          id: 'blackboard_latest',
          title: 'Latest blackboard snapshot',
          path: '/tmp/demo-repo/.cco/blackboard/latest.md',
          note: 'Use only when a capsule is insufficient.',
        },
      ],
    },
    agentFacade: {
      schemaVersion: 1,
      kind: 'cco-native-agent-request',
      agentId: 'agent-job-202',
      agentType: 'batch-worker',
      description: 'Run narrow batch worker',
      prompt: 'Apply one narrow change and stop.',
      runInBackground: true,
      model: null,
      cwd: '/tmp/demo-repo',
      taskType: 'write',
      name: null,
      teamName: 'checkout',
      roleKey: 'implement',
      executor: 'codex',
      teamGoal: 'Stabilize checkout',
      roleBrief: 'Do one narrow change only.',
      planModeRequired: false,
      color: null,
      collaborationContract: {
        schemaVersion: 1,
        sourceKind: 'job_worker',
        contextBudget: 'minimal',
        summaryPreference: 'compact',
        defaultEscalationPath: 'capsule_then_raw',
      },
      lineage: {
        agentId: 'agent-job-202',
        parentAgentId: null,
        rootAgentId: 'agent-root',
        depth: 0,
        sourceKind: 'job_worker',
        roleName: 'implement',
      },
      teamContext: {
        teamName: 'checkout',
        teamFilePath: '/tmp/demo-repo/.cco/teams/checkout',
        teamConfigPath: '/tmp/demo-repo/.cco/teams/checkout/config.json',
        taskListPath: '/tmp/demo-repo/.cco/teams/checkout/task-list.json',
        mailboxPath: '/tmp/demo-repo/.cco/teams/checkout/mailbox.ndjson',
        leadAgentId: 'team-lead',
        teammates: {},
      },
    },
    artifacts,
  })

  assert.match(prompt, /Delegation profile: job_worker/)
  assert.match(prompt, /Team metadata is intentionally suppressed for job workers/)
  assert.doesNotMatch(prompt, /Collaboration contract:/)
  assert.doesNotMatch(prompt, /Active roster snapshot:/)
  assert.doesNotMatch(prompt, /Mailbox path:/)
  assert.doesNotMatch(prompt, /Read mailbox digests first/)
})
