#!/usr/bin/env node

import type { WorkerStatusSnapshot } from './worker-observability.js'
import { AgentFacade } from './facade.js'

const SUBCOMMAND_MAP: Record<string, keyof AgentFacade> = {
  dispatch: 'dispatch',
  wait: 'wait',
  status: 'status',
  result: 'result',
  close: 'close',
  route: 'route',
  events: 'events',
  'publish-context': 'publishSharedContextFromInput',
  // Service pass-through (CLI wrappers)
  'get-task': 'getTaskById',
  'get-handoff': 'getTaskHandoffById',
  'list-tasks': 'listTasksForProject',
  'get-context': 'getSharedContextForProject',
  cancel: 'cancelTaskById',
  'kill-pane': 'killWorkerPane',
  'list-tmux': 'listTmuxTargetsForProject',
  reconcile: 'reconcileTaskById',
  // Team coordination
  'team-context': 'teamContext',
  mailbox: 'teammateMailbox',
  'mailbox-digest': 'mailboxDigest',
  'send-message': 'sendMessage',
}

// ---------------------------------------------------------------------------
// Help text
// ---------------------------------------------------------------------------

const SUBCOMMAND_HELP: Record<string, { description: string; usage: string }> = {
  dispatch: {
    description: 'Dispatch a new agent task (stdin JSON)',
    usage: 'echo \'{"prompt":"...","cwd":"/abs/path"}\' | cco dispatch\n  Required: prompt (non-empty string), cwd (absolute path)\n  Optional: task_type (read|write|hybrid), subagent_type, name, team_name, ...',
  },
  wait: {
    description: 'Wait for an agent task to reach terminal state',
    usage: 'cco wait --agent-id <id> --cwd <path> [--timeout-ms 30000] [--progress-interval-ms 5000]',
  },
  status: {
    description: 'Get current status of an agent task',
    usage: 'cco status --agent-id <id> --cwd <path>',
  },
  result: {
    description: 'Get the result/handoff of a completed agent task',
    usage: 'cco result --agent-id <id> --cwd <path>',
  },
  close: {
    description: 'Close/cancel an agent task',
    usage: 'cco close --agent-id <id> --cwd <path> [--reason "..."]',
  },
  route: {
    description: 'Query role routing without dispatching',
    usage: 'cco route --role-key <key> --cwd <path>',
  },
  events: {
    description: 'Read lifecycle events for an agent task',
    usage: 'cco events --agent-id <id> --cwd <path>',
  },
  'publish-context': {
    description: 'Publish shared context for a project (stdin JSON)',
    usage: 'echo \'{"content":"...","cwd":"/abs/path"}\' | cco publish-context',
  },
  'get-task': {
    description: 'Get a task record by ID',
    usage: 'cco get-task --task-id <id> --cwd <path>',
  },
  'get-handoff': {
    description: 'Get a task handoff artifact by ID',
    usage: 'cco get-handoff --task-id <id> --cwd <path>',
  },
  'list-tasks': {
    description: 'List all tasks for a project',
    usage: 'cco list-tasks --cwd <path>',
  },
  'get-context': {
    description: 'Get shared context for a project',
    usage: 'cco get-context --cwd <path>',
  },
  cancel: {
    description: 'Cancel a task by ID',
    usage: 'cco cancel --task-id <id> --cwd <path>',
  },
  'kill-pane': {
    description: 'Kill the tmux pane for a task',
    usage: 'cco kill-pane --task-id <id> --cwd <path>',
  },
  'list-tmux': {
    description: 'List tmux targets for a project',
    usage: 'cco list-tmux --cwd <path>',
  },
  reconcile: {
    description: 'Reconcile a task by ID (check if tmux pane is alive)',
    usage: 'cco reconcile --task-id <id> --cwd <path>',
  },
  'team-context': {
    description: 'Read team runtime context',
    usage: 'cco team-context --team-name <name> --cwd <path>',
  },
  mailbox: {
    description: 'Read teammate mailbox events',
    usage: 'cco mailbox --team-name <name> --cwd <path> [--agent-name <name>] [--limit N]',
  },
  'mailbox-digest': {
    description: 'Get a digest of the team mailbox',
    usage: 'cco mailbox-digest --team-name <name> --cwd <path> [--agent-name <name>]',
  },
  'send-message': {
    description: 'Send a team mailbox message (stdin JSON)',
    usage: 'echo \'{"from":"...","type":"message","team_name":"...","cwd":"/abs/path"}\' | cco send-message\n  Required: from, type, team_name',
  },
}

