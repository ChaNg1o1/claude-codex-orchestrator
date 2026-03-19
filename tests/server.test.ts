import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createAgentFacadeMetadata } from '../src/agent-facade.js'
import { resolveTaskArtifacts } from '../src/paths.js'
import { ClaudeCodexOrchestratorServer } from '../src/server.js'
import { recordTeamMemberLaunch, recordTeamTaskCompletion } from '../src/team-runtime.js'

test('server lists the expected MCP tools', () => {
  const server = new ClaudeCodexOrchestratorServer({
    dispatchTask: async () => {
      throw new Error('not used')
    },
    getTask: () => null,
    getTaskHandoff: () => null,
    listTasks: () => [],
    publishSharedContext: async () => {
      throw new Error('not used')
    },
    getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
    cancelTask: async () => {
      throw new Error('not used')
    },
    listTmuxTargets: () => [],
    reconcileTask: async () => {
      throw new Error('not used')
    },
  })

  const toolNames = server.listTools().map((tool) => tool.name).sort()
  assert.deepEqual(toolNames, [
    'Agent',
    'AgentClose',
    'AgentEvents',
    'AgentResult',
    'AgentStatus',
    'AgentWait',
    'MailboxDigest',
    'SendMessage',
    'TeamContext',
    'TeammateMailbox',
    'cancel_codex_task',
    'dispatch_codex_task',
    'get_codex_task',
    'get_codex_task_handoff',
    'get_shared_context',
    'list_codex_tasks',
    'list_tmux_targets',
    'publish_shared_context',
    'reconcile_codex_task',
  ])
})

test('server validates input and forwards dispatch requests to the service', async () => {
  const server = new ClaudeCodexOrchestratorServer({
    dispatchTask: async (input) => ({
      task: {
        taskId: 'task-700',
        title: input.title,
        instructions: input.instructions,
        taskType: input.taskType,
        workspaceMode: 'shared',
        status: 'launching',
        workspacePath: input.projectRoot,
        blackboardVersion: 2,
        acpxSessionName: 'task-700',
        tmuxSession: 'cco-test',
        tmuxWindow: 'task-700',
        tmuxPane: '%9',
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
        windowName: 'task-700',
        paneId: '%9',
      },
      artifacts: {
        taskDir: '/tmp/demo/.cco/tasks/task-700',
        requestPath: '/tmp/demo/.cco/tasks/task-700/request.json',
        promptPath: '/tmp/demo/.cco/tasks/task-700/prompt.md',
        preflightPath: '/tmp/demo/.cco/tasks/task-700/preflight.json',
        progressPath: '/tmp/demo/.cco/tasks/task-700/progress.ndjson',
        agentEventsPath: '/tmp/demo/.cco/tasks/task-700/agent-events.ndjson',
        paneLogPath: '/tmp/demo/.cco/tasks/task-700/pane.log',
        statusPath: '/tmp/demo/.cco/tasks/task-700/status.json',
        resultPath: '/tmp/demo/.cco/tasks/task-700/result.json',
        handoffPath: '/tmp/demo/.cco/tasks/task-700/handoff.json',
        patchPath: '/tmp/demo/.cco/tasks/task-700/patch.diff',
        summaryPath: '/tmp/demo/.cco/tasks/task-700/summary.md',
      },
      handoff: null,
    }),
    getTask: () => null,
    getTaskHandoff: () => null,
    listTasks: () => [],
    publishSharedContext: async () => {
      throw new Error('not used')
    },
    getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
    cancelTask: async () => {
      throw new Error('not used')
    },
    listTmuxTargets: () => [],
    reconcileTask: async () => {
      throw new Error('not used')
    },
  })

  const result = await server.callTool('dispatch_codex_task', {
    projectRoot: '/tmp/demo',
    title: 'Inspect checkout flake',
    instructions: 'Find the cause and propose a minimal fix.',
    taskType: 'read',
    allowSharedWriteFallback: false,
    wait: false,
  })

  assert.match(result, /task-700/)
  assert.match(result, /Inspect checkout flake/)

  await assert.rejects(
    () =>
      server.callTool('dispatch_codex_task', {
        projectRoot: 'relative/path',
        title: 'bad input',
        instructions: 'bad input',
        taskType: 'read',
        allowSharedWriteFallback: false,
        wait: false,
      }),
    /absolute path/
  )
})

test('Agent facade dispatches with native-like input and returns async launch payload', async () => {
  let capturedInput: any = null
  const server = new ClaudeCodexOrchestratorServer({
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
        artifacts: {
          taskDir: '/tmp/demo/.cco/tasks/task-agent-1',
          requestPath: '/tmp/demo/.cco/tasks/task-agent-1/request.json',
          promptPath: '/tmp/demo/.cco/tasks/task-agent-1/prompt.md',
          preflightPath: '/tmp/demo/.cco/tasks/task-agent-1/preflight.json',
          progressPath: '/tmp/demo/.cco/tasks/task-agent-1/progress.ndjson',
          agentEventsPath: '/tmp/demo/.cco/tasks/task-agent-1/agent-events.ndjson',
          paneLogPath: '/tmp/demo/.cco/tasks/task-agent-1/pane.log',
          statusPath: '/tmp/demo/.cco/tasks/task-agent-1/status.json',
          resultPath: '/tmp/demo/.cco/tasks/task-agent-1/result.json',
          handoffPath: '/tmp/demo/.cco/tasks/task-agent-1/handoff.json',
          patchPath: '/tmp/demo/.cco/tasks/task-agent-1/patch.diff',
          summaryPath: '/tmp/demo/.cco/tasks/task-agent-1/summary.md',
        },
        handoff: null,
        timedOut: false,
      }
    },
    getTask: () => null,
    getTaskHandoff: () => null,
    listTasks: () => [],
    publishSharedContext: async () => {
      throw new Error('not used')
    },
    getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
    cancelTask: async () => {
      throw new Error('not used')
    },
    listTmuxTargets: () => [],
    reconcileTask: async () => {
      throw new Error('not used')
    },
  })

  const raw = await server.callTool('Agent', {
    cwd: '/tmp/demo',
    prompt: 'Investigate the flaky checkout timeout and explain the root cause.',
    subagent_type: 'investigator',
    description: 'Investigate checkout flake',
  })
  const result = JSON.parse(raw)

  assert.equal(result.data.status, 'async_launched')
  assert.equal(result.data.agentType, 'investigator')
  assert.equal(result.data.tmux_pane_id, '%22')
  assert.equal(capturedInput.projectRoot, '/tmp/demo')
  assert.equal(capturedInput.title, 'Investigate checkout flake')
  assert.equal(capturedInput.taskType, 'read')
  assert.equal(capturedInput.wait, false)
  assert.equal(capturedInput.agentFacade.agentType, 'investigator')
})

