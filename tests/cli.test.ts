import { execFileSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

// ---------------------------------------------------------------------------
// Replicated module-private helpers for unit testing
// ---------------------------------------------------------------------------

function parseFlags(argv: string[]): Record<string, string> {
  const flags: Record<string, string> = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!
    if (!token.startsWith('--')) continue
    const raw = token.slice(2)
    const eqIdx = raw.indexOf('=')
    if (eqIdx !== -1) {
      flags[raw.slice(0, eqIdx)] = raw.slice(eqIdx + 1)
    } else {
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) {
        flags[raw] = 'true'
      } else {
        flags[raw] = value
        i += 1
      }
    }
  }
  return flags
}

const NUMERIC_FLAGS = new Set(['timeoutMs', 'progressIntervalMs', 'limit', 'offset'])

function flagsToCamelCase(flags: Record<string, string>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(flags)) {
    const camel = key.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
    const snake = key.replace(/-/g, '_')
    const parsed =
      value === 'true'
        ? true
        : value === 'false'
          ? false
          : NUMERIC_FLAGS.has(camel) && /^\d+$/.test(value)
            ? Number(value)
            : value
    result[camel] = parsed
    if (snake !== camel) {
      result[snake] = parsed
    }
  }
  return result
}

// ---------------------------------------------------------------------------
// Helpers for spawning the actual CLI as a child process
// ---------------------------------------------------------------------------

const CLI_PATH = path.resolve(import.meta.dirname ?? __dirname, '..', 'src', 'cli.ts')
const TSX = 'npx'
const TSX_ARGS = ['tsx', CLI_PATH]

function runCli(
  args: string[],
  options?: { input?: string }
): { stdout: string; stderr: string; exitCode: number } {
  try {
    const stdout = execFileSync(TSX, [...TSX_ARGS, ...args], {
      input: options?.input,
      encoding: 'utf8',
      timeout: 10_000,
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    })
    return { stdout, stderr: '', exitCode: 0 }
  } catch (err: any) {
    return {
      stdout: err.stdout?.toString() ?? '',
      stderr: err.stderr?.toString() ?? '',
      exitCode: err.status ?? 1,
    }
  }
}

// ---------------------------------------------------------------------------
// parseFlags tests
// ---------------------------------------------------------------------------

test('parseFlags supports --key=value syntax', () => {
  const result = parseFlags(['--timeout-ms=5000', '--cwd=/tmp/demo'])
  assert.deepEqual(result, {
    'timeout-ms': '5000',
    cwd: '/tmp/demo',
  })
})

test('parseFlags supports --key value syntax', () => {
  const result = parseFlags(['--timeout-ms', '5000', '--cwd', '/tmp/demo'])
  assert.deepEqual(result, {
    'timeout-ms': '5000',
    cwd: '/tmp/demo',
  })
})

test('parseFlags supports boolean flags', () => {
  const result = parseFlags(['--verbose', '--debug'])
  assert.deepEqual(result, {
    verbose: 'true',
    debug: 'true',
  })
})

test('parseFlags handles mixed flag styles', () => {
  const result = parseFlags(['--timeout-ms=5000', '--verbose', '--cwd', '/tmp/demo', '--debug'])
  assert.deepEqual(result, {
    'timeout-ms': '5000',
    verbose: 'true',
    cwd: '/tmp/demo',
    debug: 'true',
  })
})

test('parseFlags handles --key=value with empty value', () => {
  const result = parseFlags(['--prefix='])
  assert.deepEqual(result, {
    prefix: '',
  })
})

test('parseFlags handles --key=value with = in value', () => {
  const result = parseFlags(['--query=a=b'])
  assert.deepEqual(result, {
    query: 'a=b',
  })
})

// ---------------------------------------------------------------------------
// flagsToCamelCase / numeric coercion tests
// ---------------------------------------------------------------------------

test('flagsToCamelCase coerces known numeric flags to numbers', () => {
  const flags = parseFlags(['--timeout-ms=5000', '--limit=10'])
  const result = flagsToCamelCase(flags)
  assert.strictEqual(result.timeoutMs, 5000)
  assert.strictEqual(result.limit, 10)
})

