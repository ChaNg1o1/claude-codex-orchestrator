import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'

import { TaskStore, TaskTransitionError } from '../src/store.js'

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

test('blackboard publication increments monotonically', () => {
  const { directory, store } = createTempStore()

  try {
    assert.equal(store.getBlackboardVersion(), 0)

    const first = store.publishBlackboard('/tmp/demo-repo/.cco/blackboard/history/0001.md')
    const second = store.publishBlackboard('/tmp/demo-repo/.cco/blackboard/history/0002.md')

    assert.equal(first.version, 1)
    assert.equal(second.version, 2)
    assert.equal(store.getBlackboardVersion(), 2)
    assert.equal(store.getBlackboardState()?.latestPath, '/tmp/demo-repo/.cco/blackboard/history/0002.md')
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
