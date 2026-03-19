import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveTaskArtifacts } from '../src/paths.js'
import { CodexOrchestratorService } from '../src/service.js'
import { deriveProjectTmuxSessionName } from '../src/tmux.js'
import { buildTeamMailboxDigest } from '../src/team-runtime.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workerEntryPath = path.join(repoRoot, 'src', 'worker-runner.ts')

function createCommittedGitRepo(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'cco-tmux-smoke-'))
  writeFileSync(path.join(directory, 'README.md'), '# demo\n')
  execFileSync('git', ['init'], { cwd: directory })
  execFileSync('git', ['config', 'user.name', 'Codex Test'], { cwd: directory })
  execFileSync('git', ['config', 'user.email', 'codex@example.com'], { cwd: directory })
  execFileSync('git', ['add', 'README.md'], { cwd: directory })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: directory })
  return directory
}

function createFakeAcpxBinary(): string {
  const scriptPath = path.join(mkdtempSync(path.join(tmpdir(), 'cco-fake-acpx-')), 'fake-acpx.mjs')
  writeFileSync(
    scriptPath,
    `#!/usr/bin/env node
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const cwdIndex = args.indexOf('--cwd')
const workspacePath = cwdIndex >= 0 ? args[cwdIndex + 1] : process.cwd()
const sessionIndex = args.indexOf('-s')
const sessionName = sessionIndex >= 0 ? args[sessionIndex + 1] : 'task-smoke-real'

if (args.includes('--help')) {
  console.log('fake acpx help')
  process.exit(0)
}

if (args.includes('sessions') && args.includes('ensure')) {
  console.log(sessionName + '\\t(created)')
  console.log(JSON.stringify({ type: 'session_ensured' }))
  process.exit(0)
}

const promptIndex = args.indexOf('--file')
if (promptIndex === -1) {
  console.error('missing prompt file')
  process.exit(1)
}

const promptPath = args[promptIndex + 1]
const prompt = readFileSync(promptPath, 'utf8')

if (!prompt.includes('CCO_RESULT_JSON:')) {
  throw new Error('missing CCO_RESULT_JSON contract in prompt')
}

appendFileSync(path.join(workspacePath, 'README.md'), 'worker change\\n')
console.log(
  JSON.stringify({
    jsonrpc: '2.0',
    id: 2,
    result: {
      sessionId: sessionName,
      modes: {
        currentModeId: 'auto',
      },
      models: {
        currentModelId: 'gpt-5.4',
      },
    },
  })
)
console.log(
  JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sessionName,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-smoke',
        title: 'Run append worker change',
        kind: 'execute',
        status: 'in_progress',
        rawInput: {
          process_id: '7331',
        },
      },
    },
  })
)
console.log(
  JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sessionName,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: 'Applying the requested tracked-file change.',
        },
      },
    },
  })
)
console.log(
  JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sessionName,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-smoke',
        status: 'completed',
        rawOutput: {
          exit_code: 0,
          duration: {
            secs: 0,
            nanos: 24000000,
          },
        },
      },
    },
  })
)
const finalMessage = 'CCO_RESULT_JSON:' + JSON.stringify({
  status: 'succeeded',
  summary: 'Fake acpx completed successfully.',
  changedFiles: ['README.md'],
  verification: [
    {
      command: "printf 'worker change'",
      status: 'passed',
      details: 'Simulated worker mutation recorded in README.md.',
    },
  ],
})
for (const chunk of finalMessage.match(/.{1,18}/g) ?? []) {
  console.log(
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sessionName,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: chunk,
          },
        },
      },
    })
  )
}
console.log(
  JSON.stringify({
    jsonrpc: '2.0',
    id: 3,
    result: {
      stopReason: 'completed',
    },
  })
)
`,
    'utf8'
  )
  chmodSync(scriptPath, 0o755)
  return scriptPath
}

