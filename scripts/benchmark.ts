import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { performance } from 'node:perf_hooks'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

import { deriveProjectTmuxSessionName } from '../src/tmux.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const indexEntryPath = path.join(repoRoot, 'src', 'index.ts')

interface BenchmarkStats {
  iterations: number
  minMs: number
  maxMs: number
  avgMs: number
  medianMs: number
  p95Ms: number
  samplesMs: number[]
}

interface BenchmarkReport {
  generatedAt: string
  iterations: number
  benchmarks: Record<string, BenchmarkStats>
}

function createCommittedGitRepo(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'cco-bench-repo-'))
  writeFileSync(path.join(directory, 'README.md'), '# demo\n')
  execFileSync('git', ['init'], { cwd: directory })
  execFileSync('git', ['config', 'user.name', 'Codex Benchmark'], { cwd: directory })
  execFileSync('git', ['config', 'user.email', 'codex-benchmark@example.com'], { cwd: directory })
  execFileSync('git', ['add', 'README.md'], { cwd: directory })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: directory })
  return directory
}

function createFakeAcpxBinary(): string {
  const scriptPath = path.join(mkdtempSync(path.join(tmpdir(), 'cco-bench-acpx-')), 'fake-acpx.mjs')
  writeFileSync(
    scriptPath,
    `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const cwdIndex = args.indexOf('--cwd')
const workspacePath = cwdIndex >= 0 ? args[cwdIndex + 1] : process.cwd()
const sessionIndex = args.indexOf('-s')
const sessionName = sessionIndex >= 0 ? args[sessionIndex + 1] : 'task-benchmark'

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

function parseArgs(): { iterations: number } {
  const args = process.argv.slice(2)
  const iterationsFlagIndex = args.findIndex((arg) => arg === '--iterations' || arg === '-n')
  const inlineFlag = args.find((arg) => arg.startsWith('--iterations='))
  const rawIterations =
    inlineFlag?.split('=', 2)[1] ??
    (iterationsFlagIndex >= 0 ? args[iterationsFlagIndex + 1] : undefined) ??
    '3'
  const parsedIterations = Number.parseInt(rawIterations, 10)

  return {
    iterations: Number.isFinite(parsedIterations) && parsedIterations > 0 ? parsedIterations : 3,
  }
}

async function withClient<T>(
  fakeAcpxPath: string,
  run: (client: Client) => Promise<T>
): Promise<T> {
  const client = new Client({
    name: 'cco-benchmark-client',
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

  await client.connect(transport)

  try {
    return await run(client)
  } finally {
    await transport.close()
  }
}

async function callJsonTool(
  client: Client,
  name: string,
  args: Record<string, unknown>
): Promise<any> {
  const result = await client.callTool({
    name,
    arguments: args,
  })

  const payload = result.content[0]?.type === 'text' ? result.content[0].text : '{}'
  return JSON.parse(payload)
}

async function runInteractiveSubagentRoundtrip(client: Client, projectRoot: string): Promise<void> {
  const agentResult = await callJsonTool(client, 'Agent', {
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
  })

  if (agentResult.data?.status !== 'completed') {
    throw new Error(`interactive subagent benchmark failed: ${JSON.stringify(agentResult)}`)
  }

  const digest = await callJsonTool(client, 'MailboxDigest', {
    cwd: projectRoot,
    team_name: 'checkout',
    agent_name: 'team-lead',
  })

  if (
    !Array.isArray(digest.data?.taskSummaries) ||
    !digest.data.taskSummaries.some((summary: string) =>
      summary.includes(agentResult.data.handoff.outcome.summary)
    )
  ) {
    throw new Error(`interactive digest benchmark failed: ${JSON.stringify(digest)}`)
  }
}

async function runJobWorkerRoundtrip(client: Client, projectRoot: string): Promise<void> {
  const agentResult = await callJsonTool(client, 'Agent', {
    cwd: projectRoot,
    prompt: 'Apply one narrow checkout fix and return a compact result.',
    subagent_type: 'batch-worker',
    description: 'Apply one narrow checkout fix',
    source_kind: 'job_worker',
    context_budget: 'minimal',
    run_in_background: false,
    task_type: 'write',
    allow_shared_write_fallback: false,
    timeout_ms: 10000,
  })

  if (agentResult.data?.status !== 'completed') {
    throw new Error(`job worker benchmark failed: ${JSON.stringify(agentResult)}`)
  }

  const digest = await callJsonTool(client, 'MailboxDigest', {
    cwd: projectRoot,
    team_name: 'checkout',
  })

  if (digest.data?.totalEvents !== 0) {
    throw new Error(`job worker digest benchmark failed: ${JSON.stringify(digest)}`)
  }
}

function buildStats(samplesMs: number[]): BenchmarkStats {
  const sorted = [...samplesMs].sort((left, right) => left - right)
  const total = sorted.reduce((sum, value) => sum + value, 0)
  const percentileIndex = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)

  return {
    iterations: sorted.length,
    minMs: sorted[0] ?? 0,
    maxMs: sorted[sorted.length - 1] ?? 0,
    avgMs: sorted.length > 0 ? total / sorted.length : 0,
    medianMs:
      sorted.length === 0
        ? 0
        : sorted.length % 2 === 1
          ? sorted[(sorted.length - 1) / 2]
          : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2,
    p95Ms: sorted[percentileIndex] ?? 0,
    samplesMs: sorted,
  }
}

async function benchmarkNamed(
  name: string,
  iterations: number,
  run: () => Promise<void>
): Promise<[string, BenchmarkStats]> {
  const samples: number[] = []

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const startedAt = performance.now()
    await run()
    samples.push(performance.now() - startedAt)
  }

  return [name, buildStats(samples)]
}

async function benchmarkDigestRead(
  fakeAcpxPath: string,
  iterations: number
): Promise<[string, BenchmarkStats]> {
  const projectRoot = createCommittedGitRepo()

  try {
    return await withClient(fakeAcpxPath, async (client) => {
      const seeded = await callJsonTool(client, 'Agent', {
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
      })

      if (seeded.data?.status !== 'completed') {
        throw new Error(`digest benchmark seeding failed: ${JSON.stringify(seeded)}`)
      }

      const samples: number[] = []
      for (let iteration = 0; iteration < iterations; iteration += 1) {
        const startedAt = performance.now()
        const digest = await callJsonTool(client, 'MailboxDigest', {
          cwd: projectRoot,
          team_name: 'checkout',
          agent_name: 'team-lead',
        })
        if (
          !Array.isArray(digest.data?.taskSummaries) ||
          !digest.data.taskSummaries.some((summary: string) =>
            summary.includes(seeded.data.handoff.outcome.summary)
          )
        ) {
          throw new Error(`digest benchmark read failed: ${JSON.stringify(digest)}`)
        }
        samples.push(performance.now() - startedAt)
      }

      return ['mailbox_digest_read_ms', buildStats(samples)]
    })
  } finally {
    bestEffortKillSession(projectRoot)
    rmSync(projectRoot, { recursive: true, force: true })
  }
}

function printReport(report: BenchmarkReport): void {
  console.log('claude-codex-orchestrator benchmark')
  console.log(`generated_at: ${report.generatedAt}`)
  console.log(`iterations: ${report.iterations}`)
  console.log('')

  for (const [name, stats] of Object.entries(report.benchmarks)) {
    console.log(
      `${name}: avg=${stats.avgMs.toFixed(2)}ms median=${stats.medianMs.toFixed(2)}ms min=${stats.minMs.toFixed(2)}ms max=${stats.maxMs.toFixed(2)}ms p95=${stats.p95Ms.toFixed(2)}ms`
    )
  }

  console.log('')
  console.log(JSON.stringify(report, null, 2))
}

async function main(): Promise<void> {
  const { iterations } = parseArgs()
  const fakeAcpxPath = createFakeAcpxBinary()

  try {
    const interactive = await benchmarkNamed('interactive_subagent_roundtrip_ms', iterations, async () => {
      const projectRoot = createCommittedGitRepo()
      try {
        await withClient(fakeAcpxPath, async (client) => {
          await runInteractiveSubagentRoundtrip(client, projectRoot)
        })
      } finally {
        bestEffortKillSession(projectRoot)
        rmSync(projectRoot, { recursive: true, force: true })
      }
    })

    const jobWorker = await benchmarkNamed('job_worker_roundtrip_ms', iterations, async () => {
      const projectRoot = createCommittedGitRepo()
      try {
        await withClient(fakeAcpxPath, async (client) => {
          await runJobWorkerRoundtrip(client, projectRoot)
        })
      } finally {
        bestEffortKillSession(projectRoot)
        rmSync(projectRoot, { recursive: true, force: true })
      }
    })

    const digestRead = await benchmarkDigestRead(fakeAcpxPath, iterations * 5)

    const report: BenchmarkReport = {
      generatedAt: new Date().toISOString(),
      iterations,
      benchmarks: Object.fromEntries([interactive, jobWorker, digestRead]),
    }

    printReport(report)
  } finally {
    rmSync(path.dirname(fakeAcpxPath), { recursive: true, force: true })
  }
}

await main()