test('Agent facade accepts explicit job_worker source kind and defaults its budget to minimal', async () => {
  let capturedInput: any = null
  const server = new ClaudeCodexOrchestratorServer({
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
        artifacts: {
          taskDir: '/tmp/demo/.cco/tasks/task-agent-job-1',
          requestPath: '/tmp/demo/.cco/tasks/task-agent-job-1/request.json',
          promptPath: '/tmp/demo/.cco/tasks/task-agent-job-1/prompt.md',
          preflightPath: '/tmp/demo/.cco/tasks/task-agent-job-1/preflight.json',
          progressPath: '/tmp/demo/.cco/tasks/task-agent-job-1/progress.ndjson',
          agentEventsPath: '/tmp/demo/.cco/tasks/task-agent-job-1/agent-events.ndjson',
          paneLogPath: '/tmp/demo/.cco/tasks/task-agent-job-1/pane.log',
          statusPath: '/tmp/demo/.cco/tasks/task-agent-job-1/status.json',
          resultPath: '/tmp/demo/.cco/tasks/task-agent-job-1/result.json',
          handoffPath: '/tmp/demo/.cco/tasks/task-agent-job-1/handoff.json',
          patchPath: '/tmp/demo/.cco/tasks/task-agent-job-1/patch.diff',
          summaryPath: '/tmp/demo/.cco/tasks/task-agent-job-1/summary.md',
        },
        handoff: null,
        timedOut: false,
      }
    },
    getTask: () => null,
    getTaskHandoff: () => null,
    listTasks: () => [],
    publishSharedContext: async () => {
      throw new Error('not used')
    },
    getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
    cancelTask: async () => {
      throw new Error('not used')
    },
    listTmuxTargets: () => [],
    reconcileTask: async () => {
      throw new Error('not used')
    },
  })

  const raw = await server.callTool('Agent', {
    cwd: '/tmp/demo',
    prompt: 'Run one narrow write and return a compact result only.',
    subagent_type: 'batch-worker',
    source_kind: 'job_worker',
    task_type: 'write',
  })
  const result = JSON.parse(raw)

  assert.equal(result.data.status, 'async_launched')
  assert.equal(capturedInput.agentFacade.lineage.sourceKind, 'job_worker')
  assert.equal(capturedInput.agentFacade.collaborationContract.sourceKind, 'job_worker')
  assert.equal(capturedInput.agentFacade.collaborationContract.contextBudget, 'minimal')
})

test('Agent facade accepts teammate metadata and returns native-like teammate fields', async () => {
  let capturedInput: any = null
  const server = new ClaudeCodexOrchestratorServer({
    dispatchTask: async (input) => {
      capturedInput = input
      return {
        task: {
          taskId: 'task-agent-team-1',
          title: input.title,
          instructions: input.instructions,
          taskType: input.taskType,
          workspaceMode: 'shared',
          status: 'launching',
          workspacePath: input.projectRoot,
          blackboardVersion: 0,
          acpxSessionName: 'task-agent-team-1',
          tmuxSession: '(current)',
          tmuxWindow: 'task-agent-team-1-review',
          tmuxPane: '%31',
          resultSummary: null,
          resultPayloadPath: null,
          errorCode: null,
          errorMessage: null,
          createdAt: '2026-03-18T00:00:00.000Z',
          updatedAt: '2026-03-18T00:00:00.000Z',
          startedAt: null,
          finishedAt: null,
        },
        tmux: {
          sessionName: '(current)',
          windowName: 'task-agent-team-1-review',
          paneId: '%31',
          isSplitpane: true,
        },
        artifacts: {
          taskDir: '/tmp/demo/.cco/tasks/task-agent-team-1',
          requestPath: '/tmp/demo/.cco/tasks/task-agent-team-1/request.json',
          promptPath: '/tmp/demo/.cco/tasks/task-agent-team-1/prompt.md',
          preflightPath: '/tmp/demo/.cco/tasks/task-agent-team-1/preflight.json',
          progressPath: '/tmp/demo/.cco/tasks/task-agent-team-1/progress.ndjson',
          agentEventsPath: '/tmp/demo/.cco/tasks/task-agent-team-1/agent-events.ndjson',
          paneLogPath: '/tmp/demo/.cco/tasks/task-agent-team-1/pane.log',
          statusPath: '/tmp/demo/.cco/tasks/task-agent-team-1/status.json',
          resultPath: '/tmp/demo/.cco/tasks/task-agent-team-1/result.json',
          handoffPath: '/tmp/demo/.cco/tasks/task-agent-team-1/handoff.json',
          patchPath: '/tmp/demo/.cco/tasks/task-agent-team-1/patch.diff',
          summaryPath: '/tmp/demo/.cco/tasks/task-agent-team-1/summary.md',
        },
        handoff: null,
        timedOut: false,
      }
    },
    getTask: () => null,
    getTaskHandoff: () => null,
    listTasks: () => [],
    publishSharedContext: async () => {
      throw new Error('not used')
    },
    getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
    cancelTask: async () => {
      throw new Error('not used')
    },
    listTmuxTargets: () => [],
    reconcileTask: async () => {
      throw new Error('not used')
    },
  })

  const raw = await server.callTool('Agent', {
    cwd: '/tmp/demo',
    prompt: 'Review the current patch for correctness only. Do not edit files.',
    subagent_type: 'reviewer',
    description: 'Review checkout patch',
    name: 'checkout-reviewer',
    team_name: 'checkout',
    role_key: 'review',
    executor: 'codex',
    team_goal: 'Stabilize checkout with a mixed Claude and Codex team.',
    role_brief: 'Review correctness, regressions, and missing tests only.',
  })
  const result = JSON.parse(raw)

  assert.equal(result.data.status, 'async_launched')
  assert.equal(result.data.name, 'checkout-reviewer')
  assert.equal(result.data.team_name, 'checkout')
  assert.equal(result.data.role_key, 'review')
  assert.equal(result.data.executor, 'codex')
  assert.equal(result.data.is_splitpane, true)
  assert.equal(capturedInput.agentFacade.name, 'checkout-reviewer')
  assert.equal(capturedInput.agentFacade.teamName, 'checkout')
  assert.equal(capturedInput.agentFacade.roleKey, 'review')
  assert.equal(capturedInput.agentFacade.executor, 'codex')
})

