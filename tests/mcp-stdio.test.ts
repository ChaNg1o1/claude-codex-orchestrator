import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { deriveProjectTmuxSessionName } from '../src/tmux.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const indexEntryPath = path.join(repoRoot, 'src', 'index.ts')

function createCommittedGitRepo(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'cco-mcp-e2e-'))
  writeFileSync(path.join(directory, 'README.md'), '# demo\n')
  execFileSync('git', ['init'], { cwd: directory })
  execFileSync('git', ['config', 'user.name', 'Codex Test'], { cwd: directory })
  execFileSync('git', ['config', 'user.email', 'codex@example.com'], { cwd: directory })
  execFileSync('git', ['add', 'README.md'], { cwd: directory })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: directory })
  return directory
}

function createFakeAcpxBinary(): string {
  const scriptPath = path.join(mkdtempSync(path.join(tmpdir(), 'cco-mcp-fake-acpx-')), 'fake-acpx.mjs')
  writeFileSync(
    scriptPath,
    `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const cwdIndex = args.indexOf('--cwd')
const workspacePath = cwdIndex >= 0 ? args[cwdIndex + 1] : process.cwd()
const sessionIndex = args.indexOf('-s')
const sessionName = sessionIndex >= 0 ? args[sessionIndex + 1] : 'task-mcp-e2e'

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
console.log(JSON.stringify({
  jsonrpc: '2.0',
  id: 2,
  result: {
    sessionId: sessionName,
    modes: { currentModeId: 'auto' },
    models: { currentModelId: 'gpt-5.4' }
  }
}))
const finalMessage = 'CCO_RESULT_JSON:' + JSON.stringify({
  status: 'succeeded',
  summary: 'Fake acpx completed successfully.',
  changedFiles: ['README.md'],
  verification: [{ command: "printf 'worker change'", status: 'passed' }]
})
for (const chunk of finalMessage.match(/.{1,18}/g) ?? []) {
  console.log(JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sessionName,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: chunk }
      }
    }
  }))
}
console.log(JSON.stringify({ jsonrpc: '2.0', id: 3, result: { stopReason: 'completed' } }))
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

test('stdio MCP server supports tool discovery and request handling over the real protocol', { timeout: 15_000 }, async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-mcp-stdio-'))
  const client = new Client({
    name: 'cco-test-client',
    version: '0.1.0',
  })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', indexEntryPath],
    cwd: repoRoot,
    env: {
      ...process.env,
      CCO_TMUX_MODE: 'window',
    },
    stderr: 'pipe',
  })

  try {
    await client.connect(transport)

    const listedTools = await client.listTools()
    assert.ok(listedTools.tools.some((tool) => tool.name === 'dispatch_codex_task'))
    assert.ok(listedTools.tools.some((tool) => tool.name === 'publish_shared_context'))

    const result = await client.callTool({
      name: 'get_shared_context',
      arguments: { projectRoot },
    })

    assert.equal(result.content[0]?.type, 'text')
    const payload = JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '{}')
    assert.equal(payload.content, null)
    assert.equal(payload.state.version, 0)
    assert.equal(payload.state.latestPath, null)
    assert.equal(typeof payload.state.updatedAt, 'string')
  } finally {
    await transport.close()
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('stdio MCP server runs an interactive subagent end-to-end and exposes parent-facing digest data', { timeout: 20_000 }, async () => {
  const projectRoot = createCommittedGitRepo()
  const fakeAcpxPath = createFakeAcpxBinary()
  const originalAcpx = process.env.CCO_ACPX_BIN
  const client = new Client({
    name: 'cco-test-client',
    version: '0.1.0',
  })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', indexEntryPath],
    cwd: repoRoot,
    env: {
      ...process.env,
      CCO_TMUX_MODE: 'window',
      CCO_ACPX_BIN: fakeAcpxPath,
    },
    stderr: 'pipe',
  })

  process.env.CCO_ACPX_BIN = fakeAcpxPath

  try {
    await client.connect(transport)

    const agentResult = await client.callTool({
      name: 'Agent',
      arguments: {
        cwd: projectRoot,
        prompt: 'Review the current patch for correctness only.',
        subagent_type: 'reviewer',
        description: 'Review checkout patch',
        name: 'checkout-reviewer',
        team_name: 'checkout',
        role_key: 'review',
        executor: 'codex',
        team_goal: 'Stabilize checkout with a mixed Claude and Codex team.',
        role_brief: 'Review correctness only.',
        source_kind: 'subagent',
        run_in_background: false,
        task_type: 'read',
        allow_shared_write_fallback: false,
        timeout_ms: 10000,
      },
    })

    assert.equal(agentResult.content[0]?.type, 'text')
    const completed = JSON.parse(agentResult.content[0]?.type === 'text' ? agentResult.content[0].text : '{}')
    assert.equal(completed.data.status, 'completed')
    assert.equal(completed.data.source_kind, 'subagent')
    assert.equal(completed.data.parent_notification, null)
    assert.equal(completed.data.team_name, 'checkout')

    const digestResult = await client.callTool({
      name: 'MailboxDigest',
      arguments: {
        cwd: projectRoot,
        team_name: 'checkout',
        agent_name: 'team-lead',
      },
    })

    assert.equal(digestResult.content[0]?.type, 'text')
    const digest = JSON.parse(digestResult.content[0]?.type === 'text' ? digestResult.content[0].text : '{}')
    assert.equal(digest.data.agentName, 'team-lead')
    assert.equal(digest.data.parentNotifications.length, 0)
    assert.ok(
      digest.data.taskSummaries.some((summary: string) =>
        summary.includes(completed.data.handoff.outcome.summary)
      )
    )
    assert.ok(
      digest.data.latestSummaries.some((summary: string) =>
        summary.includes(completed.data.handoff.outcome.summary)
      )
    )
  } finally {
    await transport.close()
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