function printHelp(): void {
  const lines: string[] = [
    'Usage: cco <subcommand> [flags]',
    '',
  ]

  const groups: Record<string, string[]> = {
    'Agent lifecycle': ['dispatch', 'wait', 'status', 'result', 'close', 'events', 'route'],
    'Service pass-through': [
      'get-task', 'get-handoff', 'list-tasks', 'get-context',
      'cancel', 'kill-pane', 'list-tmux', 'reconcile', 'publish-context',
    ],
    'Team coordination': ['team-context', 'mailbox', 'mailbox-digest', 'send-message'],
  }

  for (const [groupName, cmds] of Object.entries(groups)) {
    lines.push(`${groupName}:`)
    for (const cmd of cmds) {
      const desc = SUBCOMMAND_HELP[cmd]?.description ?? ''
      lines.push(`  ${cmd.padEnd(20)} ${desc}`)
    }
    lines.push('')
  }

  lines.push('Run "cco <subcommand> --help" for subcommand-specific usage.')
  process.stdout.write(lines.join('\n') + '\n')
}

function printSubcommandHelp(subcommand: string): void {
  const info = SUBCOMMAND_HELP[subcommand]
  if (!info) {
    process.stdout.write(`No additional help for "${subcommand}".\n`)
    return
  }
  process.stdout.write(`${subcommand} — ${info.description}\n\n${info.usage}\n`)
}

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
          : NUMERIC_FLAGS.has(camel)
            ? (/^\d+$/.test(value)
                ? Number(value)
                : (() => { throw new Error(`Flag --${key} requires a numeric value, got: ${value}`) })())
            : value
    result[camel] = parsed
    if (snake !== camel) {
      result[snake] = parsed
    }
  }
  return result
}

async function readStdin(timeoutMs = 5000): Promise<string> {
  if (process.stdin.isTTY) {
    throw new Error('stdin is a TTY — pipe JSON input or use --help')
  }
  const chunks: Buffer[] = []
  const reader = (async () => {
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    return Buffer.concat(chunks).toString('utf8').trim()
  })()
  const timeout = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error('stdin read timed out')), timeoutMs)
    timer.unref()
  })
  return Promise.race([reader, timeout])
}

