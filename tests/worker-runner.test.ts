import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildCancelAcpxCommand,
  buildEnsureAcpxSessionCommand,
  buildPromptAcpxCommand,
} from '../src/acpx.js'
import { parseAcpxPromptOutput } from '../src/acpx-result.js'
import { buildWorkerRunnerShellCommand } from '../src/worker-runner.js'

test('acpx command builders use the expected codex session flow', () => {
  const original = process.env.CCO_ACPX_BIN
  process.env.CCO_ACPX_BIN = 'acpx'

  try {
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
  } finally {
    if (original === undefined) {
      delete process.env.CCO_ACPX_BIN
    } else {
      process.env.CCO_ACPX_BIN = original
    }
  }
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

test('acpx prompt output parser extracts the last structured worker result', () => {
  const stdout = [
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: 'Working on it. ',
          },
        },
      },
    }),
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: 'CCO_RESULT_JSON:{"status":"succeeded","summary":"Parsed from message","verification":[{"command":"echo ok","status":"passed"}]}',
          },
        },
      },
    }),
    JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      result: {
        stopReason: 'completed',
      },
    }),
  ].join('\n')

  const parsed = parseAcpxPromptOutput(stdout)

  assert.equal(parsed.stopReason, 'completed')
  assert.equal(parsed.permissionOutcome, null)
  assert.deepEqual(parsed.structuredResult, {
    status: 'succeeded',
    summary: 'Parsed from message',
    verification: [
      {
        command: 'echo ok',
        status: 'passed',
      },
    ],
  })
})

test('TaskTransitionError is exported and can be used to detect CAS conflicts', async () => {
  const { TaskTransitionError } = await import('../src/store.js')
  const err = new TaskTransitionError('Cannot transition task from running to running')
  assert.equal(err.name, 'TaskTransitionError')
  assert.ok(err instanceof Error)
  assert.ok(err instanceof TaskTransitionError)
})