import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildCancelAcpxCommand,
  buildEnsureAcpxSessionCommand,
  buildPromptAcpxCommand,
} from '../src/acpx.js'
import { buildWorkerRunnerShellCommand } from '../src/worker-runner.js'

test('acpx command builders use the expected codex session flow', () => {
  assert.deepEqual(
    buildEnsureAcpxSessionCommand({
      workspacePath: '/tmp/demo/.cco/worktrees/task-1',
      sessionName: 'task-1',
    }),
    [
      'acpx',
      '--cwd',
      '/tmp/demo/.cco/worktrees/task-1',
      'codex',
      'sessions',
      'ensure',
      '--name',
      'task-1',
    ]
  )

  assert.deepEqual(
    buildPromptAcpxCommand({
      workspacePath: '/tmp/demo/.cco/worktrees/task-1',
      sessionName: 'task-1',
      promptPath: '/tmp/demo/.cco/tasks/task-1/prompt.md',
    }),
    [
      'acpx',
      '--cwd',
      '/tmp/demo/.cco/worktrees/task-1',
      '--format',
      'json',
      '--json-strict',
      'codex',
      'prompt',
      '-s',
      'task-1',
      '--file',
      '/tmp/demo/.cco/tasks/task-1/prompt.md',
    ]
  )

  assert.deepEqual(
    buildCancelAcpxCommand({
      workspacePath: '/tmp/demo/.cco/worktrees/task-1',
      sessionName: 'task-1',
    }),
    ['acpx', '--cwd', '/tmp/demo/.cco/worktrees/task-1', 'codex', 'cancel', '-s', 'task-1']
  )
})

test('worker runner shell command is deterministic and shell-escaped', () => {
  const command = buildWorkerRunnerShellCommand({
    projectRoot: '/tmp/demo repo',
    taskId: 'task-1',
    workerEntryPath: '/opt/cco/dist/worker-runner.js',
  })

  assert.equal(
    command,
    "node '/opt/cco/dist/worker-runner.js' --project-root '/tmp/demo repo' --task-id 'task-1'"
  )
})

test('worker runner shell command supports tsx-backed TypeScript entrypoints and propagates acpx override', () => {
  const original = process.env.CCO_ACPX_BIN
  process.env.CCO_ACPX_BIN = '/tmp/fake acpx'

  try {
    const command = buildWorkerRunnerShellCommand({
      projectRoot: '/tmp/demo repo',
      taskId: 'task-2',
      workerEntryPath: '/opt/cco/src/worker-runner.ts',
    })

    assert.equal(
      command,
      "CCO_ACPX_BIN='/tmp/fake acpx' node --import 'tsx' '/opt/cco/src/worker-runner.ts' --project-root '/tmp/demo repo' --task-id 'task-2'"
    )
  } finally {
    if (original === undefined) {
      delete process.env.CCO_ACPX_BIN
    } else {
      process.env.CCO_ACPX_BIN = original
    }
  }
})
