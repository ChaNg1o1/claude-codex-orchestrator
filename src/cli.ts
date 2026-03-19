#!/usr/bin/env node

import { ClaudeCodexOrchestratorServer } from './server.js'

const SUBCOMMAND_MAP: Record<string, string> = {
  dispatch: 'Agent',
  wait: 'AgentWait',
  status: 'AgentStatus',
  result: 'AgentResult',
  close: 'AgentClose',
  'publish-context': 'publish_shared_context',
}

function parseFlags(argv: string[]): Record<string, string> {
  const flags: Record<string, string> = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) {
      flags[key] = 'true'
    } else {
      flags[key] = value
      i += 1
    }
  }
  return flags
}

function flagsToCamelCase(flags: Record<string, string>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(flags)) {
    const camel = key.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
    if (value === 'true') {
      result[camel] = true
    } else if (value === 'false') {
      result[camel] = false
    } else if (/^\d+$/.test(value)) {
      result[camel] = Number(value)
    } else {
      result[camel] = value
    }
  }
  return result
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8').trim()
}

async function main(): Promise<void> {
  const subcommand = process.argv[2]
  if (!subcommand || !(subcommand in SUBCOMMAND_MAP)) {
    const names = Object.keys(SUBCOMMAND_MAP).join(' | ')
    process.stderr.write(JSON.stringify({ error: `Usage: cco <${names}> [flags]` }) + '\n')
    process.exit(1)
  }

  const toolName = SUBCOMMAND_MAP[subcommand]!
  const stdinSubcommands = new Set(['dispatch', 'publish-context'])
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
  } else {
    args = flagsToCamelCase(parseFlags(process.argv.slice(3)))
  }

  const server = new ClaudeCodexOrchestratorServer()

  // For `wait`: if the process is interrupted (SIGINT/SIGTERM), close the
  // agent so the backing Codex tmux session is torn down instead of orphaned.
  if (subcommand === 'wait') {
    const parsed = args as Record<string, unknown>
    const agentId = parsed.agentId as string | undefined
    const cwd = (parsed.cwd ?? parsed.projectRoot) as string | undefined

    if (agentId && cwd) {
      let closing = false
      const onSignal = () => {
        if (closing) return
        closing = true
        server
          .callTool('AgentClose', { agentId, cwd, reason: 'parent interrupted' })
          .catch(() => {})
          .finally(() => process.exit(130))
      }
      process.on('SIGINT', onSignal)
      process.on('SIGTERM', onSignal)
    }
  }

  try {
    const result = await server.callTool(toolName, args)
    process.stdout.write(result + '\n')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(JSON.stringify({ error: message }) + '\n')
    process.exit(1)
  }
}

main()
