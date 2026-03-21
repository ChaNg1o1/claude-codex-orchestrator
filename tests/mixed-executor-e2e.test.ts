import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { AgentFacade, type ServiceLike } from '../src/facade.js'
import { ApprovalBroker } from '../src/approval-broker.js'
import { normalizeAppServerNotification } from '../src/event-normalizer.js'
import { resolveStateDbPath, resolveTaskArtifacts } from '../src/paths.js'
import { TaskStore } from '../src/store.js'
import type { TaskRecord } from '../src/types.js'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createProjectWithTask(taskId: string): { projectRoot: string; cleanup: () => void } {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-e2e-mixed-'))
  writeFileSync(path.join(projectRoot, 'README.md'), '# e2e\n')
  execFileSync('git', ['init'], { cwd: projectRoot })
  execFileSync('git', ['config', 'user.name', 'E2E'], { cwd: projectRoot })
  execFileSync('git', ['config', 'user.email', 'e2e@test.com'], { cwd: projectRoot })
  execFileSync('git', ['add', '.'], { cwd: projectRoot })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: projectRoot })

  const store = new TaskStore(resolveStateDbPath(projectRoot))
  store.createTask({
    taskId,
    title: 'Mixed executor E2E task',
    instructions: 'Full loop test.',
    taskType: 'write',
    workspaceMode: 'shared',
    workspacePath: projectRoot,
    blackboardVersion: 0,
    acpxSessionName: taskId,
  })
  store.transitionTask(taskId, 'launching')
  store.transitionTask(taskId, 'running')
  store.updateRuntimeState(taskId, {
    executorKind: 'codex',
    runtimeKind: 'codex_app_server',
    backendThreadId: 'thread-e2e-001',
    backendTurnId: 'turn-e2e-001',
  })
  store.close()

  // Create task artifacts directory
  const artifacts = resolveTaskArtifacts(projectRoot, taskId)
  mkdirSync(artifacts.taskDir, { recursive: true })

  return {
    projectRoot,
    cleanup: () => rmSync(projectRoot, { recursive: true, force: true }),
  }
}

function mockServiceWithStore(projectRoot: string): ServiceLike {
  return {
    dispatchTask: async () => { throw new Error('not used') },
    getTask: (pr, taskId) => {
      const s = new TaskStore(resolveStateDbPath(pr))
      try { return s.getTask(taskId) } finally { s.close() }
    },
    getTaskHandoff: () => null,
    listTasks: (pr) => {
      const s = new TaskStore(resolveStateDbPath(pr))
      try { return s.listTasks() } finally { s.close() }
    },
    publishSharedContext: async () => { throw new Error('not used') },
    getSharedContext: async () => ({ state: null, content: null, manifestPath: null, manifest: null }),
    cancelTask: async () => { throw new Error('not used') },
    killWorkerPane: async () => { throw new Error('not used') },
    listTmuxTargets: () => [],
    reconcileTask: async () => { throw new Error('not used') },
  }
}

// ---------------------------------------------------------------------------
// E2E: mixed executor bridge completes a claude-codex collaboration loop
// ---------------------------------------------------------------------------

