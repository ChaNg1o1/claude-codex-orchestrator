import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createAgentFacadeMetadata } from '../src/agent-facade.js'
import { AgentFacade, type ServiceLike } from '../src/facade.js'
import { resolveStateDbPath, resolveTaskArtifacts } from '../src/paths.js'
import { TaskStore } from '../src/store.js'
import { recordTeamMemberLaunch, recordTeamTaskCompletion } from '../src/team-runtime.js'

function mockService(overrides: Partial<ServiceLike> = {}): ServiceLike {
  return {
    dispatchTask: async () => { throw new Error('not used') },
    getTask: () => null,
    getTaskHandoff: () => null,
    listTasks: () => [],
    publishSharedContext: async () => { throw new Error('not used') },
    getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
    cancelTask: async () => { throw new Error('not used') },
    killWorkerPane: async () => { throw new Error('not used') },
    listTmuxTargets: () => [],
    reconcileTask: async () => { throw new Error('not used') },
    ...overrides,
  }
}

test('facade dispatch rejects incomplete teammate routing metadata', async () => {
  const facade = new AgentFacade(mockService())

  await assert.rejects(
    () =>
      facade.dispatch({
        cwd: '/tmp/demo',
        prompt: 'Review the patch.',
        team_name: 'checkout',
      }),
    /name is required when team_name is provided/
  )
})

test('facade dispatch returns async launch payload with correct metadata', async () => {
  let capturedInput: any = null
  const facade = new AgentFacade(mockService({
    dispatchTask: async (input) => {
      capturedInput = input
      return {
        task: {
          taskId: 'task-agent-1',
          title: input.title,
          instructions: input.instructions,
          taskType: input.taskType,
          workspaceMode: 'isolated',
          status: 'launching',
          workspacePath: `${input.projectRoot}/.cco/worktrees/task-agent-1`,
          blackboardVersion: 0,
          acpxSessionName: 'task-agent-1',
          tmuxSession: 'cco-test',
          tmuxWindow: 'task-agent-1',
          tmuxPane: '%22',
          resultSummary: null,
          resultPayloadPath: null,
          errorCode: null,
          errorMessage: null,
          createdAt: '2026-03-17T00:00:00.000Z',
          updatedAt: '2026-03-17T00:00:00.000Z',
          startedAt: null,
          finishedAt: null,
        },
        tmux: {
          sessionName: 'cco-test',
          windowName: 'task-agent-1',
          paneId: '%22',
        },
        artifacts: resolveTaskArtifacts('/tmp/demo', 'task-agent-1'),
        handoff: null,
        timedOut: false,
      }
    },
  }))

  const result = await facade.dispatch({
    cwd: '/tmp/demo',
    prompt: 'Investigate the flaky checkout timeout and explain the root cause.',
    subagent_type: 'investigator',
    description: 'Investigate checkout flake',
  }) as any

  assert.equal(result.data.status, 'async_launched')
  assert.equal(result.data.agentType, 'investigator')
  assert.equal(result.data.tmux_pane_id, '%22')
  assert.equal(capturedInput.projectRoot, '/tmp/demo')
  assert.equal(capturedInput.title, 'Investigate checkout flake')
  assert.equal(capturedInput.taskType, 'read')
  assert.equal(capturedInput.wait, false)
  assert.equal(capturedInput.agentFacade.agentType, 'investigator')
})

test('facade dispatch accepts explicit job_worker source kind and defaults budget to minimal', async () => {
  let capturedInput: any = null
  const facade = new AgentFacade(mockService({
    dispatchTask: async (input) => {
      capturedInput = input
      return {
        task: {
          taskId: 'task-agent-job-1',
          title: input.title,
          instructions: input.instructions,
          taskType: input.taskType,
          workspaceMode: 'isolated',
          status: 'launching',
          workspacePath: `${input.projectRoot}/.cco/worktrees/task-agent-job-1`,
          blackboardVersion: 0,
          acpxSessionName: 'task-agent-job-1',
          tmuxSession: 'cco-test',
          tmuxWindow: 'task-agent-job-1',
          tmuxPane: '%99',
          resultSummary: null,
          resultPayloadPath: null,
          errorCode: null,
          errorMessage: null,
          createdAt: '2026-03-19T00:00:00.000Z',
          updatedAt: '2026-03-19T00:00:00.000Z',
          startedAt: null,
          finishedAt: null,
        },
        tmux: {
          sessionName: 'cco-test',
          windowName: 'task-agent-job-1',
          paneId: '%99',
        },
        artifacts: resolveTaskArtifacts('/tmp/demo', 'task-agent-job-1'),
        handoff: null,
        timedOut: false,
      }
    },
  }))

  const result = await facade.dispatch({
    cwd: '/tmp/demo',
    prompt: 'Run one narrow write and return a compact result only.',
    subagent_type: 'batch-worker',
    source_kind: 'job_worker',
    task_type: 'write',
  }) as any

  assert.equal(result.data.status, 'async_launched')
  assert.equal(capturedInput.agentFacade.lineage.sourceKind, 'job_worker')
  assert.equal(capturedInput.agentFacade.collaborationContract.sourceKind, 'job_worker')
  assert.equal(capturedInput.agentFacade.collaborationContract.contextBudget, 'minimal')
})

