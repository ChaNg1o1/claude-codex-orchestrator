import test from 'node:test'
import assert from 'node:assert/strict'

import { ClaudeCodexOrchestratorServer } from '../src/server.js'

test('server lists the expected MCP tools', () => {
  const server = new ClaudeCodexOrchestratorServer({
    dispatchTask: async () => {
      throw new Error('not used')
    },
    getTask: () => null,
    listTasks: () => [],
    publishSharedContext: async () => {
      throw new Error('not used')
    },
    getSharedContext: async () => ({ state: null, content: null }),
    cancelTask: async () => {
      throw new Error('not used')
    },
    listTmuxTargets: () => [],
    reconcileTask: async () => {
      throw new Error('not used')
    },
  })

  const toolNames = server.listTools().map((tool) => tool.name).sort()
  assert.deepEqual(toolNames, [
    'cancel_codex_task',
    'dispatch_codex_task',
    'get_codex_task',
    'get_shared_context',
    'list_codex_tasks',
    'list_tmux_targets',
    'publish_shared_context',
    'reconcile_codex_task',
  ])
})

test('server validates input and forwards dispatch requests to the service', async () => {
  const server = new ClaudeCodexOrchestratorServer({
    dispatchTask: async (input) => ({
      task: {
        taskId: 'task-700',
        title: input.title,
        instructions: input.instructions,
        taskType: input.taskType,
        workspaceMode: 'shared',
        status: 'launching',
        workspacePath: input.projectRoot,
        blackboardVersion: 2,
        acpxSessionName: 'task-700',
        tmuxSession: 'cco-test',
        tmuxWindow: 'task-700',
        tmuxPane: '%9',
        resultSummary: null,
        resultPayloadPath: null,
        errorCode: null,
        errorMessage: null,
        createdAt: '2026-03-17T00:00:00.000Z',
        updatedAt: '2026-03-17T00:00:00.000Z',
        startedAt: null,
        finishedAt: null,
      },
      tmux: {
        sessionName: 'cco-test',
        windowName: 'task-700',
        paneId: '%9',
      },
      artifacts: {
        taskDir: '/tmp/demo/.cco/tasks/task-700',
        requestPath: '/tmp/demo/.cco/tasks/task-700/request.json',
        promptPath: '/tmp/demo/.cco/tasks/task-700/prompt.md',
        progressPath: '/tmp/demo/.cco/tasks/task-700/progress.ndjson',
        paneLogPath: '/tmp/demo/.cco/tasks/task-700/pane.log',
        resultPath: '/tmp/demo/.cco/tasks/task-700/result.json',
        patchPath: '/tmp/demo/.cco/tasks/task-700/patch.diff',
        summaryPath: '/tmp/demo/.cco/tasks/task-700/summary.md',
      },
    }),
    getTask: () => null,
    listTasks: () => [],
    publishSharedContext: async () => {
      throw new Error('not used')
    },
    getSharedContext: async () => ({ state: null, content: null }),
    cancelTask: async () => {
      throw new Error('not used')
    },
    listTmuxTargets: () => [],
    reconcileTask: async () => {
      throw new Error('not used')
    },
  })

  const result = await server.callTool('dispatch_codex_task', {
    projectRoot: '/tmp/demo',
    title: 'Inspect checkout flake',
    instructions: 'Find the cause and propose a minimal fix.',
    taskType: 'read',
    allowSharedWriteFallback: false,
    wait: false,
  })

  assert.match(result, /task-700/)
  assert.match(result, /Inspect checkout flake/)

  await assert.rejects(
    () =>
      server.callTool('dispatch_codex_task', {
        projectRoot: 'relative/path',
        title: 'bad input',
        instructions: 'bad input',
        taskType: 'read',
        allowSharedWriteFallback: false,
        wait: false,
      }),
    /absolute path/
  )
})
