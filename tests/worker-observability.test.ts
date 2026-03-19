import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { resolveTaskArtifacts } from '../src/paths.js'
import { WorkerEventObserver } from '../src/worker-observability.js'

function createObserverFixture() {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-observer-'))
  const artifacts = resolveTaskArtifacts(projectRoot, 'task-observe')
  const renderedStdout: string[] = []

  const observer = new WorkerEventObserver({
    taskId: 'task-observe',
    title: 'Inspect delegated worker output',
    taskType: 'read',
    workspaceMode: 'shared',
    workspacePath: '/tmp/demo-workspace',
    sessionName: 'task-observe',
    artifacts,
    now: () => new Date('2026-03-17T12:34:56.000Z'),
    writeStdout: (text) => {
      renderedStdout.push(text)
    },
  })

  return {
    observer,
    artifacts,
    projectRoot,
    renderedStdout,
  }
}

test('worker observer keeps raw ndjson but renders pane output for humans', () => {
  const fixture = createObserverFixture()

  try {
    fixture.observer.start()
    fixture.observer.notePhase('ensure_session', 'Ensuring acpx session')
    fixture.observer.handleStdout('sess-123\t(created)\n')
    fixture.observer.handleStdout('{"type":"session_ensured"}\n')
    fixture.observer.notePhase('dispatch_prompt', 'Dispatching task prompt to Codex')
    fixture.observer.handleStdout(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        result: {
          sessionId: 'sess-123',
          modes: {
            currentModeId: 'read-only',
          },
          models: {
            currentModelId: 'gpt-5.4',
          },
        },
      })}\n`
    )
    fixture.observer.handleStdout(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-123',
          update: {
            sessionUpdate: 'usage_update',
            used: 1000,
            size: 8000,
          },
        },
      })}\n`
    )
    fixture.observer.handleStdout(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-123',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call-1',
            title: 'Read SKILL.md',
            kind: 'read',
            status: 'in_progress',
            locations: [
              {
                path: '/tmp/demo-workspace/SKILL.md',
              },
            ],
            rawInput: {
              process_id: '4242',
            },
          },
        },
      })}\n`
    )
    fixture.observer.handleStdout(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-123',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: 'Using',
            },
          },
        },
      })}\n`
    )
    fixture.observer.handleStdout(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-123',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: ' the required startup skill first.',
            },
          },
        },
      })}\n`
    )
    fixture.observer.handleStdout(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-123',
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: {
              type: 'text',
              text: 'Need',
            },
          },
        },
      })}\n`
    )
    fixture.observer.handleStdout(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-123',
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: {
              type: 'text',
              text: ' to open the skill file.',
            },
          },
        },
      })}\n`
    )
    fixture.observer.handleStdout(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-123',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call-1',
            status: 'completed',
            rawOutput: {
              exit_code: 0,
              duration: {
                secs: 0,
                nanos: 51000000,
              },
            },
          },
        },
      })}\n`
    )
    fixture.observer.handleStdout(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 9,
        method: 'session/request_permission',
        params: {
          sessionId: 'sess-123',
          toolCall: {
            toolCallId: 'call-2',
            title: 'Run mkdir -p /tmp/demo-workspace/.cco/tasks/task-observe',
          },
        },
      })}\n`
    )
    fixture.observer.complete({
      status: 'succeeded',
      summary: 'Printed HelloWorld.',
    })

    const rawProgress = readFileSync(fixture.artifacts.progressPath, 'utf8')
    const paneLog = readFileSync(fixture.artifacts.paneLogPath, 'utf8')
    const statusSnapshot = JSON.parse(readFileSync(fixture.artifacts.statusPath, 'utf8')) as {
      phase: string
      status: string
      lastActivity: string
      activeTool: { toolCallId: string } | null
      tokensUsed: number
      tokensBudget: number
      toolUses: number | null
    }

    assert.match(rawProgress, /"sessionUpdate":"tool_call"/)
    assert.match(rawProgress, /"session\/request_permission"/)

    assert.match(paneLog, /Codex-backed Worker/)
    assert.match(paneLog, /Backend: Codex-backed/)
    assert.match(paneLog, /phase=ensure_session/)
    assert.match(paneLog, /acpx session ensured/)
    assert.match(paneLog, /session ready \| id=sess-123 \| mode=read-only \| model=gpt-5\.4/)
    assert.match(paneLog, /usage \| 1000\/8000/)
    assert.match(paneLog, /tool start \| read \| pid=4242 \| Read SKILL\.md/)
    assert.match(paneLog, /message \| Using the required startup skill first\./)
    assert.match(paneLog, /thinking \| Need to open the skill file\./)
    assert.match(paneLog, /tool done \| read \| pid=4242 \| exit=0 \| 51ms \| Read SKILL\.md/)
    assert.match(paneLog, /permission pending \| Run mkdir -p \/tmp\/demo-workspace\/\.cco\/tasks\/task-observe/)
    assert.match(paneLog, /done \| succeeded \| Printed HelloWorld\./)
    assert.doesNotMatch(paneLog, /"jsonrpc":"2\.0"/)

    assert.equal(statusSnapshot.phase, 'completed')
    assert.equal(statusSnapshot.status, 'succeeded')
    assert.equal(statusSnapshot.tokensUsed, 1000)
    assert.equal(statusSnapshot.tokensBudget, 8000)
    assert.equal(statusSnapshot.toolUses, 1)
    assert.equal(statusSnapshot.activeTool, null)
    assert.equal(statusSnapshot.lastActivity, 'Printed HelloWorld.')

    assert.match(fixture.renderedStdout.join(''), /tool start \| read \| pid=4242/)
  } finally {
    rmSync(fixture.projectRoot, { recursive: true, force: true })
  }
})

test('worker observer keeps usage unknown until usage and tool events arrive', () => {
  const fixture = createObserverFixture()

  try {
    fixture.observer.start()
    fixture.observer.complete({
      status: 'succeeded',
      summary: 'No usage events were emitted.',
    })

    const statusSnapshot = JSON.parse(readFileSync(fixture.artifacts.statusPath, 'utf8')) as {
      tokensUsed: number | null
      tokensBudget: number | null
      toolUses: number | null
    }

    assert.equal(statusSnapshot.tokensUsed, null)
    assert.equal(statusSnapshot.tokensBudget, null)
    assert.equal(statusSnapshot.toolUses, null)
  } finally {
    rmSync(fixture.projectRoot, { recursive: true, force: true })
  }
})

test('worker observer surfaces team context in the human-readable pane header', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-observer-team-'))
  const artifacts = resolveTaskArtifacts(projectRoot, 'task-team-observe')
  const observer = new WorkerEventObserver({
    taskId: 'task-team-observe',
    title: 'Review checkout patch',
    taskType: 'read',
    workspaceMode: 'shared',
    workspacePath: '/tmp/demo-workspace',
    sessionName: 'task-team-observe',
    artifacts,
    nativeAgent: {
      schemaVersion: 1,
      kind: 'cco-native-agent-request',
      agentId: 'agent-team-observe',
      agentType: 'reviewer',
      description: 'Review checkout patch',
      prompt: 'Review the patch only.',
      runInBackground: true,
      model: null,
      cwd: '/tmp/demo-workspace',
      taskType: 'read',
      name: 'checkout-reviewer',
      teamName: 'checkout',
      roleKey: 'review',
      executor: 'codex',
      teamGoal: 'Stabilize checkout with a mixed Claude and Codex team.',
      roleBrief: 'Review correctness only.',
      color: 'cyan',
      isSplitpane: true,
      teamContext: {
        teamConfigPath: '/tmp/demo-workspace/.cco/teams/checkout/config.json',
        taskListPath: '/tmp/demo-workspace/.cco/teams/checkout/task-list.json',
        mailboxPath: '/tmp/demo-workspace/.cco/teams/checkout/mailbox.ndjson',
      },
    },
    now: () => new Date('2026-03-18T12:34:56.000Z'),
  })

  try {
    observer.start()
    const paneLog = readFileSync(artifacts.paneLogPath, 'utf8')
    const statusSnapshot = JSON.parse(readFileSync(artifacts.statusPath, 'utf8')) as {
      teamName: string | null
      memberName: string | null
      roleKey: string | null
      executor: string | null
      isSplitpane: boolean
    }

    assert.match(paneLog, /Team: checkout/)
    assert.match(paneLog, /Teammate: checkout-reviewer/)
    assert.match(paneLog, /Role: review/)
    assert.match(paneLog, /Executor: codex/)
    assert.match(paneLog, /Split pane: yes/)
    assert.equal(statusSnapshot.teamName, 'checkout')
    assert.equal(statusSnapshot.memberName, 'checkout-reviewer')
    assert.equal(statusSnapshot.roleKey, 'review')
    assert.equal(statusSnapshot.executor, 'codex')
    assert.equal(statusSnapshot.isSplitpane, true)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('worker observer suppresses interactive team metadata in job worker pane headers', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-observer-job-worker-'))
  const artifacts = resolveTaskArtifacts(projectRoot, 'task-job-worker-observe')
  const observer = new WorkerEventObserver({
    taskId: 'task-job-worker-observe',
    title: 'Apply one narrow checkout fix',
    taskType: 'write',
    workspaceMode: 'isolated',
    workspacePath: '/tmp/demo-workspace/.cco/worktrees/task-job-worker-observe',
    sessionName: 'task-job-worker-observe',
    artifacts,
    nativeAgent: {
      schemaVersion: 1,
      kind: 'cco-native-agent-request',
      agentId: 'agent-job-worker-observe',
      agentType: 'batch-worker',
      description: 'Apply one narrow checkout fix',
      prompt: 'Apply one narrow checkout fix only.',
      runInBackground: true,
      model: null,
      cwd: '/tmp/demo-workspace',
      taskType: 'write',
      name: 'checkout-batch-worker',
      teamName: 'checkout',
      roleKey: 'implement',
      executor: 'codex',
      teamGoal: 'Stabilize checkout with a mixed Claude and Codex team.',
      roleBrief: 'Apply one isolated fix only.',
      color: 'cyan',
      isSplitpane: true,
      lineage: {
        agentId: 'agent-job-worker-observe',
        parentAgentId: 'agent-parent',
        rootAgentId: 'agent-root',
        depth: 2,
        sourceKind: 'job_worker',
        roleName: 'implement',
      },
      collaborationContract: {
        schemaVersion: 1,
        sourceKind: 'job_worker',
        contextBudget: 'minimal',
        summaryPreference: 'compact',
        defaultEscalationPath: 'capsule_then_raw',
      },
      teamContext: {
        teamConfigPath: '/tmp/demo-workspace/.cco/teams/checkout/config.json',
        taskListPath: '/tmp/demo-workspace/.cco/teams/checkout/task-list.json',
        mailboxPath: '/tmp/demo-workspace/.cco/teams/checkout/mailbox.ndjson',
      },
    },
    now: () => new Date('2026-03-19T12:34:56.000Z'),
  })

  try {
    observer.start()
    const paneLog = readFileSync(artifacts.paneLogPath, 'utf8')

    assert.doesNotMatch(paneLog, /Team: checkout/)
    assert.doesNotMatch(paneLog, /Teammate: checkout-batch-worker/)
    assert.doesNotMatch(paneLog, /Role: implement/)
    assert.doesNotMatch(paneLog, /Team goal: Stabilize checkout/)
    assert.doesNotMatch(paneLog, /Role brief: Apply one isolated fix only\./)
    assert.doesNotMatch(paneLog, /Split pane: yes/)
    assert.match(paneLog, /Executor: codex/)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('worker observer emits task_notification with tool_uses in agent-events.ndjson', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-observer-e2e-notify-'))
  const artifacts = resolveTaskArtifacts(projectRoot, 'task-e2e-notify')
  const observer = new WorkerEventObserver({
    taskId: 'task-e2e-notify',
    title: 'E2E notification test',
    taskType: 'read',
    workspaceMode: 'shared',
    workspacePath: '/tmp/demo-workspace',
    sessionName: 'task-e2e-notify',
    artifacts,
    nativeAgent: {
      schemaVersion: 1,
      kind: 'cco-native-agent-request',
      agentId: 'agent-e2e-notify',
      agentType: 'default',
      description: 'E2E notification test',
      prompt: 'Test tool_uses notification.',
      runInBackground: true,
      model: null,
      cwd: '/tmp/demo-workspace',
      taskType: 'read',
      name: null,
      teamName: null,
      roleKey: null,
      executor: 'codex',
      teamGoal: null,
      roleBrief: null,
      color: null,
      isSplitpane: false,
      lineage: {
        agentId: 'agent-e2e-notify',
        parentAgentId: null,
        rootAgentId: 'agent-e2e-notify',
        depth: 0,
        sourceKind: 'direct',
        roleName: null,
      },
      collaborationContract: {
        schemaVersion: 1,
        sourceKind: 'direct',
        contextBudget: 'balanced',
        summaryPreference: 'compact',
        defaultEscalationPath: 'capsule_then_raw',
      },
      teamContext: null,
    },
    now: () => new Date('2026-03-19T14:00:00.000Z'),
  })

  try {
    observer.start()
    observer.notePhase('dispatch_prompt', 'Dispatching task prompt')
    observer.handleStdout(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        result: {
          sessionId: 'sess-e2e',
          modes: { currentModeId: 'read-only' },
          models: { currentModelId: 'gpt-5.4' },
        },
      })}\n`
    )
    observer.handleStdout(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-e2e',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call-e2e-1',
            title: 'Read README.md',
            kind: 'read',
            status: 'in_progress',
            locations: [{ path: '/tmp/demo-workspace/README.md' }],
            rawInput: { process_id: '9999' },
          },
        },
      })}\n`
    )
    observer.handleStdout(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-e2e',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call-e2e-1',
            status: 'completed',
            rawOutput: {
              exit_code: 0,
              duration: { secs: 0, nanos: 30000000 },
            },
          },
        },
      })}\n`
    )
    observer.complete({
      status: 'succeeded',
      summary: 'Read one file successfully.',
    })

    const eventsText = readFileSync(artifacts.agentEventsPath, 'utf8')
    const events = eventsText
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)) as Array<{
      type: string
      subtype: string
      usage?: { tool_uses?: number | null }
    }>

    const notification = events.find((e) => e.subtype === 'task_notification')
    assert.ok(notification, 'expected a task_notification event')
    assert.equal(notification!.usage?.tool_uses, 1)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})
