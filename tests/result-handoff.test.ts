import test from 'node:test'
import assert from 'node:assert/strict'

import { createAgentFacadeMetadata } from '../src/agent-facade.js'
import { buildTaskHandoffArtifact } from '../src/result-handoff.js'

test('handoff includes compact parent notification for interactive subagents', () => {
  const metadata = createAgentFacadeMetadata({
    agentId: 'agent-sub-1',
    agentType: 'reviewer',
    description: 'Review the final patch',
    prompt: 'Review the final patch for regressions only.',
    runInBackground: true,
    model: null,
    cwd: '/tmp/demo',
    taskType: 'read',
    name: 'checkout-reviewer',
    teamName: 'checkout',
    roleKey: 'review',
    executor: 'codex',
    teamGoal: 'Stabilize checkout',
    roleBrief: 'Review correctness only.',
    lineage: {
      parentAgentId: 'agent-parent',
      rootAgentId: 'agent-root',
      depth: 1,
      sourceKind: 'subagent',
      roleName: 'review',
    },
    collaborationContract: {
      sourceKind: 'subagent',
      contextBudget: 'minimal',
    },
  })

  const handoff = buildTaskHandoffArtifact({
    task: {
      taskId: 'task-sub-1',
      title: 'Review final patch',
      instructions: 'Review final patch for regressions only.',
      taskType: 'read',
      workspaceMode: 'shared',
      status: 'succeeded',
      workspacePath: '/tmp/demo',
      blackboardVersion: 3,
      acpxSessionName: 'task-sub-1',
      tmuxSession: 'cco-test',
      tmuxWindow: 'task-sub-1',
      tmuxPane: '%1',
      resultSummary: null,
      resultPayloadPath: null,
      errorCode: null,
      errorMessage: null,
      createdAt: '2026-03-18T00:00:00.000Z',
      updatedAt: '2026-03-18T00:01:00.000Z',
      startedAt: '2026-03-18T00:00:10.000Z',
      finishedAt: '2026-03-18T00:01:00.000Z',
    },
    artifacts: {
      taskDir: '/tmp/demo/.cco/tasks/task-sub-1',
      requestPath: '/tmp/demo/.cco/tasks/task-sub-1/request.json',
      promptPath: '/tmp/demo/.cco/tasks/task-sub-1/prompt.md',
      preflightPath: '/tmp/demo/.cco/tasks/task-sub-1/preflight.json',
      progressPath: '/tmp/demo/.cco/tasks/task-sub-1/progress.ndjson',
      agentEventsPath: '/tmp/demo/.cco/tasks/task-sub-1/agent-events.ndjson',
      paneLogPath: '/tmp/demo/.cco/tasks/task-sub-1/pane.log',
      statusPath: '/tmp/demo/.cco/tasks/task-sub-1/status.json',
      resultPath: '/tmp/demo/.cco/tasks/task-sub-1/result.json',
      handoffPath: '/tmp/demo/.cco/tasks/task-sub-1/handoff.json',
      patchPath: '/tmp/demo/.cco/tasks/task-sub-1/patch.diff',
      summaryPath: '/tmp/demo/.cco/tasks/task-sub-1/summary.md',
    },
    result: {
      status: 'succeeded',
      summary: 'Patch review completed without new findings.',
      changedFiles: [],
      verification: [{ command: 'npm test', status: 'passed' }],
      openQuestions: ['Should Claude merge immediately?'],
      followUpSuggestions: ['Merge after a final human skim.'],
    },
    detectedChangedFiles: [],
    sharedContextManifestPath: '/tmp/demo/.cco/skills/current/manifest.json',
    patchAvailable: false,
    metadata,
  })

  assert.equal(handoff.collaboration.sourceKind, 'subagent')
  assert.equal(handoff.collaboration.parentAgentId, 'agent-parent')
  assert.equal(handoff.collaboration.parentNotification?.recipientAgentId, 'agent-parent')
  assert.equal(handoff.collaboration.parentNotification?.taskId, 'task-sub-1')
  assert.equal(
    handoff.collaboration.parentNotification?.handoffPath,
    '/tmp/demo/.cco/tasks/task-sub-1/handoff.json'
  )
  assert.equal(
    handoff.collaboration.parentNotification?.summary,
    'review succeeded: Patch review completed without new findings.'
  )
  assert.equal(
    handoff.collaboration.parentNotification?.continuationSummary,
    'Patch review completed without new findings.'
  )
  assert.equal(
    handoff.collaboration.parentNotification?.recommendedNextPrompt,
    'Continue from /tmp/demo/.cco/tasks/task-sub-1/handoff.json. Review the task handoff only if the summary is insufficient, then dispatch a narrower follow-up task.'
  )
  assert.deepEqual(handoff.collaboration.parentNotification?.openQuestions, [
    'Should Claude merge immediately?',
  ])
  assert.deepEqual(handoff.collaboration.parentNotification?.followUpSuggestions, [
    'Merge after a final human skim.',
  ])
  assert.deepEqual(handoff.collaboration.parentNotification?.resumeHint, {
    resumable: false,
    nextAction: 'Inspect the compact handoff and continue orchestration from the parent agent.',
  })
})

