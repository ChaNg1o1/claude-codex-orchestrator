import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'

import { TaskConflictError, TaskStore, TaskTransitionError } from '../src/store.js'

function createTempStore() {
  const directory = mkdtempSync(path.join(tmpdir(), 'cco-store-'))
  const dbPath = path.join(directory, 'state.sqlite')
  const store = new TaskStore(dbPath)

  return { directory, store }
}

test('task store initializes, inserts tasks, and lists them', () => {
  const { directory, store } = createTempStore()

  try {
    const created = store.createTask({
      taskId: 'task-1',
      title: 'Inspect failing tests',
      instructions: 'Read the repository and summarize the failing tests.',
      taskType: 'read',
      workspaceMode: 'shared',
      workspacePath: '/tmp/demo-repo',
      blackboardVersion: 0,
      acpxSessionName: 'task-1',
    })

    assert.equal(created.status, 'queued')
    assert.equal(store.getTask('task-1')?.title, 'Inspect failing tests')
    assert.equal(store.listTasks().length, 1)
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('task store enforces allowed state transitions', () => {
  const { directory, store } = createTempStore()

  try {
    store.createTask({
      taskId: 'task-1',
      title: 'Implement fix',
      instructions: 'Create a minimal fix in an isolated worktree.',
      taskType: 'write',
      workspaceMode: 'isolated',
      workspacePath: '/tmp/demo-repo/.cco/worktrees/task-task-1',
      blackboardVersion: 1,
      acpxSessionName: 'task-1',
    })

    store.transitionTask('task-1', 'launching')
    store.transitionTask('task-1', 'running')
    const finished = store.finalizeTask('task-1', {
      status: 'succeeded',
      resultSummary: 'Applied fix and verified the targeted test.',
      resultPayloadPath: '/tmp/demo-repo/.cco/tasks/task-1/result.json',
    })

    assert.equal(finished.status, 'succeeded')

    assert.throws(
      () => store.transitionTask('task-1', 'running'),
      (error: unknown) => error instanceof TaskTransitionError
    )
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('task store rejects invalid direct transition into a terminal state', () => {
  const { directory, store } = createTempStore()

  try {
    store.createTask({
      taskId: 'task-2',
      title: 'Invalid transition probe',
      instructions: 'This should not jump to success from queued.',
      taskType: 'read',
      workspaceMode: 'shared',
      workspacePath: '/tmp/demo-repo',
      blackboardVersion: 0,
      acpxSessionName: 'task-2',
    })

    assert.throws(
      () =>
        store.finalizeTask('task-2', {
          status: 'succeeded',
          resultSummary: 'Should not be allowed.',
          resultPayloadPath: '/tmp/demo-repo/.cco/tasks/task-2/result.json',
        }),
      (error: unknown) => error instanceof TaskTransitionError
    )
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('task finalization is idempotent for the same terminal payload', () => {
  const { directory, store } = createTempStore()

  try {
    store.createTask({
      taskId: 'task-3',
      title: 'Idempotent finalize',
      instructions: 'Confirm finalization can be replayed safely.',
      taskType: 'read',
      workspaceMode: 'shared',
      workspacePath: '/tmp/demo-repo',
      blackboardVersion: 2,
      acpxSessionName: 'task-3',
    })

    store.transitionTask('task-3', 'launching')
    store.transitionTask('task-3', 'running')

    const first = store.finalizeTask('task-3', {
      status: 'failed',
      errorCode: 'worker_lost',
      errorMessage: 'Worker disappeared before writing a result.',
    })
    const second = store.finalizeTask('task-3', {
      status: 'failed',
      errorCode: 'worker_lost',
      errorMessage: 'Worker disappeared before writing a result.',
    })

    assert.equal(first.status, 'failed')
    assert.equal(second.status, 'failed')
    assert.equal(second.errorCode, 'worker_lost')
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('task store allows concurrent read tasks but rejects overlapping non-read tasks', () => {
  const { directory, store } = createTempStore()

  try {
    store.createTask({
      taskId: 'task-read-1',
      title: 'Read one',
      instructions: 'Inspect logs.',
      taskType: 'read',
      workspaceMode: 'shared',
      workspacePath: '/tmp/demo-repo',
      blackboardVersion: 0,
      acpxSessionName: 'task-read-1',
    })
    store.createTask({
      taskId: 'task-read-2',
      title: 'Read two',
      instructions: 'Inspect code.',
      taskType: 'read',
      workspaceMode: 'shared',
      workspacePath: '/tmp/demo-repo',
      blackboardVersion: 0,
      acpxSessionName: 'task-read-2',
    })
    store.createTask({
      taskId: 'task-write-1',
      title: 'Write one',
      instructions: 'Implement a fix.',
      taskType: 'write',
      workspaceMode: 'isolated',
      workspacePath: '/tmp/demo-repo/.cco/worktrees/task-write-1',
      blackboardVersion: 1,
      acpxSessionName: 'task-write-1',
    })

    assert.throws(
      () =>
        store.createTask({
          taskId: 'task-write-2',
          title: 'Write two',
          instructions: 'Implement another fix.',
          taskType: 'hybrid',
          workspaceMode: 'isolated',
          workspacePath: '/tmp/demo-repo/.cco/worktrees/task-write-2',
          blackboardVersion: 1,
          acpxSessionName: 'task-write-2',
        }),
      (error: unknown) => error instanceof TaskConflictError
    )
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('blackboard version reservation is monotonic and finalize uses the reserved version once', () => {
  const { directory, store } = createTempStore()

  try {
    assert.equal(store.getBlackboardVersion(), 0)

    const firstReservation = store.reserveBlackboardVersion()
    assert.equal(firstReservation.version, 1)
    assert.equal(store.getBlackboardVersion(), 0)

    const first = store.finalizeBlackboardPublication({
      version: firstReservation.version,
      latestPath: '/tmp/demo-repo/.cco/blackboard/history/0001.md',
    })
    const secondReservation = store.reserveBlackboardVersion()
    const second = store.finalizeBlackboardPublication({
      version: secondReservation.version,
      latestPath: '/tmp/demo-repo/.cco/blackboard/history/0002.md',
    })

    assert.equal(first.version, 1)
    assert.equal(secondReservation.version, 2)
    assert.equal(second.version, 2)
    assert.equal(store.getBlackboardVersion(), 2)
    assert.equal(store.getBlackboardState()?.latestPath, '/tmp/demo-repo/.cco/blackboard/history/0002.md')
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('blackboard finalization rejects stale reserved versions', () => {
  const { directory, store } = createTempStore()

  try {
    const firstReservation = store.reserveBlackboardVersion()
    const secondReservation = store.reserveBlackboardVersion()

    const published = store.finalizeBlackboardPublication({
      version: secondReservation.version,
      latestPath: '/tmp/demo-repo/.cco/blackboard/history/0002.md',
    })

    assert.equal(published.version, 2)
    assert.throws(
      () =>
        store.finalizeBlackboardPublication({
          version: firstReservation.version,
          latestPath: '/tmp/demo-repo/.cco/blackboard/history/0001.md',
        }),
      /stale blackboard version 1/
    )
    assert.equal(store.getBlackboardState()?.version, 2)
    assert.equal(store.getBlackboardState()?.latestPath, '/tmp/demo-repo/.cco/blackboard/history/0002.md')
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('ensureColumn rejects invalid identifiers to prevent SQL injection', () => {
  const { directory, store } = createTempStore()

  try {
    // Access ensureColumn via a private-method call pattern
    // The method is private, but we can verify the validation indirectly:
    // TaskStore constructor calls ensureColumn('blackboard_state', 'next_version', ...)
    // which succeeds with valid identifiers. Invalid identifiers should throw.
    const badStore = store as unknown as { ensureColumn(t: string, c: string, d: string): void }
    assert.throws(
      () => badStore.ensureColumn('tasks; DROP TABLE tasks', 'status', 'text'),
      /Invalid identifier/
    )
    assert.throws(
      () => badStore.ensureColumn('tasks', 'col; --', 'text'),
      /Invalid identifier/
    )
    // Valid identifiers should not throw
    badStore.ensureColumn('tasks', 'status', 'text')
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('cancel_requested transition is allowed from launching status', () => {
  const { directory, store } = createTempStore()

  try {
    store.createTask({
      taskId: 'task-cancel-launch',
      title: 'Cancel during launch',
      instructions: 'Task that gets cancelled while still launching.',
      taskType: 'read',
      workspaceMode: 'shared',
      workspacePath: '/tmp/demo-repo',
      blackboardVersion: 0,
      acpxSessionName: 'task-cancel-launch',
    })

    store.transitionTask('task-cancel-launch', 'launching')
    const cancelled = store.transitionTask('task-cancel-launch', 'cancel_requested')

    assert.equal(cancelled.status, 'cancel_requested')
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Backend-aware runtime state fields
// ---------------------------------------------------------------------------

test('task store persists and reads backend-aware runtime state fields', () => {
  const { directory, store } = createTempStore()

  try {
    const created = store.createTask({
      taskId: 'task-runtime-1',
      title: 'Backend-aware task',
      instructions: 'Test runtime state persistence.',
      taskType: 'read',
      workspaceMode: 'shared',
      workspacePath: '/tmp/demo',
      blackboardVersion: 0,
      acpxSessionName: 'task-runtime-1',
    })

    // New fields should default to null / 'none'
    assert.equal(created.executorKind, null)
    assert.equal(created.runtimeKind, null)
    assert.equal(created.backendThreadId, null)
    assert.equal(created.backendTurnId, null)
    assert.equal(created.approvalState, 'none')
    assert.equal(created.lastEventCursor, null)

    // Update runtime state
    const updated = store.updateRuntimeState('task-runtime-1', {
      executorKind: 'codex',
      runtimeKind: 'codex_app_server',
      backendThreadId: 'thread-abc-123',
      backendTurnId: 'turn-001',
      approvalState: 'awaiting_approval',
      lastEventCursor: 'cursor-42',
    })

    assert.equal(updated.executorKind, 'codex')
    assert.equal(updated.runtimeKind, 'codex_app_server')
    assert.equal(updated.backendThreadId, 'thread-abc-123')
    assert.equal(updated.backendTurnId, 'turn-001')
    assert.equal(updated.approvalState, 'awaiting_approval')
    assert.equal(updated.lastEventCursor, 'cursor-42')

    // Re-read to verify persistence
    const reread = store.getTask('task-runtime-1')
    assert.equal(reread?.runtimeKind, 'codex_app_server')
    assert.equal(reread?.backendThreadId, 'thread-abc-123')
    assert.equal(reread?.approvalState, 'awaiting_approval')
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('task store updateRuntimeState preserves unspecified fields', () => {
  const { directory, store } = createTempStore()

  try {
    store.createTask({
      taskId: 'task-partial-1',
      title: 'Partial update',
      instructions: 'Test partial runtime state updates.',
      taskType: 'read',
      workspaceMode: 'shared',
      workspacePath: '/tmp/demo',
      blackboardVersion: 0,
      acpxSessionName: 'task-partial-1',
    })

    store.updateRuntimeState('task-partial-1', {
      executorKind: 'codex',
      runtimeKind: 'tmux_acpx',
      backendThreadId: 'thread-999',
    })

    // Partial update: only change approvalState
    const updated = store.updateRuntimeState('task-partial-1', {
      approvalState: 'approved',
    })

    assert.equal(updated.executorKind, 'codex')
    assert.equal(updated.runtimeKind, 'tmux_acpx')
    assert.equal(updated.backendThreadId, 'thread-999')
    assert.equal(updated.approvalState, 'approved')
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
