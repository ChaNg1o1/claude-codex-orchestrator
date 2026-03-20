// ---------------------------------------------------------------------------
// pane-renderer.ts — ANSI styling for tmux pane output (zero dependencies)
//
// Designed for narrow panes (~30% screen width, 35-50 cols).
// No box drawing — plain text with colors only.
// ---------------------------------------------------------------------------

/**
 * Strip C0/C1 control characters and ANSI escape sequences,
 * preserving printable content and basic whitespace (space, tab, newline).
 */
export function sanitizeForTerminal(text: string): string {
  let cleaned = text
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')       // CSI sequences
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '') // OSC sequences
    .replace(/\x1b[^[\]]/g, '')                     // Other ESC sequences
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '') // C0 controls except \t \n \r
  return cleaned
}

export type LineCategory =
  | 'phase'
  | 'tool_start'
  | 'tool_done_ok'
  | 'tool_done_fail'
  | 'usage'
  | 'message'
  | 'thinking'
  | 'permission'
  | 'session'
  | 'completion_ok'
  | 'completion_fail'
  | 'error'
  | 'raw'

export type ColorMode = 'auto' | 'always' | 'never'

// ---------------------------------------------------------------------------
// ANSI escape sequences
// ---------------------------------------------------------------------------

interface AnsiPalette {
  reset: string
  bold: string
  dim: string
  italic: string
  cyan: string
  boldCyan: string
  dimCyan: string
  yellow: string
  green: string
  boldGreen: string
  red: string
  boldRed: string
  magenta: string
}

const ANSI: AnsiPalette = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  cyan: '\x1b[36m',
  boldCyan: '\x1b[1;36m',
  dimCyan: '\x1b[2;36m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  boldGreen: '\x1b[1;32m',
  red: '\x1b[31m',
  boldRed: '\x1b[1;31m',
  magenta: '\x1b[35m',
}

const NOOP_PALETTE: AnsiPalette = {
  reset: '',
  bold: '',
  dim: '',
  italic: '',
  cyan: '',
  boldCyan: '',
  dimCyan: '',
  yellow: '',
  green: '',
  boldGreen: '',
  red: '',
  boldRed: '',
  magenta: '',
}

// ---------------------------------------------------------------------------
// Color resolution
// ---------------------------------------------------------------------------

export function resolveColorEnabled(mode?: ColorMode): boolean {
  if (typeof process !== 'undefined' && process.env) {
    if ('NO_COLOR' in process.env) {
      return false
    }
    const ccoColor = process.env['CCO_COLOR']
    if (ccoColor === 'never') {
      return false
    }
    if (ccoColor === 'always') {
      return true
    }
  }
  if (mode === 'never') {
    return false
  }
  if (mode === 'always') {
    return true
  }
  // Default to true: pane-renderer output goes to tmux panes which are always PTYs.
  // Direct terminal usage should set CCO_COLOR=never or NO_COLOR.
  return true
}

// ---------------------------------------------------------------------------
// Elapsed time formatting
// ---------------------------------------------------------------------------