test('handoff trims continuation context paths for minimal-budget interactive subagents', () => {
  const metadata = createAgentFacadeMetadata({
    agentId: 'agent-sub-budget-1',
    agentType: 'reviewer',
    description: 'Review the patch',
    prompt: 'Review the patch for regressions only.',
    runInBackground: true,
    model: null,
    cwd: '/tmp/demo',
    taskType: 'read',
    name: 'checkout-reviewer',
    teamName: 'checkout',
    roleKey: 'review',
    executor: 'codex',
    lineage: {
      parentAgentId: 'agent-parent',
      rootAgentId: 'agent-root',
      depth: 1,
      sourceKind: 'subagent',
      roleName: 'review',
    },
    collaborationContract: {
      sourceKind: 'subagent',
      contextBudget: 'minimal',
    },
  })

  const handoff = buildTaskHandoffArtifact({
    task: {
      taskId: 'task-sub-budget-1',
      title: 'Review the patch',
      instructions: 'Review the patch for regressions only.',
      taskType: 'read',
      workspaceMode: 'shared',
      status: 'failed',
      workspacePath: '/tmp/demo',
      blackboardVersion: 5,
      acpxSessionName: 'task-sub-budget-1',
      tmuxSession: 'cco-test',
      tmuxWindow: 'task-sub-budget-1',
      tmuxPane: '%5',
      resultSummary: null,
      resultPayloadPath: null,
      errorCode: null,
      errorMessage: null,
      createdAt: '2026-03-19T00:00:00.000Z',
      updatedAt: '2026-03-19T00:01:00.000Z',
      startedAt: '2026-03-19T00:00:10.000Z',
      finishedAt: '2026-03-19T00:01:00.000Z',
    },
    artifacts: {
      taskDir: '/tmp/demo/.cco/tasks/task-sub-budget-1',
      requestPath: '/tmp/demo/.cco/tasks/task-sub-budget-1/request.json',
      promptPath: '/tmp/demo/.cco/tasks/task-sub-budget-1/prompt.md',
      preflightPath: '/tmp/demo/.cco/tasks/task-sub-budget-1/preflight.json',
      progressPath: '/tmp/demo/.cco/tasks/task-sub-budget-1/progress.ndjson',
      agentEventsPath: '/tmp/demo/.cco/tasks/task-sub-budget-1/agent-events.ndjson',
      paneLogPath: '/tmp/demo/.cco/tasks/task-sub-budget-1/pane.log',
      statusPath: '/tmp/demo/.cco/tasks/task-sub-budget-1/status.json',
      resultPath: '/tmp/demo/.cco/tasks/task-sub-budget-1/result.json',
      handoffPath: '/tmp/demo/.cco/tasks/task-sub-budget-1/handoff.json',
      patchPath: '/tmp/demo/.cco/tasks/task-sub-budget-1/patch.diff',
      summaryPath: '/tmp/demo/.cco/tasks/task-sub-budget-1/summary.md',
    },
    result: {
      status: 'failed',
      summary: 'The review found a blocker and needs a narrower follow-up.',
    },
    detectedChangedFiles: [],
    sharedContextManifestPath: '/tmp/demo/.cco/skills/current/manifest.json',
    patchAvailable: false,
    metadata,
  })

  assert.equal(handoff.collaboration.contextBudget, 'minimal')
  assert.ok(handoff.continuation.contextPaths.length <= 2)
  assert.equal(
    handoff.continuation.contextPaths.includes('/tmp/demo/.cco/tasks/task-sub-budget-1/result.json'),
    false
  )
})

