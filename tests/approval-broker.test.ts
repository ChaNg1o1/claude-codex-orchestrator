import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { ApprovalBroker } from '../src/approval-broker.js'
import { normalizeAppServerNotification, extractTurnSummary, mapTurnStatusToTaskStatus } from '../src/event-normalizer.js'
import { resolveStateDbPath, resolveTaskArtifacts } from '../src/paths.js'
import { TaskStore } from '../src/store.js'
import type { TaskRecord, TaskArtifacts } from '../src/types.js'

function createProjectWithStore(): { projectRoot: string; cleanup: () => void } {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-approval-'))
  // Initialize a git repo so paths resolve
  writeFileSync(path.join(projectRoot, 'README.md'), '# test\n')
  execFileSync('git', ['init'], { cwd: projectRoot })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: projectRoot })
  execFileSync('git', ['config', 'user.email', 'test@test.com'], { cwd: projectRoot })
  execFileSync('git', ['add', '.'], { cwd: projectRoot })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: projectRoot })

  // Create a task in the store
  const store = new TaskStore(resolveStateDbPath(projectRoot))
  store.createTask({
    taskId: 'task-approval-1',
    title: 'Test approval',
    instructions: 'Test',
    taskType: 'read',
    workspaceMode: 'shared',
    workspacePath: projectRoot,
    blackboardVersion: 0,
    acpxSessionName: 'task-approval-1',
  })
  store.close()

  return {
    projectRoot,
    cleanup: () => rmSync(projectRoot, { recursive: true, force: true }),
  }
}

function createTaskArtifacts(projectRoot: string, taskId: string): TaskArtifacts {
  const artifacts = resolveTaskArtifacts(projectRoot, taskId)
  mkdirSync(artifacts.taskDir, { recursive: true })
  return artifacts
}

function createMinimalTaskRecord(taskId: string, projectRoot: string): TaskRecord {
  return {
    taskId,
    title: 'Test',
    instructions: 'Test',
    taskType: 'read',
    workspaceMode: 'shared',
    status: 'running',
    workspacePath: projectRoot,
    blackboardVersion: 0,
    acpxSessionName: taskId,
    tmuxSession: null,
    tmuxWindow: null,
    tmuxPane: null,
    workerPid: null,
    executorKind: 'codex',
    runtimeKind: 'codex_app_server',
    backendThreadId: 'thread-001',
    backendTurnId: 'turn-001',
    approvalState: 'none',
    lastEventCursor: null,
    resultSummary: null,
    resultPayloadPath: null,
    errorCode: null,
    errorMessage: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
  }
}

// ---------------------------------------------------------------------------
// ApprovalBroker tests
// ---------------------------------------------------------------------------

test('approval broker persists and resolves approval requests', () => {
  const { projectRoot, cleanup } = createProjectWithStore()

  try {
    const broker = new ApprovalBroker()

    // Record a request
    const request = broker.recordRequest(
      projectRoot,
      'task-approval-1',
      'req-42',
      'command_execution',
      'Execute: npm test',
      { command: ['npm', 'test'] },
    )

    assert.ok(request.approvalId.startsWith('approval-'))
    assert.equal(request.taskId, 'task-approval-1')
    assert.equal(request.kind, 'command_execution')
    assert.equal(request.resolution, null)

    // Verify task state updated
    const store = new TaskStore(resolveStateDbPath(projectRoot))
    try {
      const task = store.getTask('task-approval-1')
      assert.equal(task?.approvalState, 'awaiting_approval')
    } finally {
      store.close()
    }

    // List pending
    assert.equal(broker.listPending().length, 1)
    assert.equal(broker.listPending('task-approval-1').length, 1)
    assert.equal(broker.listPending('other-task').length, 0)

    // Resolve
    const resolved = broker.resolve(projectRoot, request.approvalId, 'approved')
    assert.equal(resolved.resolution, 'approved')
    assert.ok(resolved.resolvedAt)

    // Pending list should be empty now
    assert.equal(broker.listPending().length, 0)

    // Verify task state updated
    const store2 = new TaskStore(resolveStateDbPath(projectRoot))
    try {
      const task = store2.getTask('task-approval-1')
      assert.equal(task?.approvalState, 'approved')
    } finally {
      store2.close()
    }

    // Verify approvals.ndjson was written
    const approvalsPath = path.join(projectRoot, '.cco', 'tasks', 'task-approval-1', 'approvals.ndjson')
    assert.ok(existsSync(approvalsPath))
    const lines = readFileSync(approvalsPath, 'utf8').trim().split('\n')
    assert.equal(lines.length, 2) // request + resolution
    assert.match(lines[0], /command_execution/)
    assert.match(lines[1], /resolved/)
  } finally {
    cleanup()
  }
})

test('approval broker rejects resolution of unknown approval', () => {
  const { projectRoot, cleanup } = createProjectWithStore()

  try {
    const broker = new ApprovalBroker()
    assert.throws(
      () => broker.resolve(projectRoot, 'nonexistent-id', 'approved'),
      /Unknown approval/,
    )
  } finally {
    cleanup()
  }
})