function bestEffortKillSession(projectRoot: string): void {
  try {
    execFileSync('tmux', ['kill-session', '-t', deriveProjectTmuxSessionName(projectRoot)])
  } catch {
    // ignore cleanup failures
  }
}

test('service can launch a real tmux-backed worker-runner using a fake acpx binary', { timeout: 20_000 }, async () => {
  const projectRoot = createCommittedGitRepo()
  const fakeAcpxPath = createFakeAcpxBinary()
  const originalAcpx = process.env.CCO_ACPX_BIN

  process.env.CCO_ACPX_BIN = fakeAcpxPath

  try {
    const service = new CodexOrchestratorService({
      idGenerator: () => 'task-smoke-real',
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    const published = await service.publishSharedContext(projectRoot, 'Shared facts:\\n- keep docs untouched')
    assert.equal(published.version, 1)

    const dispatched = await service.dispatchTask({
      projectRoot,
      title: 'Edit tracked file through fake codex worker',
      instructions: 'Make one safe tracked-file change and report success.',
      taskType: 'write',
      allowSharedWriteFallback: false,
      wait: true,
      timeoutMs: 10_000,
    })

    const artifacts = resolveTaskArtifacts(projectRoot, 'task-smoke-real')
    const requestText = readFileSync(artifacts.requestPath, 'utf8')
    const promptText = readFileSync(artifacts.promptPath, 'utf8')
    const resultText = readFileSync(artifacts.resultPath, 'utf8')
    const handoffText = readFileSync(artifacts.handoffPath, 'utf8')
    const paneLogText = readFileSync(artifacts.paneLogPath, 'utf8')
    const handoff = JSON.parse(handoffText) as {
      changes?: {
        patchPath?: string | null
      }
    }

    assert.equal(dispatched.timedOut, false)
    assert.equal(dispatched.task.status, 'succeeded')
    assert.equal(dispatched.task.workspaceMode, 'isolated')
    assert.equal(dispatched.task.resultPayloadPath, artifacts.handoffPath)
    assert.equal(dispatched.handoff?.outcome.status, 'succeeded')
    assert.match(requestText, /task-smoke-real/)
    assert.match(promptText, /keep docs untouched/)
    assert.match(resultText, /Fake acpx completed successfully/)
    assert.match(resultText, /README\.md/)
    assert.match(resultText, /printf 'worker change'/)
    assert.match(handoffText, /cco-task-handoff/)
    assert.match(handoffText, /README.md/)
    assert.match(handoffText, /Continue from .*handoff\.json\./)
    assert.match(paneLogText, /Codex Worker/)
    assert.match(paneLogText, /tool start \| execute \| pid=7331 \| Run append worker change/)
    assert.match(paneLogText, /done \| succeeded \| Fake acpx completed successfully\./)
    assert.doesNotMatch(paneLogText, /"sessionUpdate":"tool_call"/)
    assert.ok(handoff.changes?.patchPath === null || handoff.changes?.patchPath === artifacts.patchPath)
    if (handoff.changes?.patchPath) {
      const patchText = readFileSync(handoff.changes.patchPath, 'utf8')
      assert.match(patchText, /worker change/)
    }
    assert.match(dispatched.tmux.sessionName ?? '', /^cco-[a-f0-9]{10}$/)
    assert.match(dispatched.tmux.paneId ?? '', /^%/)
  } finally {
    if (originalAcpx === undefined) {
      delete process.env.CCO_ACPX_BIN
    } else {
      process.env.CCO_ACPX_BIN = originalAcpx
    }
    bestEffortKillSession(projectRoot)
    rmSync(projectRoot, { recursive: true, force: true })
    rmSync(path.dirname(fakeAcpxPath), { recursive: true, force: true })
  }
})

test('real job worker smoke keeps pane output compact and skips team coordination artifacts', { timeout: 20_000 }, async () => {
  const projectRoot = createCommittedGitRepo()
  const fakeAcpxPath = createFakeAcpxBinary()
  const originalAcpx = process.env.CCO_ACPX_BIN

  process.env.CCO_ACPX_BIN = fakeAcpxPath

  try {
    const service = new CodexOrchestratorService({
      idGenerator: () => 'task-smoke-job-worker',
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    const dispatched = await service.dispatchTask({
      projectRoot,
      title: 'Apply one narrow checkout fix',
      instructions: 'Apply one narrow checkout fix and return a compact result.',
      taskType: 'write',
      allowSharedWriteFallback: false,
      wait: true,
      timeoutMs: 10_000,
      agentFacade: {
        schemaVersion: 1,
        kind: 'cco-native-agent-request',
        agentId: 'agent-smoke-job-worker',
        agentType: 'batch-worker',
        description: 'Apply one narrow checkout fix',
        prompt: 'Apply one narrow checkout fix and return a compact result.',
        runInBackground: true,
        model: null,
        cwd: projectRoot,
        taskType: 'write',
        name: 'checkout-batch-worker',
        teamName: 'checkout',
        roleKey: 'implement',
        executor: 'codex',
        teamGoal: 'Stabilize checkout with a mixed Claude and Codex team.',
        roleBrief: 'Apply one isolated fix only.',
        planModeRequired: false,
        color: 'cyan',
        isSplitpane: true,
        lineage: {
          agentId: 'agent-smoke-job-worker',
          parentAgentId: 'agent-parent',
          rootAgentId: 'agent-root',
          depth: 2,
          sourceKind: 'job_worker',
          roleName: 'implement',
        },
        collaborationContract: {
          schemaVersion: 1,
          sourceKind: 'job_worker',
          contextBudget: 'minimal',
          summaryPreference: 'compact',
          defaultEscalationPath: 'capsule_then_raw',
        },
        teamContext: {
          teamName: 'checkout',
          teamFilePath: path.join(projectRoot, '.cco/teams/checkout'),
          teamConfigPath: path.join(projectRoot, '.cco/teams/checkout/config.json'),
          taskListPath: path.join(projectRoot, '.cco/teams/checkout/task-list.json'),
          mailboxPath: path.join(projectRoot, '.cco/teams/checkout/mailbox.ndjson'),
          leadAgentId: 'team-lead',
          teammates: {},
        },
      },
    })

    const artifacts = resolveTaskArtifacts(projectRoot, 'task-smoke-job-worker')
    const paneLogText = readFileSync(artifacts.paneLogPath, 'utf8')
    const handoffText = readFileSync(artifacts.handoffPath, 'utf8')
    const digest = buildTeamMailboxDigest(projectRoot, 'checkout')

    assert.equal(dispatched.timedOut, false)
    assert.equal(dispatched.task.status, 'succeeded')
    assert.match(handoffText, /"sourceKind": "job_worker"/)
    assert.match(handoffText, /"parentNotification": null/)
    assert.doesNotMatch(paneLogText, /Team: checkout/)
    assert.doesNotMatch(paneLogText, /Teammate: checkout-batch-worker/)
    assert.doesNotMatch(paneLogText, /Role: implement/)
    assert.doesNotMatch(paneLogText, /Team goal: Stabilize checkout/)
    assert.doesNotMatch(paneLogText, /Role brief: Apply one isolated fix only\./)
    assert.doesNotMatch(paneLogText, /Split pane: yes/)
    assert.match(paneLogText, /Executor: codex/)
    assert.equal(digest.totalEvents, 0)
    assert.equal(digest.pendingShutdown, false)
    assert.deepEqual(digest.parentNotifications, [])
  } finally {
    if (originalAcpx === undefined) {
      delete process.env.CCO_ACPX_BIN
    } else {
      process.env.CCO_ACPX_BIN = originalAcpx
    }
    bestEffortKillSession(projectRoot)
    rmSync(projectRoot, { recursive: true, force: true })
    rmSync(path.dirname(fakeAcpxPath), { recursive: true, force: true })
  }
})
