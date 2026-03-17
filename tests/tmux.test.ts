import test from 'node:test'
import assert from 'node:assert/strict'

import {
  deriveProjectTmuxSessionName,
  deriveTaskWindowName,
  parseTmuxPaneMetadata,
  planTmuxTaskLaunch,
} from '../src/tmux.js'

test('project tmux session names are stable and scoped', () => {
  const first = deriveProjectTmuxSessionName('/tmp/demo-repo')
  const second = deriveProjectTmuxSessionName('/tmp/demo-repo')
  const third = deriveProjectTmuxSessionName('/tmp/other-repo')

  assert.equal(first, second)
  assert.match(first, /^cco-[a-f0-9]{10}$/)
  assert.notEqual(first, third)
})

test('task window names are deterministic and concise', () => {
  assert.equal(deriveTaskWindowName('task-100'), 'task-100')
  assert.equal(deriveTaskWindowName('task-100', 'Fix flaky checkout timeout'), 'task-100-fix-flaky-check')
})

test('tmux launch planning creates a background window without stealing focus', () => {
  const plan = planTmuxTaskLaunch({
    projectRoot: '/tmp/demo-repo',
    taskId: 'task-100',
    title: 'Fix flaky checkout timeout',
    workerCommand: 'node dist/worker-runner.js --task task-100',
  })

  assert.equal(plan.mode, 'window')
  assert.match(plan.sessionName, /^cco-[a-f0-9]{10}$/)
  assert.equal(plan.windowName, 'task-100-fix-flaky-check')
  assert.deepEqual(plan.ensureSessionCommand, ['tmux', 'new-session', '-d', '-s', plan.sessionName])
  assert.deepEqual(plan.launchCommand, [
    'tmux',
    'new-window',
    '-d',
    '-t',
    plan.sessionName,
    '-n',
    'task-100-fix-flaky-check',
    'node dist/worker-runner.js --task task-100',
  ])
  assert.deepEqual(plan.capturePaneMetadataCommand, [
    'tmux',
    'display-message',
    '-p',
    '-t',
    `${plan.sessionName}:task-100-fix-flaky-check`,
    '#{session_name}\t#{window_name}\t#{pane_id}',
  ])
})

test('tmux launch planning can split the current pane when requested', () => {
  const plan = planTmuxTaskLaunch({
    projectRoot: '/tmp/demo-repo',
    taskId: 'task-101',
    title: 'Inspect checkout timeout',
    workerCommand: 'node dist/worker-runner.js --task task-101',
    mode: 'split',
    splitTargetPane: '%42',
    splitDirection: 'right',
  })

  assert.equal(plan.mode, 'split')
  assert.equal(plan.sessionName, '(current)')
  assert.equal(plan.windowName, 'task-101-inspe-check-timeo')
  assert.equal(plan.ensureSessionCommand, null)
  assert.deepEqual(plan.launchCommand, [
    'tmux',
    'split-window',
    '-d',
    '-P',
    '-F',
    '#{session_name}\t#{window_name}\t#{pane_id}',
    '-t',
    '%42',
    '-h',
    'node dist/worker-runner.js --task task-101',
  ])
  assert.equal(plan.capturePaneMetadataCommand, null)
})

test('pane metadata parser accepts display-message output', () => {
  assert.deepEqual(parseTmuxPaneMetadata('cco-1234567890\ttask-100\t%11'), {
    sessionName: 'cco-1234567890',
    windowName: 'task-100',
    paneId: '%11',
  })
})
