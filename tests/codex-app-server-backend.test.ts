import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { CodexAppServerBackend } from '../src/backends/codex-app-server.js'

// ---------------------------------------------------------------------------
// Fake app-server — a minimal Node.js script that speaks JSON-RPC over stdio
// ---------------------------------------------------------------------------

function createFakeAppServer(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cco-fake-appserver-'))
  const scriptPath = path.join(dir, 'fake-app-server.mjs')

  writeFileSync(
    scriptPath,
    `#!/usr/bin/env node
import { createInterface } from 'node:readline'

const rl = createInterface({ input: process.stdin })
let threadCounter = 0
let turnCounter = 0

function respond(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
}

function notify(method, params) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\\n')
}

rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (!msg || msg.jsonrpc !== '2.0') return

  // Ignore responses (no method field, has id) — these are client answers to our requests
  if (!msg.method && msg.id !== undefined) return

  const { id, method, params } = msg

  switch (method) {
    case 'initialize':
      respond(id, {
        protocolVersion: '2025-01-01',
        serverInfo: { name: 'fake-codex-app-server', version: '0.0.1' },
        capabilities: {},
      })
      break

    case 'initialized':
      // notification, no response needed
      break

    case 'thread/start': {
      threadCounter++
      const threadId = 'thread-' + String(threadCounter).padStart(3, '0')
      respond(id, {
        thread: {
          id: threadId,
          status: 'active',
          turns: [],
          cwd: params?.cwd ?? '/tmp',
          cliVersion: '0.0.1',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          ephemeral: true,
          modelProvider: 'openai',
          preview: false,
          source: 'coco',
        },
        model: 'o3',
        modelProvider: 'openai',
        sandbox: 'read-only',
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
        cwd: params?.cwd ?? '/tmp',
      })
      break
    }

    case 'turn/start': {
      turnCounter++
      const turnId = 'turn-' + String(turnCounter).padStart(3, '0')
      respond(id, {
        turn: {
          id: turnId,
          status: 'in_progress',
          items: [],
        },
      })

      // Simulate async turn completion after a short delay
      setTimeout(() => {
        notify('turnCompleted', {
          threadId: params?.threadId,
          turn: {
            id: turnId,
            status: 'completed',
            items: [
              {
                type: 'message',
                role: 'assistant',
                content: [{ type: 'output_text', text: 'Fake task completed successfully.' }],
              },
            ],
          },
        })
      }, 50)
      break
    }

    case 'thread/read': {
      respond(id, {
        thread: {
          id: params?.threadId ?? 'unknown',
          status: 'active',
          turns: [],
          cwd: '/tmp',
          cliVersion: '0.0.1',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          ephemeral: true,
          modelProvider: 'openai',
          preview: false,
          source: 'coco',
        },
      })
      break
    }

    case 'turn/interrupt': {
      respond(id, { success: true })
      break
    }

    default:
      respond(id, { error: 'unknown method: ' + method })
  }
})
`,
    'utf8',
  )
  chmodSync(scriptPath, 0o755)

  return scriptPath
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('codex app-server backend starts a thread and begins a turn', async () => {
  const fakeServerPath = createFakeAppServer()

  try {
    const notifications: Array<{ method: string; params: unknown }> = []

    const testBackend = new CodexAppServerBackend({
      codexBin: process.execPath,
      spawnArgs: [fakeServerPath],
      onNotification: (method, params) => {
        notifications.push({ method, params })
      },
    })

    try {
      const result = await testBackend.launch({
        projectRoot: '/tmp/test-project',
        taskId: 'task-app-1',
        task: {
          taskId: 'task-app-1',
          title: 'Test app-server launch',
          instructions: 'Verify thread/turn lifecycle.',
          taskType: 'read',
          workspaceMode: 'shared',
          status: 'launching',
          workspacePath: '/tmp/test-project',
          blackboardVersion: 0,
          acpxSessionName: 'task-app-1',
          tmuxSession: null,
          tmuxWindow: null,
          tmuxPane: null,
          workerPid: null,
          executorKind: 'codex',
          runtimeKind: 'codex_app_server',
          backendThreadId: null,
          backendTurnId: null,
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
        },
        artifacts: {
          taskDir: '/tmp/test-project/.cco/tasks/task-app-1',
          requestPath: '/tmp/test-project/.cco/tasks/task-app-1/request.json',
          promptPath: '/tmp/test-project/.cco/tasks/task-app-1/prompt.md',
          preflightPath: '/tmp/test-project/.cco/tasks/task-app-1/preflight.json',
          progressPath: '/tmp/test-project/.cco/tasks/task-app-1/progress.json',
          agentEventsPath: '/tmp/test-project/.cco/tasks/task-app-1/agent-events.ndjson',
          paneLogPath: '/tmp/test-project/.cco/tasks/task-app-1/pane.log',
          statusPath: '/tmp/test-project/.cco/tasks/task-app-1/status.json',
          resultPath: '/tmp/test-project/.cco/tasks/task-app-1/result.json',
          handoffPath: '/tmp/test-project/.cco/tasks/task-app-1/handoff.json',
          patchPath: '/tmp/test-project/.cco/tasks/task-app-1/patch.diff',
          summaryPath: '/tmp/test-project/.cco/tasks/task-app-1/summary.md',
        },
        workerCommand: 'echo noop',
        prompt: 'Review the current code for correctness.',
        wait: false,
        timeoutMs: 10000,
      })

      // Verify runtime state
      assert.equal(result.runtimeState.runtimeKind, 'codex_app_server')
      assert.match(result.runtimeState.backendThreadId ?? '', /^thread-/)
      assert.match(result.runtimeState.backendTurnId ?? '', /^turn-/)

      // Verify tmux is null (non-tmux backend)
      assert.equal(result.tmux.sessionName, null)
      assert.equal(result.tmux.paneId, null)
      assert.equal(result.tmux.isSplitpane, false)

      // Verify no worker PID (managed by app-server)
      assert.equal(result.workerPid, null)

      // Wait briefly for the async turnCompleted notification
      await new Promise((r) => setTimeout(r, 200))

      assert.ok(
        notifications.some((n) => n.method === 'turnCompleted'),
        'should have received turnCompleted notification',
      )
    } finally {
      await testBackend.dispose()
    }
  } finally {
    rmSync(path.dirname(fakeServerPath), { recursive: true, force: true })
  }
})

test('codex app-server backend reconcile checks thread liveness', async () => {
  const fakeServerPath = createFakeAppServer()

  try {
    const testBackend = new CodexAppServerBackend({
      codexBin: process.execPath,
      spawnArgs: [fakeServerPath],
    })

    try {
      // First launch a thread to initialize the transport
      const launchResult = await testBackend.launch({
        projectRoot: '/tmp/test-project',
        taskId: 'task-reconcile-1',
        task: {
          taskId: 'task-reconcile-1',
          title: 'Reconcile test',
          instructions: 'Test reconcile.',
          taskType: 'read',
          workspaceMode: 'shared',
          status: 'running',
          workspacePath: '/tmp/test-project',
          blackboardVersion: 0,
          acpxSessionName: 'task-reconcile-1',
          tmuxSession: null,
          tmuxWindow: null,
          tmuxPane: null,
          workerPid: null,
          executorKind: 'codex',
          runtimeKind: 'codex_app_server',
          backendThreadId: null,
          backendTurnId: null,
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
        },
        artifacts: {
          taskDir: '/tmp',
          requestPath: '/tmp/request.json',
          promptPath: '/tmp/prompt.md',
          preflightPath: '/tmp/preflight.json',
          progressPath: '/tmp/progress.json',
          agentEventsPath: '/tmp/events.ndjson',
          paneLogPath: '/tmp/pane.log',
          statusPath: '/tmp/status.json',
          resultPath: '/tmp/result.json',
          handoffPath: '/tmp/handoff.json',
          patchPath: '/tmp/patch.diff',
          summaryPath: '/tmp/summary.md',
        },
        workerCommand: 'echo noop',
        prompt: 'Test reconcile.',
        wait: false,
        timeoutMs: 5000,
      })

      // Reconcile with the thread id from launch
      const taskWithThread = {
        taskId: 'task-reconcile-1',
        title: 'Reconcile test',
        instructions: 'Test reconcile.',
        taskType: 'read' as const,
        workspaceMode: 'shared' as const,
        status: 'running' as const,
        workspacePath: '/tmp/test-project',
        blackboardVersion: 0,
        acpxSessionName: 'task-reconcile-1',
        tmuxSession: null,
        tmuxWindow: null,
        tmuxPane: null,
        workerPid: null,
        executorKind: 'codex' as const,
        runtimeKind: 'codex_app_server' as const,
        backendThreadId: launchResult.runtimeState.backendThreadId,
        backendTurnId: launchResult.runtimeState.backendTurnId,
        approvalState: 'none' as const,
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

      const reconcileResult = await testBackend.reconcile(
        '/tmp/test-project',
        taskWithThread,
        {} as any, // artifacts not used by app-server reconcile
      )

      assert.equal(reconcileResult.alive, true)
      assert.equal(reconcileResult.runtimeState.runtimeKind, 'codex_app_server')
    } finally {
      await testBackend.dispose()
    }
  } finally {
    rmSync(path.dirname(fakeServerPath), { recursive: true, force: true })
  }
})

test('codex app-server backend interrupt sends turn/interrupt', async () => {
  const fakeServerPath = createFakeAppServer()

  try {
    const testBackend = new CodexAppServerBackend({
      codexBin: process.execPath,
      spawnArgs: [fakeServerPath],
    })

    try {
      const launchResult = await testBackend.launch({
        projectRoot: '/tmp/test-project',
        taskId: 'task-interrupt-1',
        task: {
          taskId: 'task-interrupt-1',
          title: 'Interrupt test',
          instructions: 'Test interrupt.',
          taskType: 'read',
          workspaceMode: 'shared',
          status: 'running',
          workspacePath: '/tmp/test-project',
          blackboardVersion: 0,
          acpxSessionName: 'task-interrupt-1',
          tmuxSession: null,
          tmuxWindow: null,
          tmuxPane: null,
          workerPid: null,
          executorKind: 'codex',
          runtimeKind: 'codex_app_server',
          backendThreadId: null,
          backendTurnId: null,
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
        },
        artifacts: {
          taskDir: '/tmp',
          requestPath: '/tmp/request.json',
          promptPath: '/tmp/prompt.md',
          preflightPath: '/tmp/preflight.json',
          progressPath: '/tmp/progress.json',
          agentEventsPath: '/tmp/events.ndjson',
          paneLogPath: '/tmp/pane.log',
          statusPath: '/tmp/status.json',
          resultPath: '/tmp/result.json',
          handoffPath: '/tmp/handoff.json',
          patchPath: '/tmp/patch.diff',
          summaryPath: '/tmp/summary.md',
        },
        workerCommand: 'echo noop',
        prompt: 'Test interrupt.',
        wait: false,
        timeoutMs: 5000,
      })

      const taskWithIds = {
        taskId: 'task-interrupt-1',
        backendThreadId: launchResult.runtimeState.backendThreadId,
        backendTurnId: launchResult.runtimeState.backendTurnId,
      }

      // Should not throw
      await testBackend.interrupt('/tmp/test-project', taskWithIds as any)
    } finally {
      await testBackend.dispose()
    }
  } finally {
    rmSync(path.dirname(fakeServerPath), { recursive: true, force: true })
  }
})
