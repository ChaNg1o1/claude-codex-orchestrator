import test from 'node:test'
import assert from 'node:assert/strict'

import {
  resolveBlackboardDir,
  resolveBlackboardHistoryDir,
  resolveBlackboardLatestPath,
  resolveProjectControlDir,
  resolveStateDbPath,
  resolveTaskArtifacts,
  resolveTaskDir,
  resolveWorktreeDir,
} from '../src/paths.js'

test('project control paths are derived under .cco', () => {
  const projectRoot = '/tmp/demo-repo'

  assert.equal(resolveProjectControlDir(projectRoot), '/tmp/demo-repo/.cco')
  assert.equal(resolveStateDbPath(projectRoot), '/tmp/demo-repo/.cco/state.sqlite')
  assert.equal(resolveBlackboardDir(projectRoot), '/tmp/demo-repo/.cco/blackboard')
  assert.equal(
    resolveBlackboardHistoryDir(projectRoot),
    '/tmp/demo-repo/.cco/blackboard/history'
  )
  assert.equal(
    resolveBlackboardLatestPath(projectRoot),
    '/tmp/demo-repo/.cco/blackboard/latest.md'
  )
})

test('task artifact paths are stable and colocated', () => {
  const projectRoot = '/tmp/demo-repo'
  const taskId = 'task-000123'

  assert.equal(
    resolveTaskDir(projectRoot, taskId),
    '/tmp/demo-repo/.cco/tasks/task-000123'
  )

  assert.deepEqual(resolveTaskArtifacts(projectRoot, taskId), {
    taskDir: '/tmp/demo-repo/.cco/tasks/task-000123',
    requestPath: '/tmp/demo-repo/.cco/tasks/task-000123/request.json',
    promptPath: '/tmp/demo-repo/.cco/tasks/task-000123/prompt.md',
    progressPath: '/tmp/demo-repo/.cco/tasks/task-000123/progress.ndjson',
    paneLogPath: '/tmp/demo-repo/.cco/tasks/task-000123/pane.log',
    resultPath: '/tmp/demo-repo/.cco/tasks/task-000123/result.json',
    patchPath: '/tmp/demo-repo/.cco/tasks/task-000123/patch.diff',
    summaryPath: '/tmp/demo-repo/.cco/tasks/task-000123/summary.md',
  })
})

test('worktree path is stable for a task', () => {
  const projectRoot = '/tmp/demo-repo'

  assert.equal(
    resolveWorktreeDir(projectRoot, 'task-000123'),
    '/tmp/demo-repo/.cco/worktrees/task-task-000123'
  )
})