export function formatElapsed(startedAt: Date, now: Date): string {
  const diffMs = Math.max(0, now.getTime() - startedAt.getTime())
  const totalSeconds = Math.floor(diffMs / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  const m = String(minutes)
  const s = String(seconds).padStart(2, '0')
  return `+${m}m${s}s`
}

// ---------------------------------------------------------------------------
// Style mapping per category
// ---------------------------------------------------------------------------

interface CategoryStyle {
  prefix: string
  colorKey: keyof AnsiPalette
}

const CATEGORY_STYLES: Record<LineCategory, CategoryStyle> = {
  phase: { prefix: '', colorKey: 'boldCyan' },
  tool_start: { prefix: '\u25b6 ', colorKey: 'yellow' },       // ▶
  tool_done_ok: { prefix: '\u2713 ', colorKey: 'green' },      // ✓
  tool_done_fail: { prefix: '\u2717 ', colorKey: 'red' },      // ✗
  usage: { prefix: '', colorKey: 'dim' },
  message: { prefix: '', colorKey: 'reset' },
  thinking: { prefix: '', colorKey: 'dim' },
  permission: { prefix: '\u26a0 ', colorKey: 'boldRed' },      // ⚠
  session: { prefix: '', colorKey: 'dimCyan' },
  completion_ok: { prefix: '\u2713 ', colorKey: 'boldGreen' },  // ✓
  completion_fail: { prefix: '\u2717 ', colorKey: 'boldRed' },  // ✗
  error: { prefix: '', colorKey: 'boldRed' },
  raw: { prefix: '', colorKey: 'dim' },
}

// ---------------------------------------------------------------------------
// Header input / completion banner input
// ---------------------------------------------------------------------------

export interface HeaderInput {
  taskId: string
  title: string
  workspaceMode: string
  taskType: string
  teamName: string | null
  memberName: string | null
  roleKey: string | null
  executor: string | null
}

export interface CompletionBannerInput {
  status: 'succeeded' | 'failed' | 'cancelled'
  summary: string
  tokensUsed: number | null
  tokensBudget: number | null
  toolUses: number | null
  elapsedMs: number | null
}

// ---------------------------------------------------------------------------
// PaneRenderer interface & factory
// ---------------------------------------------------------------------------

export interface PaneRendererOptions {
  colorEnabled: boolean
  startedAt: Date
  now: () => Date
}

export interface PaneRenderer {
  renderHeader(input: HeaderInput): string
  renderLine(plainLine: string, category: LineCategory): string
  renderPhaseBanner(phase: string): string
  renderCompletionBanner(input: CompletionBannerInput): string
}

export function createPaneRenderer(options: PaneRendererOptions): PaneRenderer {
  const c = options.colorEnabled ? ANSI : NOOP_PALETTE
  const { startedAt } = options

  function timestamp(): string {
    const now = options.now()
    const time = now.toISOString().slice(11, 19)
    const elapsed = formatElapsed(startedAt, now)
    return `${c.dim}[${time} ${elapsed}]${c.reset}`
  }

  function kv(key: string, value: string): string {
    return `${c.dim}${key}:${c.reset} ${value}`
  }

  function renderHeader(input: HeaderInput): string {
    const lines: string[] = []
    lines.push(`${c.boldCyan}Codex Worker${c.reset}`)
    lines.push(kv('Task', input.taskId))
    lines.push(kv('Title', sanitizeForTerminal(input.title)))
    lines.push(kv('Mode', `${input.workspaceMode} ${input.taskType}`))

    if (input.teamName && input.memberName) {
      lines.push(kv('Team', `${input.teamName} > ${input.memberName}`))
    }
    if (input.roleKey || input.executor) {
      const parts = [input.roleKey, input.executor].filter(Boolean).join(' ')
      lines.push(kv('Role', parts))
    }
    lines.push('')
    return lines.join('\n') + '\n'
  }

  function renderLine(plainLine: string, category: LineCategory): string {
    const ts = timestamp()
    const style = CATEGORY_STYLES[category]
    const color = c[style.colorKey]
    const prefix = style.prefix
    return `${ts} ${color}${prefix}${sanitizeForTerminal(plainLine)}${c.reset}\n`
  }

  function renderPhaseBanner(phase: string): string {
    return `${c.boldCyan}-- ${sanitizeForTerminal(phase)} --${c.reset}\n`
  }

  function renderCompletionBanner(input: CompletionBannerInput): string {
    const isOk = input.status === 'succeeded'
    const icon = isOk ? '\u2713' : '\u2717'
    const statusColor = isOk ? c.boldGreen : c.boldRed

    const lines: string[] = []
    lines.push(`${statusColor}${icon} ${input.status}${c.reset}`)
    lines.push(`${c.dim}${sanitizeForTerminal(input.summary)}${c.reset}`)

    const statParts: string[] = []
    if (input.tokensUsed !== null && input.tokensBudget !== null) {
      const k = (n: number) => n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
      statParts.push(`tokens=${k(input.tokensUsed)}/${k(input.tokensBudget)}`)
    }
    if (input.toolUses !== null) {
      statParts.push(`tools=${input.toolUses}`)
    }
    if (input.elapsedMs !== null) {
      const secs = Math.floor(input.elapsedMs / 1000)
      statParts.push(`elapsed=${secs}s`)
    }
    if (statParts.length > 0) {
      lines.push(`${c.dim}${statParts.join(' ')}${c.reset}`)
    }

    return lines.join('\n') + '\n'
  }

  return {
    renderHeader,
    renderLine,
    renderPhaseBanner,
    renderCompletionBanner,
  }
}