test('Agent facade rejects incomplete teammate routing metadata', async () => {
  const server = new ClaudeCodexOrchestratorServer({
    dispatchTask: async () => {
      throw new Error('not used')
    },
    getTask: () => null,
    getTaskHandoff: () => null,
    listTasks: () => [],
    publishSharedContext: async () => {
      throw new Error('not used')
    },
    getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
    cancelTask: async () => {
      throw new Error('not used')
    },
    listTmuxTargets: () => [],
    reconcileTask: async () => {
      throw new Error('not used')
    },
  })

  await assert.rejects(
    () =>
      server.callTool('Agent', {
        cwd: '/tmp/demo',
        prompt: 'Review the patch.',
        team_name: 'checkout',
      }),
    /name is required when team_name is provided/
  )
})

test('Agent facade routes non-codex teammates without dispatching a Codex worker', async () => {
  let dispatchCalled = false
  const server = new ClaudeCodexOrchestratorServer({
    dispatchTask: async () => {
      dispatchCalled = true
      throw new Error('not used')
    },
    getTask: () => null,
    getTaskHandoff: () => null,
    listTasks: () => [],
    publishSharedContext: async () => {
      throw new Error('not used')
    },
    getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
    cancelTask: async () => {
      throw new Error('not used')
    },
    listTmuxTargets: () => [],
    reconcileTask: async () => {
      throw new Error('not used')
    },
  })

  const raw = await server.callTool('Agent', {
    cwd: '/tmp/demo',
    prompt: 'Review the patch.',
    name: 'checkout-reviewer',
    team_name: 'checkout',
    role_key: 'review',
    executor: 'claude',
  })
  const result = JSON.parse(raw)

  assert.equal(result.data.status, 'executor_routed')
  assert.equal(result.data.route_target, 'claude')
  assert.equal(result.data.executor, 'claude')
  assert.equal(result.data.team_name, 'checkout')
  assert.equal(result.data.name, 'checkout-reviewer')
  assert.equal(dispatchCalled, false)
})

