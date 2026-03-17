export interface AcpxSessionCommandInput {
  workspacePath: string
  sessionName: string
}

export interface AcpxPromptCommandInput extends AcpxSessionCommandInput {
  promptPath: string
}

export function resolveAcpxCommand(): string {
  return process.env.CCO_ACPX_BIN?.trim() || 'acpx'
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
