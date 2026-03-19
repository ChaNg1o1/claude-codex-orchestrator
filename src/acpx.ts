import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export interface AcpxSessionCommandInput {
  workspacePath: string
  sessionName: string
}

export interface AcpxPromptCommandInput extends AcpxSessionCommandInput {
  promptPath: string
}

export function resolveAcpxCommand(): string {
  if (process.env.CCO_ACPX_BIN?.trim()) {
    return process.env.CCO_ACPX_BIN.trim()
  }

  // Resolve from local node_modules so the binary is found regardless of
  // how the process was started (npm run, direct node invocation, cco wrapper).
  const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const localBin = path.join(pkgRoot, 'node_modules', '.bin', 'acpx')
  if (existsSync(localBin)) {
    return localBin
  }

  return 'acpx'
}

export function buildEnsureAcpxSessionCommand(
  input: AcpxSessionCommandInput
): string[] {
  return [
    resolveAcpxCommand(),
    '--cwd',
    input.workspacePath,
    'codex',
    'sessions',
    'ensure',
    '--name',
    input.sessionName,
  ]
}

export function buildPromptAcpxCommand(input: AcpxPromptCommandInput): string[] {
  return [
    resolveAcpxCommand(),
    '--cwd',
    input.workspacePath,
    '--format',
    'json',
    '--json-strict',
    'codex',
    'prompt',
    '-s',
    input.sessionName,
    '--file',
    input.promptPath,
  ]
}

export function buildCancelAcpxCommand(input: AcpxSessionCommandInput): string[] {
  return [
    resolveAcpxCommand(),
    '--cwd',
    input.workspacePath,
    'codex',
    'cancel',
    '-s',
    input.sessionName,
  ]
}