test('team tools expose routed teammates and mailbox messages', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-team-tools-'))
  const server = new ClaudeCodexOrchestratorServer({
    dispatchTask: async () => {
      throw new Error('not used')
    },
    getTask: () => null,
    getTaskHandoff: () => null,
    listTasks: () => [],
    publishSharedContext: async () => {
      throw new Error('not used')
    },
    getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
    cancelTask: async () => {
      throw new Error('not used')
    },
    listTmuxTargets: () => [],
    reconcileTask: async () => {
      throw new Error('not used')
    },
  })

  try {
    const routed = JSON.parse(
      await server.callTool('Agent', {
        cwd: projectRoot,
        prompt: 'Review the patch.',
        name: 'checkout-reviewer',
        team_name: 'checkout',
        role_key: 'review',
        executor: 'claude',
      })
    )
    const context = JSON.parse(
      await server.callTool('TeamContext', {
        projectRoot,
        team_name: 'checkout',
      })
    )

    assert.equal(routed.data.status, 'executor_routed')
    assert.equal(context.data.team_name, 'checkout')
    assert.equal(context.data.members[0].name, 'checkout-reviewer')
    assert.equal(context.data.members[0].status, 'managed_externally')
    assert.equal(context.data.members[0].sourceKind, 'direct')
    assert.equal(context.data.members[0].parentAgentId, null)
    assert.equal(context.data.members[0].rootAgentId, routed.data.agent_id)
    assert.equal(context.data.members[0].depth, 0)
    assert.equal(context.data.members[0].contextBudget, 'minimal')
    assert.equal(context.data.mailbox_digest.teamName, 'checkout')
    assert.equal(context.data.mailbox_digest.agentName, null)
    assert.equal(context.data.mailbox_digest.totalEvents, 1)
    assert.equal(context.data.mailbox_digest.unreadLikeCount, 1)
    assert.deepEqual(context.data.mailbox_digest.decisionsNeeded, [])
    assert.deepEqual(context.data.mailbox_digest.latestSummaries, ['checkout-reviewer routed to claude'])

    const sent = JSON.parse(
      await server.callTool('SendMessage', {
        projectRoot,
        team_name: 'checkout',
        from: 'checkout-reviewer',
        type: 'message',
        recipient: 'team-lead',
        summary: 'Review status update',
        content: 'Waiting on Claude-side implementation results.',
        executor: 'claude',
        role_key: 'review',
      })
    )
    const mailbox = JSON.parse(
      await server.callTool('TeammateMailbox', {
        projectRoot,
        team_name: 'checkout',
        agent_name: 'team-lead',
      })
    )

    assert.equal(sent.data.event.type, 'message')
    assert.equal(mailbox.data.count, 0)
    assert.deepEqual(mailbox.data.messages, [])
    assert.equal(mailbox.data.digest.teamName, 'checkout')
    assert.equal(mailbox.data.digest.agentName, 'team-lead')
    assert.equal(mailbox.data.digest.totalEvents, 2)
    assert.equal(mailbox.data.digest.unreadLikeCount, 2)
    assert.deepEqual(mailbox.data.digest.decisionsNeeded, [])
    assert.deepEqual(mailbox.data.digest.latestSummaries, [
      'Review status update',
      'checkout-reviewer routed to claude',
    ])

    const fullMailbox = JSON.parse(
      await server.callTool('TeammateMailbox', {
        projectRoot,
        team_name: 'checkout',
        agent_name: 'team-lead',
        mode: 'full',
      })
    )

    assert.equal(fullMailbox.data.count, 2)
    assert.equal(fullMailbox.data.messages[0].type, 'member_launched')
    assert.equal(fullMailbox.data.messages[1].summary, 'Review status update')
    assert.equal(fullMailbox.data.digest.totalEvents, 2)
    assert.deepEqual(fullMailbox.data.digest.latestSummaries, [
      'Review status update',
      'checkout-reviewer routed to claude',
    ])
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('TeamContext supports minimal budget pruning for member and task details', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-agent-server-team-minimal-'))
  const server = new ClaudeCodexOrchestratorServer({
    dispatchTask: async () => {
      throw new Error('not used')
    },
    getTask: () => null,
    getTaskHandoff: () => null,
    listTasks: () => [],
    publishSharedContext: async () => {
      throw new Error('not used')
    },
    getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
    cancelTask: async () => {
      throw new Error('not used')
    },
    listTmuxTargets: () => [],
    reconcileTask: async () => {
      throw new Error('not used')
    },
  })

  try {
    const metadata = createAgentFacadeMetadata({
      agentId: 'agent-review-compact',
      agentType: 'reviewer',
      description: 'Review correctness only.',
      prompt: 'Review the checkout patch for correctness only.',
      runInBackground: true,
      model: 'gpt-5',
      cwd: projectRoot,
      taskType: 'read',
      name: 'checkout-reviewer',
      teamName: 'checkout',
      roleKey: 'review',
      executor: 'codex',
      teamGoal: 'Stabilize checkout.',
      roleBrief: 'Review correctness only.',
      lineage: {
        parentAgentId: 'team-lead',
        rootAgentId: 'agent-review-compact',
        depth: 1,
        sourceKind: 'subagent',
        roleName: 'review',
      },
      collaborationContract: {
        sourceKind: 'subagent',
        contextBudget: 'minimal',
      },
    })

    recordTeamMemberLaunch({
      projectRoot,
      metadata,
      task: {
        taskId: 'task-team-minimal-1',
        title: 'Review checkout patch',
        instructions: 'Review checkout patch',
        taskType: 'read',
        workspaceMode: 'shared',
        status: 'running',
        workspacePath: projectRoot,
        blackboardVersion: 1,
        acpxSessionName: 'task-team-minimal-1',
        tmuxSession: 'cco-test',
        tmuxWindow: 'task-team-minimal-1',
        tmuxPane: '%77',
        resultSummary: null,
        resultPayloadPath: null,
        errorCode: null,
        errorMessage: null,
        createdAt: '2026-03-19T00:00:00.000Z',
        updatedAt: '2026-03-19T00:00:10.000Z',
        startedAt: '2026-03-19T00:00:05.000Z',
        finishedAt: null,
      },
      tmux: {
        sessionName: 'cco-test',
        windowName: 'task-team-minimal-1',
        paneId: '%77',
      },
      handoffPath: path.join(projectRoot, '.cco/tasks/task-team-minimal-1/handoff.json'),
    })

    const context = JSON.parse(
      await server.callTool('TeamContext', {
        projectRoot,
        team_name: 'checkout',
        context_budget: 'minimal',
      })
    )

    assert.equal(context.data.members.length, 1)
    assert.equal(context.data.members[0].name, 'checkout-reviewer')
    assert.equal(context.data.members[0].contextBudget, 'minimal')
    assert.equal(context.data.members[0].prompt, undefined)
    assert.equal(context.data.members[0].description, undefined)
    assert.equal(context.data.members[0].cwd, undefined)
    assert.equal(context.data.tasks.length, 1)
    assert.equal(context.data.tasks[0].taskId, 'task-team-minimal-1')
    assert.equal(context.data.tasks[0].status, 'running')
    assert.equal(context.data.tasks[0].workspacePath, undefined)
    assert.equal(context.data.tasks[0].handoffPath, undefined)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('MailboxDigest returns prioritized compact summaries and shutdown state', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-agent-server-mailbox-digest-'))
  const server = new ClaudeCodexOrchestratorServer({
    dispatchTask: async () => {
      throw new Error('not used')
    },
    getTask: () => null,
    getTaskHandoff: () => null,
    listTasks: () => [],
    publishSharedContext: async () => {
      throw new Error('not used')
    },
    getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
    cancelTask: async () => {
      throw new Error('not used')
    },
    listTmuxTargets: () => [],
    reconcileTask: async () => {
      throw new Error('not used')
    },
  })

  try {
    await server.callTool('SendMessage', {
      cwd: projectRoot,
      team_name: 'checkout',
      from: 'team-lead',
      type: 'broadcast',
      content: 'Shared status update',
      summary: 'Shared status update',
    })
    await server.callTool('SendMessage', {
      cwd: projectRoot,
      team_name: 'checkout',
      from: 'team-lead',
      type: 'shutdown_request',
      recipient: 'checkout-reviewer',
      summary: 'Stop after current review',
      request_id: 'shutdown-1',
    })
    await server.callTool('SendMessage', {
      cwd: projectRoot,
      team_name: 'checkout',
      from: 'implementer',
      type: 'message',
      recipient: 'checkout-reviewer',
      summary: 'Need review on retry patch',
      content: 'Need review on retry patch',
      task_id: 'task-review-1',
      role_key: 'review',
      executor: 'codex',
    })

    const digest = JSON.parse(
      await server.callTool('MailboxDigest', {
        cwd: projectRoot,
        team_name: 'checkout',
        agent_name: 'checkout-reviewer',
        task_id: 'task-review-1',
        role_key: 'review',
      })
    )

    assert.equal(digest.data.teamName, 'checkout')
    assert.equal(digest.data.agentName, 'checkout-reviewer')
    assert.equal(digest.data.taskId, 'task-review-1')
    assert.equal(digest.data.roleKey, 'review')
    assert.equal(digest.data.pendingShutdown, true)
    assert.deepEqual(digest.data.directSummaries, [
      'Stop after current review',
      'Need review on retry patch',
    ])
    assert.deepEqual(digest.data.broadcastSummaries, ['Shared status update'])
    assert.deepEqual(digest.data.latestSummaries, [
      'Stop after current review',
      'Need review on retry patch',
      'Shared status update',
    ])
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('MailboxDigest surfaces structured parent-facing completion notifications', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-agent-server-parent-digest-'))
  const server = new ClaudeCodexOrchestratorServer({
    dispatchTask: async () => {
      throw new Error('not used')
    },
    getTask: () => null,
    getTaskHandoff: () => null,
    listTasks: () => [],
    publishSharedContext: async () => {
      throw new Error('not used')
    },
    getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
    cancelTask: async () => {
      throw new Error('not used')
    },
    listTmuxTargets: () => [],
    reconcileTask: async () => {
      throw new Error('not used')
    },
  })

  try {
    const metadata = createAgentFacadeMetadata({
      agentId: 'agent-parent-digest-child',
      agentType: 'reviewer',
      description: 'Review patch',
      prompt: 'Review patch for regressions only.',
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

    recordTeamTaskCompletion({
      projectRoot,
      metadata,
      task: {
        taskId: 'task-parent-digest-1',
        title: 'Review patch',
        instructions: 'Review patch',
        taskType: 'read',
        workspaceMode: 'shared',
        status: 'succeeded',
        workspacePath: projectRoot,
        blackboardVersion: 1,
        acpxSessionName: 'task-parent-digest-1',
        tmuxSession: 'cco-test',
        tmuxWindow: 'task-parent-digest-1',
        tmuxPane: '%71',
        resultSummary: null,
        resultPayloadPath: null,
        errorCode: null,
        errorMessage: null,
        createdAt: '2026-03-19T00:00:00.000Z',
        updatedAt: '2026-03-19T00:01:00.000Z',
        startedAt: '2026-03-19T00:00:05.000Z',
        finishedAt: '2026-03-19T00:01:00.000Z',
      },
      handoff: {
        schemaVersion: 1,
        kind: 'cco-task-handoff',
        generatedAt: '2026-03-19T00:01:00.000Z',
        task: {
          taskId: 'task-parent-digest-1',
          title: 'Review patch',
          taskType: 'read',
          workspaceMode: 'shared',
          workspacePath: projectRoot,
          blackboardVersion: 1,
        },
        outcome: {
          status: 'succeeded',
          summary: 'Patch review completed without new findings.',
          errorCode: null,
          errorMessage: null,
        },
        changes: {
          changedFiles: [],
          patchPath: null,
        },
        verification: [],
        openQuestions: [],
        followUpSuggestions: [],
        continuation: {
          summary: 'No new regressions found.',
          recommendedNextPrompt: 'Continue only if needed.',
          contextPaths: [path.join(projectRoot, '.cco/tasks/task-parent-digest-1/handoff.json')],
        },
        collaboration: {
          sourceKind: 'subagent',
          contextBudget: 'minimal',
          parentAgentId: 'agent-parent',
          rootAgentId: 'agent-root',
          depth: 1,
          parentNotification: {
            recipientAgentId: 'agent-parent',
            taskId: 'task-parent-digest-1',
            handoffPath: path.join(projectRoot, '.cco/tasks/task-parent-digest-1/handoff.json'),
            status: 'succeeded',
            summary: 'review succeeded: Patch review completed without new findings.',
            changedFiles: [],
            openQuestions: [],
            followUpSuggestions: [],
            continuationSummary: 'No new regressions found.',
            recommendedNextPrompt: 'Continue only if needed.',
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
          resultPath: path.join(projectRoot, '.cco/tasks/task-parent-digest-1/result.json'),
          summaryPath: path.join(projectRoot, '.cco/tasks/task-parent-digest-1/summary.md'),
          progressPath: path.join(projectRoot, '.cco/tasks/task-parent-digest-1/progress.ndjson'),
          agentEventsPath: path.join(projectRoot, '.cco/tasks/task-parent-digest-1/agent-events.ndjson'),
          paneLogPath: path.join(projectRoot, '.cco/tasks/task-parent-digest-1/pane.log'),
          statusPath: path.join(projectRoot, '.cco/tasks/task-parent-digest-1/status.json'),
          handoffPath: path.join(projectRoot, '.cco/tasks/task-parent-digest-1/handoff.json'),
        },
      },
      summary: 'Patch review completed without new findings.',
      status: 'succeeded',
    })

    const digest = JSON.parse(
      await server.callTool('MailboxDigest', {
        cwd: projectRoot,
        team_name: 'checkout',
        agent_name: 'agent-parent',
      })
    )

    assert.equal(digest.data.parentNotifications.length, 1)
    assert.deepEqual(
      {
        from: digest.data.parentNotifications[0].from,
        to: digest.data.parentNotifications[0].to,
        taskId: digest.data.parentNotifications[0].taskId,
        status: digest.data.parentNotifications[0].status,
        summary: digest.data.parentNotifications[0].summary,
        handoffPath: digest.data.parentNotifications[0].handoffPath,
        changedFiles: digest.data.parentNotifications[0].changedFiles,
        openQuestions: digest.data.parentNotifications[0].openQuestions,
        followUpSuggestions: digest.data.parentNotifications[0].followUpSuggestions,
        continuationSummary: digest.data.parentNotifications[0].continuationSummary,
        recommendedNextPrompt: digest.data.parentNotifications[0].recommendedNextPrompt,
        resumeHint: digest.data.parentNotifications[0].resumeHint,
      },
      {
        from: 'checkout-reviewer',
        to: 'agent-parent',
        taskId: 'task-parent-digest-1',
        status: 'succeeded',
        summary: 'review succeeded: Patch review completed without new findings.',
        handoffPath: path.join(projectRoot, '.cco/tasks/task-parent-digest-1/handoff.json'),
        changedFiles: [],
        openQuestions: [],
        followUpSuggestions: [],
        continuationSummary: 'No new regressions found.',
        recommendedNextPrompt: 'Continue only if needed.',
        resumeHint: {
          resumable: false,
          nextAction: 'Inspect the compact handoff and continue orchestration from the parent agent.',
        },
      }
    )
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('AgentStatus and AgentEvents resolve facade metadata from task artifacts', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-agent-server-'))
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

    const server = new ClaudeCodexOrchestratorServer({
      dispatchTask: async () => {
        throw new Error('not used')
      },
      getTask: (root, taskId) =>
        root === projectRoot && taskId === 'task-agent-2'
          ? {
              taskId,
              title: 'Review a patch',
              instructions: 'Review the generated patch for regressions.',
              taskType: 'read',
              workspaceMode: 'shared',
              status: 'running',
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
          : null,
      getTaskHandoff: () => null,
      listTasks: (root) =>
        root === projectRoot
          ? [
              {
                taskId: 'task-agent-2',
                title: 'Review a patch',
                instructions: 'Review the generated patch for regressions.',
                taskType: 'read',
                workspaceMode: 'shared',
                status: 'running',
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
              },
            ]
          : [],
      publishSharedContext: async () => {
        throw new Error('not used')
      },
      getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
      cancelTask: async () => {
        throw new Error('not used')
      },
      listTmuxTargets: () => [],
      reconcileTask: async () => {
        throw new Error('not used')
      },
    })

    const status = JSON.parse(await server.callTool('AgentStatus', { cwd: projectRoot, agentId: 'agent-xyz' }))
    const events = JSON.parse(await server.callTool('AgentEvents', { cwd: projectRoot, agentId: 'agent-xyz' }))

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

test('AgentStatus keeps failed terminal agents resumable without treating them as explicitly closed', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-agent-server-failed-status-'))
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

    const server = new ClaudeCodexOrchestratorServer({
      dispatchTask: async () => {
        throw new Error('not used')
      },
      getTask: (root, taskId) => (root === projectRoot && taskId === 'task-agent-5' ? failedTask : null),
      getTaskHandoff: () => null,
      listTasks: (root) => (root === projectRoot ? [failedTask] : []),
      publishSharedContext: async () => {
        throw new Error('not used')
      },
      getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
      cancelTask: async () => {
        throw new Error('not used')
      },
      listTmuxTargets: () => [],
      reconcileTask: async () => failedTask,
    })

    const status = JSON.parse(await server.callTool('AgentStatus', { cwd: projectRoot, agentId: 'agent-failed' }))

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

test('AgentClose persists explicit close state and requests shutdown for running teammates', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-agent-server-close-'))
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

  let currentTask = {
    taskId: 'task-agent-close-1',
    title: 'Review checkout patch',
    instructions: 'Review checkout patch',
    taskType: 'read' as const,
    workspaceMode: 'shared' as const,
    status: 'running' as const,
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

    const server = new ClaudeCodexOrchestratorServer({
      dispatchTask: async () => {
        throw new Error('not used')
      },
      getTask: (root, taskId) =>
        root === projectRoot && taskId === 'task-agent-close-1' ? currentTask : null,
      getTaskHandoff: () => null,
      listTasks: (root) => (root === projectRoot ? [currentTask] : []),
      publishSharedContext: async () => {
        throw new Error('not used')
      },
      getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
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
      listTmuxTargets: () => [],
      reconcileTask: async () => currentTask,
    })

    const closeResult = JSON.parse(
      await server.callTool('AgentClose', {
        cwd: projectRoot,
        agentId: 'agent-close-1',
        reason: 'Stop after current review',
      })
    )
    const status = JSON.parse(await server.callTool('AgentStatus', { cwd: projectRoot, agentId: 'agent-close-1' }))
    const digest = JSON.parse(
      await server.callTool('MailboxDigest', {
        cwd: projectRoot,
        team_name: 'checkout',
        agent_name: 'checkout-reviewer',
      })
    )

    assert.equal(closeResult.data.status, 'cancel_requested')
    assert.equal(closeResult.data.terminal, false)
    assert.equal(closeResult.data.close_requested, true)
    assert.equal(closeResult.data.closed, false)
    assert.equal(closeResult.data.closed_reason, null)
    assert.equal(closeResult.data.close_request_reason, 'Stop after current review')

    assert.equal(status.data.status, 'cancel_requested')
    assert.equal(status.data.close_requested, true)
    assert.equal(status.data.closed, false)
    assert.equal(status.data.closed_reason, null)
    assert.equal(status.data.close_request_reason, 'Stop after current review')

    assert.equal(digest.data.pendingShutdown, true)
    assert.deepEqual(digest.data.decisionsNeeded, ['Stop after current review'])
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('AgentClose avoids mailbox shutdown coordination for job workers', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-agent-server-close-job-'))
  const artifacts = resolveTaskArtifacts(projectRoot, 'task-agent-close-job-1')
  const metadata = createAgentFacadeMetadata({
    agentId: 'agent-close-job-1',
    agentType: 'batch-worker',
    description: 'Apply one narrow fix only.',
    prompt: 'Apply one narrow fix only.',
    runInBackground: true,
    model: null,
    cwd: projectRoot,
    taskType: 'write',
    name: 'checkout-batch-worker',
    teamName: 'checkout',
    roleKey: 'implement',
    executor: 'codex',
    lineage: {
      parentAgentId: 'agent-parent',
      rootAgentId: 'agent-root',
      depth: 2,
      sourceKind: 'job_worker',
      roleName: 'implement',
    },
    collaborationContract: {
      sourceKind: 'job_worker',
      contextBudget: 'minimal',
    },
  })

  let currentTask = {
    taskId: 'task-agent-close-job-1',
    title: 'Apply one narrow fix',
    instructions: 'Apply one narrow fix',
    taskType: 'write' as const,
    workspaceMode: 'isolated' as const,
    status: 'running' as const,
    workspacePath: path.join(projectRoot, '.cco/worktrees/task-agent-close-job-1'),
    blackboardVersion: 3,
    acpxSessionName: 'task-agent-close-job-1',
    tmuxSession: 'cco-test',
    tmuxWindow: 'task-agent-close-job-1',
    tmuxPane: '%41',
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

    const server = new ClaudeCodexOrchestratorServer({
      dispatchTask: async () => {
        throw new Error('not used')
      },
      getTask: (root, taskId) =>
        root === projectRoot && taskId === 'task-agent-close-job-1' ? currentTask : null,
      getTaskHandoff: () => null,
      listTasks: (root) => (root === projectRoot ? [currentTask] : []),
      publishSharedContext: async () => {
        throw new Error('not used')
      },
      getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
      cancelTask: async (root, taskId) => {
        assert.equal(root, projectRoot)
        assert.equal(taskId, 'task-agent-close-job-1')
        currentTask = {
          ...currentTask,
          status: 'cancel_requested',
          updatedAt: '2026-03-19T00:00:10.000Z',
        }
        return currentTask
      },
      listTmuxTargets: () => [],
      reconcileTask: async () => currentTask,
    })

    const closeResult = JSON.parse(
      await server.callTool('AgentClose', {
        cwd: projectRoot,
        agentId: 'agent-close-job-1',
        reason: 'Stop the current narrow batch step',
      })
    )
    const digest = JSON.parse(
      await server.callTool('MailboxDigest', {
        cwd: projectRoot,
        team_name: 'checkout',
      })
    )

    assert.equal(closeResult.data.status, 'cancel_requested')
    assert.equal(closeResult.data.close_requested, true)
    assert.equal(closeResult.data.close_request_id, null)
    assert.equal(digest.data.totalEvents, 0)
    assert.equal(digest.data.pendingShutdown, false)
    assert.deepEqual(digest.data.decisionsNeeded, [])
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('AgentWait and AgentResult return agent-native terminal metadata and continuation digest', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-agent-server-result-'))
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
    teamGoal: 'Stabilize checkout with a mixed Claude and Codex team.',
    roleBrief: 'Review correctness only.',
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
      changes: {
        changedFiles: [],
        patchPath: null,
      },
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

    const server = new ClaudeCodexOrchestratorServer({
      dispatchTask: async () => {
        throw new Error('not used')
      },
      getTask: (root, taskId) => (root === projectRoot && taskId === 'task-agent-3' ? terminalTask : null),
      getTaskHandoff: (root, taskId) => (root === projectRoot && taskId === 'task-agent-3' ? handoff : null),
      listTasks: (root) => (root === projectRoot ? [terminalTask] : []),
      publishSharedContext: async () => {
        throw new Error('not used')
      },
      getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
      cancelTask: async () => {
        throw new Error('not used')
      },
      listTmuxTargets: () => [],
      reconcileTask: async () => terminalTask,
    })

    const waited = JSON.parse(
      await server.callTool('AgentWait', { cwd: projectRoot, agentId: 'agent-terminal', timeoutMs: 1 })
    )
    const result = JSON.parse(await server.callTool('AgentResult', { cwd: projectRoot, agentId: 'agent-terminal' }))

    assert.equal(waited.data.status, 'completed')
    assert.equal(waited.data.terminal, true)
    assert.equal(waited.data.terminal_kind, 'succeeded')
    assert.equal(waited.data.resumable, false)
    assert.deepEqual(waited.data.lineage, metadata.lineage)
    assert.equal(waited.data.context_budget, 'minimal')
    assert.deepEqual(waited.data.continuation_digest, {
      summary: 'No new regressions found.',
      recommended_next_prompt: 'Continue from the handoff only if Claude needs deeper evidence.',
      context_paths: [artifacts.handoffPath, artifacts.summaryPath],
    })
    assert.deepEqual(waited.data.collaboration_summary, {
      team_name: 'checkout',
      role_key: 'review',
      executor: 'codex',
      source_kind: 'subagent',
      context_budget: 'minimal',
      parent_agent_id: 'team-lead',
      root_agent_id: 'agent-terminal',
      depth: 1,
    })

    assert.equal(result.data.status, 'succeeded')
    assert.equal(result.data.terminal, true)
    assert.equal(result.data.terminal_kind, 'succeeded')
    assert.deepEqual(result.data.lineage, metadata.lineage)
    assert.equal(result.data.context_budget, 'minimal')
    assert.deepEqual(result.data.continuation_digest, {
      summary: 'No new regressions found.',
      recommended_next_prompt: 'Continue from the handoff only if Claude needs deeper evidence.',
      context_paths: [artifacts.handoffPath, artifacts.summaryPath],
    })
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('AgentWait and AgentResult keep job worker completion payloads compact', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-agent-server-job-result-'))
  const artifacts = resolveTaskArtifacts(projectRoot, 'task-agent-job-result-1')
  const metadata = createAgentFacadeMetadata({
    agentId: 'agent-job-result-1',
    agentType: 'batch-worker',
    description: 'Apply one narrow fix only.',
    prompt: 'Apply one narrow fix only and return a compact result.',
    runInBackground: true,
    model: null,
    cwd: projectRoot,
    taskType: 'write',
    name: 'checkout-batch-worker',
    teamName: 'checkout',
    roleKey: 'implement',
    executor: 'codex',
    lineage: {
      parentAgentId: 'agent-parent',
      rootAgentId: 'agent-root',
      depth: 2,
      sourceKind: 'job_worker',
      roleName: 'implement',
    },
    collaborationContract: {
      sourceKind: 'job_worker',
      contextBudget: 'minimal',
    },
  })

  try {
    mkdirSync(artifacts.taskDir, { recursive: true })
    writeFileSync(artifacts.requestPath, `${JSON.stringify({ agentFacade: metadata }, null, 2)}\n`)

    const terminalTask = {
      taskId: 'task-agent-job-result-1',
      title: 'Apply one narrow fix',
      instructions: 'Apply one narrow fix only and return a compact result.',
      taskType: 'write' as const,
      workspaceMode: 'isolated' as const,
      status: 'succeeded' as const,
      workspacePath: path.join(projectRoot, '.cco/worktrees/task-agent-job-result-1'),
      blackboardVersion: 2,
      acpxSessionName: 'task-agent-job-result-1',
      tmuxSession: 'cco-test',
      tmuxWindow: 'task-agent-job-result-1',
      tmuxPane: '%42',
      resultSummary: 'Applied one narrow fix.',
      resultPayloadPath: artifacts.handoffPath,
      errorCode: null,
      errorMessage: null,
      createdAt: '2026-03-19T00:00:00.000Z',
      updatedAt: '2026-03-19T00:01:00.000Z',
      startedAt: '2026-03-19T00:00:05.000Z',
      finishedAt: '2026-03-19T00:01:00.000Z',
    }

    const handoff = {
      schemaVersion: 1,
      kind: 'cco-task-handoff',
      generatedAt: '2026-03-19T00:01:00.000Z',
      task: {
        taskId: 'task-agent-job-result-1',
        title: 'Apply one narrow fix',
        taskType: 'write' as const,
        workspaceMode: 'isolated' as const,
        workspacePath: terminalTask.workspacePath,
        blackboardVersion: 2,
      },
      outcome: {
        status: 'succeeded' as const,
        summary: 'Applied one narrow fix.',
        errorCode: null,
        errorMessage: null,
      },
      changes: {
        changedFiles: ['src/checkout.ts'],
        patchPath: artifacts.patchPath,
      },
      verification: [{ command: 'pnpm test -- checkout', status: 'passed' as const }],
      openQuestions: [],
      followUpSuggestions: ['Dispatch the next narrow job only if Claude still needs another isolated change.'],
      continuation: {
        summary: 'Applied one narrow fix.',
        recommendedNextPrompt: 'Dispatch the next narrow job only if another isolated change is still needed.',
        contextPaths: [artifacts.handoffPath],
      },
      collaboration: {
        sourceKind: 'job_worker' as const,
        contextBudget: 'minimal' as const,
        parentAgentId: 'agent-parent',
        rootAgentId: 'agent-root',
        depth: 2,
        parentNotification: null,
        resumeHint: {
          resumable: false,
          nextAction: 'Inspect the compact handoff only if another narrow job is needed next.',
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

    const server = new ClaudeCodexOrchestratorServer({
      dispatchTask: async () => {
        throw new Error('not used')
      },
      getTask: (root, taskId) =>
        root === projectRoot && taskId === 'task-agent-job-result-1' ? terminalTask : null,
      getTaskHandoff: (root, taskId) =>
        root === projectRoot && taskId === 'task-agent-job-result-1' ? handoff : null,
      listTasks: (root) => (root === projectRoot ? [terminalTask] : []),
      publishSharedContext: async () => {
        throw new Error('not used')
      },
      getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
      cancelTask: async () => {
        throw new Error('not used')
      },
      listTmuxTargets: () => [],
      reconcileTask: async () => terminalTask,
    })

    const waited = JSON.parse(
      await server.callTool('AgentWait', { cwd: projectRoot, agentId: 'agent-job-result-1', timeoutMs: 1 })
    )
    const result = JSON.parse(
      await server.callTool('AgentResult', { cwd: projectRoot, agentId: 'agent-job-result-1' })
    )

    assert.equal(waited.data.source_kind, 'job_worker')
    assert.equal(waited.data.context_budget, 'minimal')
    assert.equal(waited.data.prompt, undefined)
    assert.equal(waited.data.description, undefined)
    assert.equal(waited.data.team_name, undefined)
    assert.equal(waited.data.team_context, undefined)
    assert.equal(waited.data.collaboration_summary, undefined)
    assert.equal(waited.data.parent_notification, undefined)
    assert.deepEqual(waited.data.continuation_digest, {
      summary: 'Applied one narrow fix.',
      recommended_next_prompt: 'Dispatch the next narrow job only if another isolated change is still needed.',
      context_paths: [artifacts.handoffPath],
    })

    assert.equal(result.data.source_kind, 'job_worker')
    assert.equal(result.data.context_budget, 'minimal')
    assert.equal(result.data.prompt, undefined)
    assert.equal(result.data.description, undefined)
    assert.equal(result.data.team_name, undefined)
    assert.equal(result.data.team_context, undefined)
    assert.equal(result.data.collaboration_summary, undefined)
    assert.equal(result.data.parent_notification, undefined)
    assert.deepEqual(result.data.continuation_digest, {
      summary: 'Applied one narrow fix.',
      recommended_next_prompt: 'Dispatch the next narrow job only if another isolated change is still needed.',
      context_paths: [artifacts.handoffPath],
    })
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('Agent resume returns compact resume context and parent notification for terminal subagents', async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-agent-server-resume-'))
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
      changes: {
        changedFiles: [],
        patchPath: null,
      },
      verification: [],
      openQuestions: [],
      followUpSuggestions: [],
      continuation: {
        summary: 'No new regressions found.',
        recommendedNextPrompt: 'Continue only if Claude needs deeper evidence.',
        contextPaths: [artifacts.handoffPath],
      },
      collaboration: {
        sourceKind: 'subagent',
        contextBudget: 'minimal',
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

    const server = new ClaudeCodexOrchestratorServer({
      dispatchTask: async () => {
        throw new Error('not used')
      },
      getTask: (root, taskId) => (root === projectRoot && taskId === 'task-agent-4' ? terminalTask : null),
      getTaskHandoff: (root, taskId) => (root === projectRoot && taskId === 'task-agent-4' ? handoff : null),
      listTasks: (root) => (root === projectRoot ? [terminalTask] : []),
      publishSharedContext: async () => {
        throw new Error('not used')
      },
      getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
      cancelTask: async () => {
        throw new Error('not used')
      },
      listTmuxTargets: () => [],
      reconcileTask: async () => terminalTask,
    })

    const resumed = JSON.parse(
      await server.callTool('Agent', {
        cwd: projectRoot,
        prompt: 'Resume delegated agent',
        resume: 'agent-resume',
        run_in_background: true,
      })
    )

    assert.equal(resumed.data.status, 'completed')
    assert.equal(resumed.data.resumed, true)
    assert.equal(resumed.data.closed, false)
    assert.equal(resumed.data.closed_reason, null)
    assert.deepEqual(resumed.data.parent_notification, {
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
    })
    assert.deepEqual(resumed.data.resume_context, {
      resumed_from_agent_id: 'agent-resume',
      task_id: 'task-agent-4',
      current_status: 'succeeded',
      result_available: true,
      handoff_path: artifacts.handoffPath,
      handoff_summary: 'Patch review completed without new findings.',
      continuation_digest: {
        summary: 'No new regressions found.',
        recommended_next_prompt: 'Continue only if Claude needs deeper evidence.',
        context_paths: [artifacts.handoffPath],
      },
      parent_notification: {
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
      resume_hint: {
        resumable: false,
        nextAction: 'Inspect the compact handoff and continue orchestration from the parent agent.',
      },
    })
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})