test('facade dispatch routes non-codex teammates without dispatching a Codex worker', async () => {
  let dispatchCalled = false
  const facade = new AgentFacade(mockService({
    dispatchTask: async () => {
      dispatchCalled = true
      throw new Error('not used')
    },
  }))

  const result = await facade.dispatch({
    cwd: '/tmp/demo',
    prompt: 'Review the patch.',
    name: 'checkout-reviewer',
    team_name: 'checkout',
    role_key: 'review',
    executor: 'claude',
  }) as any

  assert.equal(result.data.status, 'executor_routed')
  assert.equal(result.data.route_target, 'claude')
  assert.equal(result.data.executor, 'claude')
  assert.equal(result.data.team_name, 'checkout')
  assert.equal(result.data.name, 'checkout-reviewer')
  assert.equal(dispatchCalled, false)
})

test('facade status and events resolve metadata from task artifacts', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-facade-status-'))
  const artifacts = resolveTaskArtifacts(projectRoot, 'task-agent-2')
  const metadata = createAgentFacadeMetadata({
    agentId: 'agent-xyz',
    agentType: 'code-reviewer',
    description: 'Review a patch',
    prompt: 'Review the generated patch for regressions.',
    runInBackground: true,
    model: null,
    cwd: projectRoot,
    taskType: 'read',
  })

  try {
    mkdirSync(artifacts.taskDir, { recursive: true })
    writeFileSync(artifacts.requestPath, `${JSON.stringify({ agentFacade: metadata }, null, 2)}\n`)
    writeFileSync(
      artifacts.agentEventsPath,
      `${JSON.stringify({
        type: 'system',
        subtype: 'task_started',
        uuid: 'evt-1',
        session_id: 'task-agent-2',
        agent_id: 'agent-xyz',
        agent_type: 'code-reviewer',
        task_id: 'task-agent-2',
        generated_at: '2026-03-17T00:00:00.000Z',
        description: 'Review a patch',
        task_type: 'read',
        prompt: 'Review the generated patch for regressions.',
      })}\n`
    )

    const runningTask = {
      taskId: 'task-agent-2',
      title: 'Review a patch',
      instructions: 'Review the generated patch for regressions.',
      taskType: 'read' as const,
      workspaceMode: 'shared' as const,
      status: 'running' as const,
      workspacePath: projectRoot,
      blackboardVersion: 0,
      acpxSessionName: 'task-agent-2',
      tmuxSession: 'cco-test',
      tmuxWindow: 'task-agent-2',
      tmuxPane: '%23',
      resultSummary: null,
      resultPayloadPath: null,
      errorCode: null,
      errorMessage: null,
      createdAt: '2026-03-17T00:00:00.000Z',
      updatedAt: '2026-03-17T00:00:00.000Z',
      startedAt: '2026-03-17T00:00:00.000Z',
      finishedAt: null,
    }

    const facade = new AgentFacade(mockService({
      getTask: (root, taskId) =>
        root === projectRoot && taskId === 'task-agent-2' ? runningTask : null,
      getTaskHandoff: () => null,
      listTasks: (root) => (root === projectRoot ? [runningTask] : []),
    }))

    const status = (await facade.status({ cwd: projectRoot, agentId: 'agent-xyz' })) as any
    const events = (await facade.events({ cwd: projectRoot, agentId: 'agent-xyz' })) as any

    assert.equal(status.data.agentType, 'code-reviewer')
    assert.equal(status.data.taskId, 'task-agent-2')
    assert.deepEqual(status.data.lineage, metadata.lineage)
    assert.equal(status.data.source_kind, metadata.lineage.sourceKind)
    assert.equal(status.data.context_budget, metadata.collaborationContract.contextBudget)
    assert.equal(status.data.terminal, false)
    assert.equal(status.data.terminal_kind, null)
    assert.equal(status.data.resumable, false)
    assert.equal(events.data.events[0].subtype, 'task_started')
    assert.equal(events.data.events[0].agent_type, 'code-reviewer')
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('facade status keeps failed terminal agents resumable without treating them as closed', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-facade-failed-'))
  const artifacts = resolveTaskArtifacts(projectRoot, 'task-agent-5')
  const metadata = createAgentFacadeMetadata({
    agentId: 'agent-failed',
    agentType: 'implementer',
    description: 'Implement retry fix',
    prompt: 'Implement the retry fix.',
    runInBackground: true,
    model: null,
    cwd: projectRoot,
    taskType: 'write',
    name: 'checkout-implementer',
    teamName: 'checkout',
    roleKey: 'implement',
    executor: 'codex',
    lineage: {
      parentAgentId: 'agent-parent',
      rootAgentId: 'agent-root',
      depth: 1,
      sourceKind: 'subagent',
      roleName: 'implement',
    },
    collaborationContract: {
      sourceKind: 'subagent',
      contextBudget: 'minimal',
    },
  })

  try {
    mkdirSync(artifacts.taskDir, { recursive: true })
    writeFileSync(artifacts.requestPath, `${JSON.stringify({ agentFacade: metadata }, null, 2)}\n`)

    const failedTask = {
      taskId: 'task-agent-5',
      title: 'Implement retry fix',
      instructions: 'Implement the retry fix.',
      taskType: 'write' as const,
      workspaceMode: 'isolated' as const,
      status: 'failed' as const,
      workspacePath: projectRoot,
      blackboardVersion: 5,
      acpxSessionName: 'task-agent-5',
      tmuxSession: 'cco-test',
      tmuxWindow: 'task-agent-5',
      tmuxPane: '%55',
      resultSummary: 'Build failed on missing dependency.',
      resultPayloadPath: artifacts.handoffPath,
      errorCode: 'build_failed',
      errorMessage: 'Build failed on missing dependency.',
      createdAt: '2026-03-18T00:00:00.000Z',
      updatedAt: '2026-03-18T00:01:00.000Z',
      startedAt: '2026-03-18T00:00:05.000Z',
      finishedAt: '2026-03-18T00:01:00.000Z',
    }

    const facade = new AgentFacade(mockService({
      getTask: (root, taskId) => (root === projectRoot && taskId === 'task-agent-5' ? failedTask : null),
      getTaskHandoff: () => null,
      listTasks: (root) => (root === projectRoot ? [failedTask] : []),
    }))

    const status = (await facade.status({ cwd: projectRoot, agentId: 'agent-failed' })) as any

    assert.equal(status.data.status, 'failed')
    assert.equal(status.data.terminal, true)
    assert.equal(status.data.terminal_kind, 'failed')
    assert.equal(status.data.closed, false)
    assert.equal(status.data.closed_reason, null)
    assert.equal(status.data.resumable, true)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('facade close persists state and requests shutdown for running teammates', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-facade-close-'))
  const artifacts = resolveTaskArtifacts(projectRoot, 'task-agent-close-1')
  const metadata = createAgentFacadeMetadata({
    agentId: 'agent-close-1',
    agentType: 'reviewer',
    description: 'Review the checkout patch',
    prompt: 'Review the checkout patch for regressions only.',
    runInBackground: true,
    model: null,
    cwd: projectRoot,
    taskType: 'read',
    name: 'checkout-reviewer',
    teamName: 'checkout',
    roleKey: 'review',
    executor: 'codex',
    lineage: {
      parentAgentId: 'team-lead',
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

  let currentTask: any = {
    taskId: 'task-agent-close-1',
    title: 'Review checkout patch',
    instructions: 'Review checkout patch',
    taskType: 'read',
    workspaceMode: 'shared',
    status: 'running',
    workspacePath: projectRoot,
    blackboardVersion: 3,
    acpxSessionName: 'task-agent-close-1',
    tmuxSession: 'cco-test',
    tmuxWindow: 'task-agent-close-1',
    tmuxPane: '%31',
    resultSummary: null,
    resultPayloadPath: null,
    errorCode: null,
    errorMessage: null,
    createdAt: '2026-03-19T00:00:00.000Z',
    updatedAt: '2026-03-19T00:00:05.000Z',
    startedAt: '2026-03-19T00:00:05.000Z',
    finishedAt: null,
  }

  try {
    mkdirSync(artifacts.taskDir, { recursive: true })
    writeFileSync(artifacts.requestPath, `${JSON.stringify({ agentFacade: metadata }, null, 2)}\n`)

    const facade = new AgentFacade(mockService({
      getTask: (root, taskId) =>
        root === projectRoot && taskId === 'task-agent-close-1' ? currentTask : null,
      getTaskHandoff: () => null,
      listTasks: (root) => (root === projectRoot ? [currentTask] : []),
      cancelTask: async (root, taskId) => {
        assert.equal(root, projectRoot)
        assert.equal(taskId, 'task-agent-close-1')
        currentTask = {
          ...currentTask,
          status: 'cancel_requested',
          updatedAt: '2026-03-19T00:00:10.000Z',
        }
        return currentTask
      },
    }))

    const closeResult = (await facade.close({
      cwd: projectRoot,
      agentId: 'agent-close-1',
      reason: 'Stop after current review',
    })) as any
    const status = (await facade.status({ cwd: projectRoot, agentId: 'agent-close-1' })) as any

    assert.equal(closeResult.data.status, 'cancel_requested')
    assert.equal(closeResult.data.terminal, false)
    assert.equal(closeResult.data.close_requested, true)
    assert.equal(closeResult.data.closed, false)
    assert.equal(closeResult.data.close_request_reason, 'Stop after current review')

    assert.equal(status.data.status, 'cancel_requested')
    assert.equal(status.data.close_requested, true)
    assert.equal(status.data.close_request_reason, 'Stop after current review')
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('facade wait and result return terminal metadata and continuation digest', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-facade-result-'))
  const artifacts = resolveTaskArtifacts(projectRoot, 'task-agent-3')
  const metadata = createAgentFacadeMetadata({
    agentId: 'agent-terminal',
    agentType: 'reviewer',
    description: 'Review final patch',
    prompt: 'Review the final patch for regressions only.',
    runInBackground: true,
    model: null,
    cwd: projectRoot,
    taskType: 'read',
    name: 'checkout-reviewer',
    teamName: 'checkout',
    roleKey: 'review',
    executor: 'codex',
    lineage: {
      parentAgentId: 'team-lead',
      rootAgentId: 'agent-terminal',
      depth: 1,
      sourceKind: 'subagent',
      roleName: 'review',
    },
    collaborationContract: {
      sourceKind: 'subagent',
      contextBudget: 'minimal',
    },
  })

  try {
    mkdirSync(artifacts.taskDir, { recursive: true })
    writeFileSync(artifacts.requestPath, `${JSON.stringify({ agentFacade: metadata }, null, 2)}\n`)

    const terminalTask = {
      taskId: 'task-agent-3',
      title: 'Review final patch',
      instructions: 'Review the final patch for regressions only.',
      taskType: 'read' as const,
      workspaceMode: 'shared' as const,
      status: 'succeeded' as const,
      workspacePath: projectRoot,
      blackboardVersion: 2,
      acpxSessionName: 'task-agent-3',
      tmuxSession: 'cco-test',
      tmuxWindow: 'task-agent-3',
      tmuxPane: '%33',
      resultSummary: 'Patch review completed.',
      resultPayloadPath: artifacts.handoffPath,
      errorCode: null,
      errorMessage: null,
      createdAt: '2026-03-18T00:00:00.000Z',
      updatedAt: '2026-03-18T00:01:00.000Z',
      startedAt: '2026-03-18T00:00:10.000Z',
      finishedAt: '2026-03-18T00:01:00.000Z',
    }

    const handoff = {
      schemaVersion: 1,
      kind: 'cco-task-handoff',
      generatedAt: '2026-03-18T00:01:00.000Z',
      task: {
        taskId: 'task-agent-3',
        title: 'Review final patch',
        taskType: 'read' as const,
        workspaceMode: 'shared' as const,
        workspacePath: projectRoot,
        blackboardVersion: 2,
      },
      outcome: {
        status: 'succeeded' as const,
        summary: 'Patch review completed without new findings.',
        errorCode: null,
        errorMessage: null,
      },
      changes: { changedFiles: [], patchPath: null },
      verification: [{ command: 'npm test', status: 'passed' as const }],
      openQuestions: [],
      followUpSuggestions: ['Merge after Claude reviews the summary.'],
      continuation: {
        summary: 'No new regressions found.',
        recommendedNextPrompt: 'Continue from the handoff only if Claude needs deeper evidence.',
        contextPaths: [artifacts.handoffPath, artifacts.summaryPath],
      },
      context: {
        sharedContextManifestPath: null,
        resultPath: artifacts.resultPath,
        summaryPath: artifacts.summaryPath,
        progressPath: artifacts.progressPath,
        agentEventsPath: artifacts.agentEventsPath,
        paneLogPath: artifacts.paneLogPath,
        statusPath: artifacts.statusPath,
        handoffPath: artifacts.handoffPath,
      },
    }

    const facade = new AgentFacade(mockService({
      getTask: (root, taskId) => (root === projectRoot && taskId === 'task-agent-3' ? terminalTask : null),
      getTaskHandoff: (root, taskId) => (root === projectRoot && taskId === 'task-agent-3' ? handoff : null),
      listTasks: (root) => (root === projectRoot ? [terminalTask] : []),
      reconcileTask: async () => terminalTask,
    }))

    const waited = (await facade.wait({ cwd: projectRoot, agentId: 'agent-terminal', timeoutMs: 1 })) as any
    const result = (await facade.result({ cwd: projectRoot, agentId: 'agent-terminal' })) as any

    assert.equal(waited.data.status, 'completed')
    assert.equal(waited.data.terminal, true)
    assert.equal(waited.data.terminal_kind, 'succeeded')
    assert.deepEqual(waited.data.continuation_digest, {
      summary: 'No new regressions found.',
      recommended_next_prompt: 'Continue from the handoff only if Claude needs deeper evidence.',
      context_paths: [artifacts.handoffPath, artifacts.summaryPath],
    })

    assert.equal(result.data.status, 'succeeded')
    assert.equal(result.data.terminal, true)
    assert.deepEqual(result.data.continuation_digest, {
      summary: 'No new regressions found.',
      recommended_next_prompt: 'Continue from the handoff only if Claude needs deeper evidence.',
      context_paths: [artifacts.handoffPath, artifacts.summaryPath],
    })
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('facade resume returns resume context and parent notification for terminal subagents', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-facade-resume-'))
  const artifacts = resolveTaskArtifacts(projectRoot, 'task-agent-4')
  const metadata = createAgentFacadeMetadata({
    agentId: 'agent-resume',
    agentType: 'reviewer',
    description: 'Review the patch',
    prompt: 'Review the patch for regressions only.',
    runInBackground: true,
    model: null,
    cwd: projectRoot,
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

  try {
    mkdirSync(artifacts.taskDir, { recursive: true })
    writeFileSync(artifacts.requestPath, `${JSON.stringify({ agentFacade: metadata }, null, 2)}\n`)

    const terminalTask = {
      taskId: 'task-agent-4',
      title: 'Review the patch',
      instructions: 'Review the patch for regressions only.',
      taskType: 'read' as const,
      workspaceMode: 'shared' as const,
      status: 'succeeded' as const,
      workspacePath: projectRoot,
      blackboardVersion: 4,
      acpxSessionName: 'task-agent-4',
      tmuxSession: 'cco-test',
      tmuxWindow: 'task-agent-4',
      tmuxPane: '%44',
      resultSummary: 'Patch review completed.',
      resultPayloadPath: artifacts.handoffPath,
      errorCode: null,
      errorMessage: null,
      createdAt: '2026-03-18T00:00:00.000Z',
      updatedAt: '2026-03-18T00:01:00.000Z',
      startedAt: '2026-03-18T00:00:05.000Z',
      finishedAt: '2026-03-18T00:01:00.000Z',
    }

    const handoff = {
      schemaVersion: 1,
      kind: 'cco-task-handoff',
      generatedAt: '2026-03-18T00:01:00.000Z',
      task: {
        taskId: 'task-agent-4',
        title: 'Review the patch',
        taskType: 'read' as const,
        workspaceMode: 'shared' as const,
        workspacePath: projectRoot,
        blackboardVersion: 4,
      },
      outcome: {
        status: 'succeeded' as const,
        summary: 'Patch review completed without new findings.',
        errorCode: null,
        errorMessage: null,
      },
      changes: { changedFiles: [], patchPath: null },
      verification: [],
      openQuestions: [],
      followUpSuggestions: [],
      continuation: {
        summary: 'No new regressions found.',
        recommendedNextPrompt: 'Continue only if Claude needs deeper evidence.',
        contextPaths: [artifacts.handoffPath],
      },
      collaboration: {
        sourceKind: 'subagent' as const,
        contextBudget: 'minimal' as const,
        parentAgentId: 'agent-parent',
        rootAgentId: 'agent-root',
        depth: 1,
        parentNotification: {
          recipientAgentId: 'agent-parent',
          taskId: 'task-agent-4',
          handoffPath: artifacts.handoffPath,
          status: 'succeeded',
          summary: 'review succeeded: Patch review completed without new findings.',
          changedFiles: [],
          openQuestions: [],
          followUpSuggestions: [],
          continuationSummary: 'No new regressions found.',
          recommendedNextPrompt: 'Continue only if Claude needs deeper evidence.',
          resumeHint: {
            resumable: false,
            nextAction: 'Inspect the compact handoff and continue orchestration from the parent agent.',
          },
        },
        resumeHint: {
          resumable: false,
          nextAction: 'Inspect the compact handoff and continue orchestration from the parent agent.',
        },
      },
      context: {
        sharedContextManifestPath: null,
        resultPath: artifacts.resultPath,
        summaryPath: artifacts.summaryPath,
        progressPath: artifacts.progressPath,
        agentEventsPath: artifacts.agentEventsPath,
        paneLogPath: artifacts.paneLogPath,
        statusPath: artifacts.statusPath,
        handoffPath: artifacts.handoffPath,
      },
    }

    const facade = new AgentFacade(mockService({
      getTask: (root, taskId) => (root === projectRoot && taskId === 'task-agent-4' ? terminalTask : null),
      getTaskHandoff: (root, taskId) => (root === projectRoot && taskId === 'task-agent-4' ? handoff : null),
      listTasks: (root) => (root === projectRoot ? [terminalTask] : []),
    }))

    const resumed = (await facade.dispatch({
      cwd: projectRoot,
      prompt: 'Resume delegated agent',
      resume: 'agent-resume',
      run_in_background: true,
    })) as any

    assert.equal(resumed.data.status, 'completed')
    assert.equal(resumed.data.resumed, true)
    assert.equal(resumed.data.closed, false)
    assert.deepEqual(resumed.data.parent_notification, handoff.collaboration.parentNotification)
    assert.equal(resumed.data.resume_context.resumed_from_agent_id, 'agent-resume')
    assert.equal(resumed.data.resume_context.task_id, 'task-agent-4')
    assert.equal(resumed.data.resume_context.current_status, 'succeeded')
    assert.equal(resumed.data.resume_context.result_available, true)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('facade team context, mailbox, and send message work end-to-end', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-facade-team-'))
  const facade = new AgentFacade(mockService())

  try {
    // Route a teammate
    const routed = (await facade.dispatch({
      cwd: projectRoot,
      prompt: 'Review the patch.',
      name: 'checkout-reviewer',
      team_name: 'checkout',
      role_key: 'review',
      executor: 'claude',
    })) as any

    assert.equal(routed.data.status, 'executor_routed')

    // Check team context
    const context = (await facade.teamContext({
      projectRoot,
      team_name: 'checkout',
    })) as any

    assert.equal(context.data.team_name, 'checkout')
    assert.equal(context.data.members[0].name, 'checkout-reviewer')
    assert.equal(context.data.members[0].status, 'managed_externally')

    // Send a message
    const sent = (await facade.sendMessage({
      projectRoot,
      team_name: 'checkout',
      from: 'checkout-reviewer',
      type: 'message',
      recipient: 'team-lead',
      summary: 'Review status update',
      content: 'Waiting on Claude-side implementation results.',
      executor: 'claude',
      role_key: 'review',
    })) as any

    assert.equal(sent.data.event.type, 'message')

    // Check mailbox digest
    const mailbox = (await facade.teammateMailbox({
      projectRoot,
      team_name: 'checkout',
      agent_name: 'team-lead',
      mode: 'full',
    })) as any

    assert.equal(mailbox.data.count, 2)
    assert.equal(mailbox.data.messages[1].summary, 'Review status update')

    // Check digest
    const digest = (await facade.mailboxDigest({
      projectRoot,
      team_name: 'checkout',
      agent_name: 'team-lead',
    })) as any

    assert.equal(digest.data.teamName, 'checkout')
    assert.equal(digest.data.agentName, 'team-lead')
    assert.equal(digest.data.totalEvents, 2)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('facade route accepts camelCase roleKey from CLI flag parsing', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-facade-route-'))

  try {
    // Write role-routing.json so route has something to read
    const claudeDir = path.join(projectRoot, '.claude')
    mkdirSync(claudeDir, { recursive: true })
    writeFileSync(
      path.join(claudeDir, 'role-routing.json'),
      JSON.stringify({
        schemaVersion: 1,
        defaultTeamName: 'default',
        roles: {
          implement: { executor: 'claude' },
          review: { executor: 'codex' },
        },
      })
    )

    const facade = new AgentFacade(mockService())

    // CLI sends roleKey (camelCase from --role-key)
    const camelResult = facade.route({ cwd: projectRoot, roleKey: 'review' as any })
    assert.equal(camelResult.role_key, 'review')
    assert.equal(camelResult.executor, 'codex')
    assert.equal(camelResult.source, 'role_routing_config')

    // JSON/MCP sends role_key (snake_case)
    const snakeResult = facade.route({ cwd: projectRoot, role_key: 'implement' as any })
    assert.equal(snakeResult.role_key, 'implement')
    assert.equal(snakeResult.executor, 'claude')
    assert.equal(snakeResult.source, 'role_routing_config')

    // Missing both throws
    assert.throws(
      () => facade.route({ cwd: projectRoot }),
      /role_key is required/
    )
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('facade wait invokes onProgress callback with status.json snapshots', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-facade-progress-'))
  const artifacts = resolveTaskArtifacts(projectRoot, 'task-agent-progress')
  const metadata = createAgentFacadeMetadata({
    agentId: 'agent-progress',
    agentType: 'reviewer',
    description: 'Review with progress',
    prompt: 'Review the patch.',
    runInBackground: true,
    model: null,
    cwd: projectRoot,
    taskType: 'read',
  })

  try {
    mkdirSync(artifacts.taskDir, { recursive: true })
    writeFileSync(artifacts.requestPath, `${JSON.stringify({ agentFacade: metadata }, null, 2)}\n`)

    // Write a status.json so readWorkerStatusSnapshot can find it
    const statusSnapshot = {
      taskId: 'task-agent-progress',
      phase: 'running_tool',
      status: 'running',
      tokensUsed: 3000,
      tokensBudget: 128000,
      toolUses: 5,
      activeTool: { toolCallId: 'tc-1', kind: 'read', title: 'facade.ts', processId: null },
      lastActivity: 'read started: facade.ts',
      recentActivity: ['read started: facade.ts'],
      updatedAt: '2026-03-20T12:00:00.000Z',
      startedAt: '2026-03-20T11:59:00.000Z',
      finishedAt: null,
      title: 'Review with progress',
      taskType: 'read',
      workspaceMode: 'shared',
      workspacePath: projectRoot,
      teamName: null,
      memberName: null,
      roleKey: null,
      executor: null,
      isSplitpane: false,
      sessionName: 'task-agent-progress',
      sessionId: 'sess-1',
      model: null,
      approvalMode: null,
    }
    writeFileSync(artifacts.statusPath, JSON.stringify(statusSnapshot), 'utf8')

    let pollCount = 0
    const terminalTask = {
      taskId: 'task-agent-progress',
      title: 'Review with progress',
      instructions: 'Review the patch.',
      taskType: 'read' as const,
      workspaceMode: 'shared' as const,
      status: 'succeeded' as const,
      workspacePath: projectRoot,
      blackboardVersion: 0,
      acpxSessionName: 'task-agent-progress',
      tmuxSession: null,
      tmuxWindow: null,
      tmuxPane: null,
      resultSummary: 'Done.',
      resultPayloadPath: null,
      errorCode: null,
      errorMessage: null,
      createdAt: '2026-03-20T11:59:00.000Z',
      updatedAt: '2026-03-20T12:01:00.000Z',
      startedAt: '2026-03-20T11:59:00.000Z',
      finishedAt: '2026-03-20T12:01:00.000Z',
    }

    const facade = new AgentFacade(mockService({
      getTask: () => {
        pollCount++
        // Return running for first two calls, then terminal
        if (pollCount <= 2) {
          return { ...terminalTask, status: 'running' as const, finishedAt: null, resultSummary: null }
        }
        return terminalTask
      },
      getTaskHandoff: () => null,
      listTasks: (root) => (root === projectRoot ? [terminalTask] : []),
      reconcileTask: async () => {
        // Return running until getTask switches to terminal
        if (pollCount <= 2) {
          return { ...terminalTask, status: 'running' as const, finishedAt: null, resultSummary: null }
        }
        return terminalTask
      },
    }))

    const progressSnapshots: any[] = []
    const result = await facade.wait({
      cwd: projectRoot,
      agentId: 'agent-progress',
      timeoutMs: 5000,
      progressIntervalMs: 1,
      onProgress: (snapshot) => {
        progressSnapshots.push(snapshot)
      },
    }) as any

    // Task completed
    assert.equal(result.data.status, 'succeeded')
    // onProgress should have been called at least once since the task stays running for multiple polls
    assert.ok(progressSnapshots.length >= 1, 'progress callback should fire at least once')
    assert.ok(progressSnapshots[0].taskId, 'snapshot should contain taskId')
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('facade status includes worker_* fields for running tasks with status.json', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-facade-worker-status-'))
  const artifacts = resolveTaskArtifacts(projectRoot, 'task-agent-ws')
  const metadata = createAgentFacadeMetadata({
    agentId: 'agent-ws',
    agentType: 'reviewer',
    description: 'Review with worker status',
    prompt: 'Review the patch.',
    runInBackground: true,
    model: null,
    cwd: projectRoot,
    taskType: 'read',
  })

  try {
    mkdirSync(artifacts.taskDir, { recursive: true })
    writeFileSync(artifacts.requestPath, `${JSON.stringify({ agentFacade: metadata }, null, 2)}\n`)

    // Write a status.json
    const statusSnapshot = {
      taskId: 'task-agent-ws',
      phase: 'running_tool',
      status: 'running',
      tokensUsed: 8000,
      tokensBudget: 128000,
      toolUses: 12,
      activeTool: { toolCallId: 'tc-2', kind: 'write', title: 'cli.ts', processId: null },
      lastActivity: 'write started: cli.ts',
      recentActivity: ['read completed: facade.ts', 'write started: cli.ts'],
      updatedAt: '2026-03-20T12:00:00.000Z',
      startedAt: '2026-03-20T11:59:00.000Z',
      finishedAt: null,
      title: 'Review with worker status',
      taskType: 'read',
      workspaceMode: 'shared',
      workspacePath: projectRoot,
      teamName: null,
      memberName: null,
      roleKey: null,
      executor: null,
      isSplitpane: false,
      sessionName: 'task-agent-ws',
      sessionId: 'sess-2',
      model: null,
      approvalMode: null,
    }
    writeFileSync(artifacts.statusPath, JSON.stringify(statusSnapshot), 'utf8')

    const runningTask = {
      taskId: 'task-agent-ws',
      title: 'Review with worker status',
      instructions: 'Review the patch.',
      taskType: 'read' as const,
      workspaceMode: 'shared' as const,
      status: 'running' as const,
      workspacePath: projectRoot,
      blackboardVersion: 0,
      acpxSessionName: 'task-agent-ws',
      tmuxSession: null,
      tmuxWindow: null,
      tmuxPane: null,
      resultSummary: null,
      resultPayloadPath: null,
      errorCode: null,
      errorMessage: null,
      createdAt: '2026-03-20T11:59:00.000Z',
      updatedAt: '2026-03-20T12:00:00.000Z',
      startedAt: '2026-03-20T11:59:00.000Z',
      finishedAt: null,
    }

    const facade = new AgentFacade(mockService({
      getTask: (root, taskId) =>
        root === projectRoot && taskId === 'task-agent-ws' ? runningTask : null,
      getTaskHandoff: () => null,
      listTasks: (root) => (root === projectRoot ? [runningTask] : []),
    }))

    const status = (await facade.status({ cwd: projectRoot, agentId: 'agent-ws' })) as any

    assert.equal(status.data.worker_phase, 'running_tool')
    assert.equal(status.data.worker_active_tool, 'write: cli.ts')
    assert.equal(status.data.worker_tokens_used, 8000)
    assert.equal(status.data.worker_tokens_budget, 128000)
    assert.equal(status.data.worker_tool_uses, 12)
    assert.equal(status.data.worker_last_activity, 'write started: cli.ts')
    assert.deepEqual(status.data.worker_recent_activity, ['read completed: facade.ts', 'write started: cli.ts'])
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Routed-task lifecycle
// ---------------------------------------------------------------------------

test('facade routed-task lifecycle: claim, complete, and fail', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-routed-lifecycle-'))

  try {
    // Create a task directly in the store
    const store = new TaskStore(resolveStateDbPath(projectRoot))
    store.createTask({
      taskId: 'task-routed-1',
      title: 'Claude review',
      instructions: 'Review the patch.',
      taskType: 'read',
      workspaceMode: 'shared',
      workspacePath: projectRoot,
      blackboardVersion: 0,
      acpxSessionName: 'task-routed-1',
    })
    store.close()

    const facade = new AgentFacade(mockService({
      getTask: (pr, taskId) => {
        const s = new TaskStore(resolveStateDbPath(pr))
        try { return s.getTask(taskId) } finally { s.close() }
      },
    }))

    // Claim the task
    const claimed = facade.claimRoutedTask({
      projectRoot,
      taskId: 'task-routed-1',
    })
    assert.equal(claimed.data.status, 'running')

    // Complete the task
    const completed = facade.completeRoutedTask({
      projectRoot,
      taskId: 'task-routed-1',
      summary: 'Review passed, no issues found.',
    })
    assert.equal(completed.data.status, 'succeeded')
    assert.equal(completed.data.resultSummary, 'Review passed, no issues found.')
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('facade routed-task lifecycle: fail a running task', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-routed-fail-'))

  try {
    const store = new TaskStore(resolveStateDbPath(projectRoot))
    store.createTask({
      taskId: 'task-routed-2',
      title: 'Claude implement',
      instructions: 'Implement the fix.',
      taskType: 'write',
      workspaceMode: 'isolated',
      workspacePath: projectRoot,
      blackboardVersion: 0,
      acpxSessionName: 'task-routed-2',
    })
    store.transitionTask('task-routed-2', 'launching')
    store.transitionTask('task-routed-2', 'running')
    store.close()

    const facade = new AgentFacade(mockService({
      getTask: (pr, taskId) => {
        const s = new TaskStore(resolveStateDbPath(pr))
        try { return s.getTask(taskId) } finally { s.close() }
      },
    }))

    const failed = facade.failRoutedTask({
      projectRoot,
      taskId: 'task-routed-2',
      summary: 'Build failed with type errors.',
      errorCode: 'build_error',
    })
    assert.equal(failed.data.status, 'failed')
    assert.equal(failed.data.resultSummary, 'Build failed with type errors.')
    assert.equal(failed.data.errorCode, 'build_error')
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('facade claimRoutedTask rejects already-running task', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-routed-dup-'))

  try {
    const store = new TaskStore(resolveStateDbPath(projectRoot))
    store.createTask({
      taskId: 'task-routed-3',
      title: 'Already running',
      instructions: 'Test.',
      taskType: 'read',
      workspaceMode: 'shared',
      workspacePath: projectRoot,
      blackboardVersion: 0,
      acpxSessionName: 'task-routed-3',
    })
    store.transitionTask('task-routed-3', 'launching')
    store.transitionTask('task-routed-3', 'running')
    store.close()

    const facade = new AgentFacade(mockService({
      getTask: (pr, taskId) => {
        const s = new TaskStore(resolveStateDbPath(pr))
        try { return s.getTask(taskId) } finally { s.close() }
      },
    }))

    assert.throws(
      () => facade.claimRoutedTask({ projectRoot, taskId: 'task-routed-3' }),
      /Cannot claim task in status running/,
    )
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})