test('flagsToCamelCase preserves all-digit values as strings for non-numeric flags', () => {
  const flags = parseFlags(['--task-id', '12345', '--agent-id', '67890'])
  const result = flagsToCamelCase(flags)
  assert.strictEqual(result.taskId, '12345')
  assert.strictEqual(result.agentId, '67890')
})

test('flagsToCamelCase preserves string task IDs that are all digits', () => {
  const flags = parseFlags(['--task-id=999'])
  const result = flagsToCamelCase(flags)
  assert.strictEqual(typeof result.taskId, 'string')
  assert.strictEqual(result.taskId, '999')
})

// ---------------------------------------------------------------------------
// --help tests (spawns real CLI process)
// ---------------------------------------------------------------------------

test('cco --help prints help to stdout and exits 0', () => {
  const { stdout, exitCode } = runCli(['--help'])
  assert.strictEqual(exitCode, 0)
  assert.ok(stdout.includes('Usage: cco <subcommand> [flags]'))
  assert.ok(stdout.includes('dispatch'))
  assert.ok(stdout.includes('Agent lifecycle'))
  assert.ok(stdout.includes('Team coordination'))
})

test('cco -h prints help to stdout and exits 0', () => {
  const { stdout, exitCode } = runCli(['-h'])
  assert.strictEqual(exitCode, 0)
  assert.ok(stdout.includes('Usage: cco <subcommand> [flags]'))
})

test('cco with no subcommand prints help and exits 0', () => {
  const { stdout, exitCode } = runCli([])
  assert.strictEqual(exitCode, 0)
  assert.ok(stdout.includes('Usage: cco <subcommand> [flags]'))
})

test('cco dispatch --help prints dispatch-specific usage', () => {
  const { stdout, exitCode } = runCli(['dispatch', '--help'])
  assert.strictEqual(exitCode, 0)
  assert.ok(stdout.includes('dispatch'))
  assert.ok(stdout.includes('prompt'))
})

// ---------------------------------------------------------------------------
// dispatch stdin validation tests (spawns real CLI process)
// ---------------------------------------------------------------------------

test('dispatch rejects prompt as object', () => {
  const { stderr, exitCode } = runCli(['dispatch'], {
    input: JSON.stringify({ prompt: { nested: true }, cwd: '/tmp' }),
  })
  assert.strictEqual(exitCode, 1)
  assert.ok(stderr.includes('dispatch: prompt must be a non-empty string'))
})

test('dispatch rejects empty prompt', () => {
  const { stderr, exitCode } = runCli(['dispatch'], {
    input: JSON.stringify({ prompt: '', cwd: '/tmp' }),
  })
  assert.strictEqual(exitCode, 1)
  assert.ok(stderr.includes('dispatch: prompt must be a non-empty string'))
})

test('dispatch rejects whitespace-only prompt', () => {
  const { stderr, exitCode } = runCli(['dispatch'], {
    input: JSON.stringify({ prompt: '   ', cwd: '/tmp' }),
  })
  assert.strictEqual(exitCode, 1)
  assert.ok(stderr.includes('dispatch: prompt must be a non-empty string'))
})

test('dispatch rejects relative cwd', () => {
  const { stderr, exitCode } = runCli(['dispatch'], {
    input: JSON.stringify({ prompt: 'hello', cwd: 'relative/path' }),
  })
  assert.strictEqual(exitCode, 1)
  assert.ok(stderr.includes('dispatch: cwd must be an absolute path'))
})

test('dispatch rejects invalid task_type', () => {
  const { stderr, exitCode } = runCli(['dispatch'], {
    input: JSON.stringify({ prompt: 'hello', cwd: '/tmp', task_type: 'invalid' }),
  })
  assert.strictEqual(exitCode, 1)
  assert.ok(stderr.includes('dispatch: task_type must be'))
})

// ---------------------------------------------------------------------------
// Unknown subcommand + --help regression test
// ---------------------------------------------------------------------------

test('cco unknown-cmd --help should error, not show help', () => {
  const { stdout, stderr, exitCode } = runCli(['unknown-cmd', '--help'])
  assert.strictEqual(exitCode, 1)
  assert.ok(stderr.includes('Unknown subcommand'))
  assert.ok(stderr.includes('unknown-cmd'))
  // Must NOT have printed help text to stdout
  assert.ok(!stdout.includes('Usage: cco'))
})