test('approval broker maps app-server methods to approval kinds', () => {
  assert.equal(ApprovalBroker.mapMethodToKind('item/commandExecution/requestApproval'), 'command_execution')
  assert.equal(ApprovalBroker.mapMethodToKind('item/fileChange/requestApproval'), 'file_change')
  assert.equal(ApprovalBroker.mapMethodToKind('applyPatchApproval'), 'apply_patch')
  assert.equal(ApprovalBroker.mapMethodToKind('item/permissions/requestApproval'), 'permissions_request')
  assert.equal(ApprovalBroker.mapMethodToKind('mcpServer/elicitation/request'), 'mcp_elicitation')
  assert.equal(ApprovalBroker.mapMethodToKind('item/tool/requestUserInput'), 'tool_user_input')
  assert.equal(ApprovalBroker.mapMethodToKind('some/unknown/method'), 'unknown')
})

// ---------------------------------------------------------------------------
// Event normalizer tests
// ---------------------------------------------------------------------------

test('event normalizer writes status.json for turnCompleted', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-eventnorm-'))

  try {
    const task = createMinimalTaskRecord('task-norm-1', projectRoot)
    const artifacts = createTaskArtifacts(projectRoot, 'task-norm-1')

    const result = normalizeAppServerNotification(
      'turnCompleted',
      {
        threadId: 'thread-001',
        turn: {
          id: 'turn-001',
          status: 'completed',
          items: [
            {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: 'All tests pass.' }],
            },
          ],
        },
      },
      task,
      artifacts,
    )

    assert.ok(result)
    assert.equal(result.phase, 'completed')
    assert.equal(result.status, 'succeeded')
    assert.match(result.summary, /All tests pass/)

    // Verify status.json was written
    assert.ok(existsSync(artifacts.statusPath))
    const statusJson = JSON.parse(readFileSync(artifacts.statusPath, 'utf8'))
    assert.equal(statusJson.phase, 'completed')
    assert.match(statusJson.summary, /All tests pass/)

    // Verify agent-events.ndjson was appended
    assert.ok(existsSync(artifacts.agentEventsPath))
    const events = readFileSync(artifacts.agentEventsPath, 'utf8').trim().split('\n')
    assert.ok(events.length >= 1)
    const lastEvent = JSON.parse(events[events.length - 1])
    assert.equal(lastEvent.subtype, 'task_notification')
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('event normalizer writes status.json for turnStarted', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-eventnorm-'))

  try {
    const task = createMinimalTaskRecord('task-norm-2', projectRoot)
    const artifacts = createTaskArtifacts(projectRoot, 'task-norm-2')

    const result = normalizeAppServerNotification(
      'turnStarted',
      { threadId: 'thread-001', turnId: 'turn-001' },
      task,
      artifacts,
    )

    assert.ok(result)
    assert.equal(result.phase, 'running')
    assert.equal(result.status, 'running')
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('event normalizer handles unknown notification methods gracefully', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-eventnorm-'))

  try {
    const task = createMinimalTaskRecord('task-norm-3', projectRoot)
    const artifacts = createTaskArtifacts(projectRoot, 'task-norm-3')

    const result = normalizeAppServerNotification(
      'someUnknownMethod',
      { data: 'hello' },
      task,
      artifacts,
    )

    // Should return null for unknown methods
    assert.equal(result, null)

    // But should still append to agent-events
    assert.ok(existsSync(artifacts.agentEventsPath))
    const events = readFileSync(artifacts.agentEventsPath, 'utf8').trim().split('\n')
    const event = JSON.parse(events[0])
    assert.equal(event.type, 'app_server_notification')
    assert.equal(event.method, 'someUnknownMethod')
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('extractTurnSummary extracts text from assistant message items', () => {
  const summary = extractTurnSummary({
    id: 'turn-1',
    status: 'completed',
    items: [
      {
        type: 'message',
        role: 'assistant',
        content: [
          { type: 'output_text', text: 'Fixed the bug in checkout.' },
          { type: 'output_text', text: 'All tests pass now.' },
        ],
      },
    ],
  })

  assert.match(summary, /Fixed the bug/)
  assert.match(summary, /All tests pass/)
})

test('extractTurnSummary falls back to turn error message', () => {
  const summary = extractTurnSummary({
    id: 'turn-err',
    status: 'error',
    error: { message: 'Rate limit exceeded' },
    items: [],
  })

  assert.match(summary, /Rate limit exceeded/)
})

test('mapTurnStatusToTaskStatus maps known statuses', () => {
  assert.equal(mapTurnStatusToTaskStatus('completed'), 'succeeded')
  assert.equal(mapTurnStatusToTaskStatus('error'), 'failed')
  assert.equal(mapTurnStatusToTaskStatus('interrupted'), 'cancelled')
  assert.equal(mapTurnStatusToTaskStatus('in_progress'), 'running')
  assert.equal(mapTurnStatusToTaskStatus('something_else'), null)
})