test('mixed executor bridge completes a claude-codex collaboration loop', () => {
  const { projectRoot, cleanup } = createProjectWithTask('task-e2e-1')

  try {
    const facade = new AgentFacade(mockServiceWithStore(projectRoot))
    const broker = facade.approvalBroker
    const artifacts = resolveTaskArtifacts(projectRoot, 'task-e2e-1')

    // 1. Codex is running (task already in 'running' state with app-server metadata)
    const task = facade.getTask(projectRoot, 'task-e2e-1') as TaskRecord
    assert.equal(task.status, 'running')
    assert.equal(task.runtimeKind, 'codex_app_server')
    assert.equal(task.backendThreadId, 'thread-e2e-001')

    // 2. Codex sends an approval request (simulated)
    const approval = broker.recordRequest(
      projectRoot,
      'task-e2e-1',
      'req-exec-42',
      'command_execution',
      'Execute: npm test',
      { command: ['npm', 'test'] },
    )
    assert.ok(approval.approvalId.startsWith('approval-'))
    assert.equal(approval.resolution, null)

    // Verify task state is now awaiting_approval
    const awaitingTask = facade.getTask(projectRoot, 'task-e2e-1') as TaskRecord
    assert.equal(awaitingTask.approvalState, 'awaiting_approval')

    // 3. Claude lists pending approvals
    const pendingList = facade.listApprovals({ projectRoot })
    assert.equal(pendingList.data.length, 1)
    assert.equal(pendingList.data[0].kind, 'command_execution')

    // 4. Claude resolves the approval
    const resolved = facade.resolveApproval({
      projectRoot,
      approvalId: approval.approvalId,
      resolution: 'approved',
    })
    assert.equal(resolved.data.resolution, 'approved')

    // Verify task state updated
    const approvedTask = facade.getTask(projectRoot, 'task-e2e-1') as TaskRecord
    assert.equal(approvedTask.approvalState, 'approved')

    // 5. Codex finishes — simulate turnCompleted notification
    const normalizedStatus = normalizeAppServerNotification(
      'turnCompleted',
      {
        threadId: 'thread-e2e-001',
        turn: {
          id: 'turn-e2e-001',
          status: 'completed',
          items: [
            {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: 'All tests pass. Bug fixed in checkout.ts.' }],
            },
          ],
        },
      },
      awaitingTask,
      artifacts,
    )
    assert.ok(normalizedStatus)
    assert.equal(normalizedStatus.phase, 'completed')
    assert.match(normalizedStatus.summary, /All tests pass/)

    // Verify status.json was written
    assert.ok(existsSync(artifacts.statusPath))
    const statusJson = JSON.parse(readFileSync(artifacts.statusPath, 'utf8'))
    assert.equal(statusJson.status, 'succeeded')

    // Verify agent-events.ndjson was written
    assert.ok(existsSync(artifacts.agentEventsPath))
    const events = readFileSync(artifacts.agentEventsPath, 'utf8').trim().split('\n')
    assert.ok(events.some((line) => {
      const e = JSON.parse(line)
      return e.subtype === 'task_notification' && e.status === 'completed'
    }))

    // 6. Pending approvals should be empty
    assert.equal(facade.listApprovals({ projectRoot }).data.length, 0)

    // 7. Approvals NDJSON should have both request and resolution
    const approvalsPath = path.join(projectRoot, '.cco', 'tasks', 'task-e2e-1', 'approvals.ndjson')
    assert.ok(existsSync(approvalsPath))
    const approvalLines = readFileSync(approvalsPath, 'utf8').trim().split('\n')
    assert.equal(approvalLines.length, 2)
  } finally {
    cleanup()
  }
})

test('mixed executor bridge: routed claude task completes through lifecycle', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-e2e-routed-'))

  try {
    // Create a task for Claude (not Codex)
    const store = new TaskStore(resolveStateDbPath(projectRoot))
    store.createTask({
      taskId: 'task-claude-review',
      title: 'Claude reviews Codex output',
      instructions: 'Review the implementation.',
      taskType: 'read',
      workspaceMode: 'shared',
      workspacePath: projectRoot,
      blackboardVersion: 0,
      acpxSessionName: 'task-claude-review',
    })
    store.updateRuntimeState('task-claude-review', {
      executorKind: 'claude',
      runtimeKind: null,
    })
    store.close()

    const facade = new AgentFacade(mockServiceWithStore(projectRoot))

    // Claude claims the routed task
    const claimed = facade.claimRoutedTask({ projectRoot, taskId: 'task-claude-review' })
    assert.equal(claimed.data.status, 'running')

    // Claude completes the task
    const completed = facade.completeRoutedTask({
      projectRoot,
      taskId: 'task-claude-review',
      summary: 'Code looks correct, approved.',
    })
    assert.equal(completed.data.status, 'succeeded')
    assert.equal(completed.data.resultSummary, 'Code looks correct, approved.')

    // Verify in store
    const store2 = new TaskStore(resolveStateDbPath(projectRoot))
    try {
      const task = store2.getTask('task-claude-review')
      assert.equal(task?.status, 'succeeded')
      assert.equal(task?.executorKind, 'claude')
    } finally {
      store2.close()
    }
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})
