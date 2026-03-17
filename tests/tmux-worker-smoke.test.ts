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

if (args.includes('sessions') && args.includes('ensure')) {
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

function extractPath(prefix) {
  const line = prompt.split('\\n').find((entry) => entry.startsWith(prefix))
  if (!line) {
    throw new Error('missing prompt line: ' + prefix)
  }
  return line.slice(prefix.length).replace(/\\.$/, '')
}

const resultPath = extractPath('- Write your final structured outcome to ')
const summaryPath = extractPath('- Write a concise human summary to ')

mkdirSync(path.dirname(resultPath), { recursive: true })
appendFileSync(path.join(workspacePath, 'README.md'), 'worker change\\n')
writeFileSync(
  resultPath,
  JSON.stringify(
    {
      status: 'succeeded',
      summary: 'Fake acpx completed successfully.',
    },
    null,
    2
  )
)
writeFileSync(summaryPath, 'Fake acpx summary\\n')
console.log(JSON.stringify({ type: 'task_complete', ok: true }))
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
    const patchText = readFileSync(artifacts.patchPath, 'utf8')

    assert.equal(dispatched.timedOut, false)
    assert.equal(dispatched.task.status, 'succeeded')
    assert.equal(dispatched.task.workspaceMode, 'isolated')
    assert.match(requestText, /task-smoke-real/)
    assert.match(promptText, /keep docs untouched/)
    assert.match(resultText, /Fake acpx completed successfully/)
    assert.match(patchText, /worker change/)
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