function formatProgressLine(snapshot: WorkerStatusSnapshot): string {
  const phase = snapshot.phase
  const tool = snapshot.activeTool
    ? `${snapshot.activeTool.kind}: ${snapshot.activeTool.title}`
    : snapshot.lastActivity
  const toolUses = snapshot.toolUses ?? 0
  const tokensUsed = snapshot.tokensUsed
  const tokensBudget = snapshot.tokensBudget
  const tokenStr =
    tokensUsed !== null && tokensBudget !== null
      ? `${tokensUsed >= 1000 ? `${Math.round(tokensUsed / 1000)}k` : tokensUsed}/${tokensBudget >= 1000 ? `${Math.round(tokensBudget / 1000)}k` : tokensBudget}`
      : tokensUsed !== null
        ? `${tokensUsed >= 1000 ? `${Math.round(tokensUsed / 1000)}k` : tokensUsed}`
        : null

  const parts = [
    `[cco:${phase}]`,
    tool,
    `tools=${toolUses}`,
    tokenStr ? `tokens=${tokenStr}` : null,
  ].filter(Boolean)

  return parts.join(' | ')
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)

  // No subcommand at all → show generic help
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    printHelp()
    process.exit(0)
  }

  // Determine the subcommand (first non-flag token)
  const subcommand = argv[0]!

  // Unknown subcommand must be rejected before --help is checked, so that
  // `cco unknown-cmd --help` reports an error rather than printing help.
  if (!(subcommand in SUBCOMMAND_MAP)) {
    const names = Object.keys(SUBCOMMAND_MAP).join(' | ')
    process.stderr.write(JSON.stringify({ error: `Unknown subcommand "${subcommand}". Usage: cco <${names}> [flags]` }) + '\n')
    process.exit(1)
  }

  // --help / -h for a known subcommand
  if (argv.includes('--help') || argv.includes('-h')) {
    printSubcommandHelp(subcommand)
    process.exit(0)
  }

  const method = SUBCOMMAND_MAP[subcommand]!
  const stdinSubcommands = new Set(['dispatch', 'publish-context', 'send-message'])
  let args: unknown

  if (stdinSubcommands.has(subcommand)) {
    const raw = await readStdin()
    if (!raw) {
      process.stderr.write(JSON.stringify({ error: `${subcommand} requires JSON on stdin` }) + '\n')
      process.exit(1)
    }
    try {
      args = JSON.parse(raw)
    } catch {
      process.stderr.write(JSON.stringify({ error: 'Invalid JSON on stdin' }) + '\n')
      process.exit(1)
    }

    // Lightweight required-field validation for stdin subcommands
    const parsed = args as Record<string, unknown>
    if (subcommand === 'dispatch' && !parsed.resume) {
      if (!parsed.prompt && parsed.prompt !== '') {
        process.stderr.write(JSON.stringify({ error: 'dispatch requires "prompt" field' }) + '\n')
        process.exit(1)
      }
      if (typeof parsed.prompt !== 'string' || parsed.prompt.trim() === '') {
        process.stderr.write(JSON.stringify({ error: 'dispatch: prompt must be a non-empty string' }) + '\n')
        process.exit(1)
      }
      if (parsed.cwd !== undefined && (typeof parsed.cwd !== 'string' || !parsed.cwd.startsWith('/'))) {
        process.stderr.write(JSON.stringify({ error: 'dispatch: cwd must be an absolute path' }) + '\n')
        process.exit(1)
      }
      if (
        parsed.task_type !== undefined &&
        parsed.task_type !== 'read' &&
        parsed.task_type !== 'write' &&
        parsed.task_type !== 'hybrid'
      ) {
        process.stderr.write(
          JSON.stringify({ error: 'dispatch: task_type must be "read", "write", or "hybrid"' }) + '\n'
        )
        process.exit(1)
      }
    }
    if (subcommand === 'send-message' && (!parsed.from || !parsed.type || !parsed.team_name)) {
      process.stderr.write(JSON.stringify({ error: 'send-message requires "from", "type", and "team_name" fields' }) + '\n')
      process.exit(1)
    }
  } else {
    args = flagsToCamelCase(parseFlags(process.argv.slice(3)))
  }

  const facade = new AgentFacade()

  // For `wait`: if the process is interrupted (SIGINT/SIGTERM), close the
  // agent so the backing Codex tmux session is torn down instead of orphaned.
  if (subcommand === 'wait') {
    const parsed = args as Record<string, unknown>
    const agentId = parsed.agentId as string | undefined
    const cwd = (parsed.cwd ?? parsed.projectRoot) as string | undefined
    const progressIntervalMs = typeof parsed.progressIntervalMs === 'number' ? parsed.progressIntervalMs : undefined

    if (progressIntervalMs) {
      ;(args as Record<string, unknown>).progressIntervalMs = progressIntervalMs
      ;(args as Record<string, unknown>).onProgress = (snapshot: WorkerStatusSnapshot) => {
        process.stderr.write(`${formatProgressLine(snapshot)}\n`)
      }
    }

    if (agentId && cwd) {
      let closing = false
      const onSignal = () => {
        if (closing) return
        closing = true
        facade
          .close({ agentId, cwd, reason: 'parent interrupted' })
          .catch(() => {})
          .finally(() => process.exit(130))
      }
      process.on('SIGINT', onSignal)
      process.on('SIGTERM', onSignal)
    }
  }

  try {
    const fn = facade[method] as (input: any) => Promise<unknown>
    const result = await fn.call(facade, args)
    process.stdout.write(JSON.stringify(result) + '\n')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(JSON.stringify({ error: message }) + '\n')
    process.exit(1)
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err)
  process.stderr.write(JSON.stringify({ error: message }) + '\n')
  process.exit(1)
})