test('handoff stays compact for job workers and omits parent notification', () => {
  const metadata = createAgentFacadeMetadata({
    agentId: 'agent-job-1',
    agentType: 'batch-worker',
    description: 'Run a narrow batch job',
    prompt: 'Apply one narrow fix and report the result.',
    runInBackground: true,
    model: null,
    cwd: '/tmp/demo',
    taskType: 'write',
    roleKey: 'implement',
    executor: 'codex',
    lineage: {
      rootAgentId: 'agent-root',
      depth: 0,
      sourceKind: 'job_worker',
    },
    collaborationContract: {
      sourceKind: 'job_worker',
      contextBudget: 'minimal',
    },
  })

  const handoff = buildTaskHandoffArtifact({
    task: {
      taskId: 'task-job-1',
      title: 'Run a narrow batch job',
      instructions: 'Apply one narrow fix and report the result.',
      taskType: 'write',
      workspaceMode: 'isolated',
      status: 'failed',
      workspacePath: '/tmp/demo/.cco/worktrees/task-job-1',
      blackboardVersion: 9,
      acpxSessionName: 'task-job-1',
      tmuxSession: 'cco-test',
      tmuxWindow: 'task-job-1',
      tmuxPane: '%9',
      resultSummary: null,
      resultPayloadPath: null,
      errorCode: null,
      errorMessage: null,
      createdAt: '2026-03-18T00:00:00.000Z',
      updatedAt: '2026-03-18T00:01:00.000Z',
      startedAt: '2026-03-18T00:00:10.000Z',
      finishedAt: '2026-03-18T00:01:00.000Z',
    },
    artifacts: {
      taskDir: '/tmp/demo/.cco/tasks/task-job-1',
      requestPath: '/tmp/demo/.cco/tasks/task-job-1/request.json',
      promptPath: '/tmp/demo/.cco/tasks/task-job-1/prompt.md',
      preflightPath: '/tmp/demo/.cco/tasks/task-job-1/preflight.json',
      progressPath: '/tmp/demo/.cco/tasks/task-job-1/progress.ndjson',
      agentEventsPath: '/tmp/demo/.cco/tasks/task-job-1/agent-events.ndjson',
      paneLogPath: '/tmp/demo/.cco/tasks/task-job-1/pane.log',
      statusPath: '/tmp/demo/.cco/tasks/task-job-1/status.json',
      resultPath: '/tmp/demo/.cco/tasks/task-job-1/result.json',
      handoffPath: '/tmp/demo/.cco/tasks/task-job-1/handoff.json',
      patchPath: '/tmp/demo/.cco/tasks/task-job-1/patch.diff',
      summaryPath: '/tmp/demo/.cco/tasks/task-job-1/summary.md',
    },
    result: {
      status: 'failed',
      summary: 'The batch job hit a workspace conflict.',
    },
    detectedChangedFiles: ['README.md'],
    sharedContextManifestPath: '/tmp/demo/.cco/skills/current/manifest.json',
    patchAvailable: true,
    metadata,
  })

  assert.equal(handoff.collaboration.sourceKind, 'job_worker')
  assert.equal(handoff.collaboration.parentNotification, null)
  assert.ok(handoff.continuation.contextPaths.length <= 2)
  assert.match(
    handoff.continuation.recommendedNextPrompt ?? '',
    /dispatching the next narrow job worker/
  )
})
