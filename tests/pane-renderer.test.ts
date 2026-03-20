import test from 'node:test'
import assert from 'node:assert/strict'

import {
  resolveColorEnabled,
  formatElapsed,
  createPaneRenderer,
  sanitizeForTerminal,
} from '../src/pane-renderer.js'
import type { LineCategory, HeaderInput, CompletionBannerInput } from '../src/pane-renderer.js'

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;]*m/g, '')
}

function hasAnsi(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /\x1b\[/.test(text)
}

// ---------------------------------------------------------------------------
// resolveColorEnabled
// ---------------------------------------------------------------------------

test('resolveColorEnabled returns false when NO_COLOR is set', () => {
  const orig = process.env['NO_COLOR']
  try {
    process.env['NO_COLOR'] = ''
    assert.equal(resolveColorEnabled(), false)
    assert.equal(resolveColorEnabled('always'), false)
  } finally {
    if (orig === undefined) {
      delete process.env['NO_COLOR']
    } else {
      process.env['NO_COLOR'] = orig
    }
  }
})

test('resolveColorEnabled respects CCO_COLOR=never', () => {
  const origNoColor = process.env['NO_COLOR']
  const origCco = process.env['CCO_COLOR']
  try {
    delete process.env['NO_COLOR']
    process.env['CCO_COLOR'] = 'never'
    assert.equal(resolveColorEnabled(), false)
  } finally {
    if (origNoColor === undefined) {
      delete process.env['NO_COLOR']
    } else {
      process.env['NO_COLOR'] = origNoColor
    }
    if (origCco === undefined) {
      delete process.env['CCO_COLOR']
    } else {
      process.env['CCO_COLOR'] = origCco
    }
  }
})

test('resolveColorEnabled respects CCO_COLOR=always', () => {
  const origNoColor = process.env['NO_COLOR']
  const origCco = process.env['CCO_COLOR']
  try {
    delete process.env['NO_COLOR']
    process.env['CCO_COLOR'] = 'always'
    assert.equal(resolveColorEnabled(), true)
  } finally {
    if (origNoColor === undefined) {
      delete process.env['NO_COLOR']
    } else {
      process.env['NO_COLOR'] = origNoColor
    }
    if (origCco === undefined) {
      delete process.env['CCO_COLOR']
    } else {
      process.env['CCO_COLOR'] = origCco
    }
  }
})

test('resolveColorEnabled defaults to true in auto mode', () => {
  const origNoColor = process.env['NO_COLOR']
  const origCco = process.env['CCO_COLOR']
  try {
    delete process.env['NO_COLOR']
    delete process.env['CCO_COLOR']
    assert.equal(resolveColorEnabled(), true)
    assert.equal(resolveColorEnabled('auto'), true)
  } finally {
    if (origNoColor === undefined) {
      delete process.env['NO_COLOR']
    } else {
      process.env['NO_COLOR'] = origNoColor
    }
    if (origCco === undefined) {
      delete process.env['CCO_COLOR']
    } else {
      process.env['CCO_COLOR'] = origCco
    }
  }
})

test('resolveColorEnabled respects explicit mode=never without env', () => {
  const origNoColor = process.env['NO_COLOR']
  const origCco = process.env['CCO_COLOR']
  try {
    delete process.env['NO_COLOR']
    delete process.env['CCO_COLOR']
    assert.equal(resolveColorEnabled('never'), false)
  } finally {
    if (origNoColor === undefined) {
      delete process.env['NO_COLOR']
    } else {
      process.env['NO_COLOR'] = origNoColor
    }
    if (origCco === undefined) {
      delete process.env['CCO_COLOR']
    } else {
      process.env['CCO_COLOR'] = origCco
    }
  }
})

// ---------------------------------------------------------------------------
// formatElapsed
// ---------------------------------------------------------------------------

test('formatElapsed formats 0ms as +0m00s', () => {
  const t = new Date('2026-01-01T00:00:00Z')
  assert.equal(formatElapsed(t, t), '+0m00s')
})

test('formatElapsed formats 137s as +2m17s', () => {
  const start = new Date('2026-01-01T00:00:00Z')
  const now = new Date('2026-01-01T00:02:17Z')
  assert.equal(formatElapsed(start, now), '+2m17s')
})

test('formatElapsed handles large durations', () => {
  const start = new Date('2026-01-01T00:00:00Z')
  const now = new Date('2026-01-01T01:30:45Z')
  assert.equal(formatElapsed(start, now), '+90m45s')
})

test('formatElapsed clamps negative to +0m00s', () => {
  const start = new Date('2026-01-01T00:05:00Z')
  const now = new Date('2026-01-01T00:00:00Z')
  assert.equal(formatElapsed(start, now), '+0m00s')
})

// ---------------------------------------------------------------------------
// renderLine — with color
// ---------------------------------------------------------------------------

test('renderLine adds ANSI codes and prefix for each category', () => {
  const renderer = createPaneRenderer({
    colorEnabled: true,
    startedAt: new Date('2026-01-01T00:00:00Z'),
    now: () => new Date('2026-01-01T00:00:00Z'),
  })

  const categories: Array<{ category: LineCategory; expectedPrefix: string }> = [
    { category: 'phase', expectedPrefix: '' },
    { category: 'tool_start', expectedPrefix: '\u25b6 ' },
    { category: 'tool_done_ok', expectedPrefix: '\u2713 ' },
    { category: 'tool_done_fail', expectedPrefix: '\u2717 ' },
    { category: 'usage', expectedPrefix: '' },
    { category: 'message', expectedPrefix: '' },
    { category: 'thinking', expectedPrefix: '' },
    { category: 'permission', expectedPrefix: '\u26a0 ' },
    { category: 'session', expectedPrefix: '' },
    { category: 'completion_ok', expectedPrefix: '\u2713 ' },
    { category: 'completion_fail', expectedPrefix: '\u2717 ' },
    { category: 'error', expectedPrefix: '' },
    { category: 'raw', expectedPrefix: '' },
  ]

  for (const { category, expectedPrefix } of categories) {
    const result = renderer.renderLine('test content', category)
    const plain = stripAnsi(result)
    assert.ok(hasAnsi(result), `${category} should contain ANSI codes`)
    assert.match(plain, /\[00:00:00 \+0m00s\]/, `${category} should have timestamp`)
    assert.ok(
      plain.includes(`${expectedPrefix}test content`),
      `${category} should contain prefix "${expectedPrefix}" before content, got: ${plain}`,
    )
  }
})

// ---------------------------------------------------------------------------
// renderLine — no color
// ---------------------------------------------------------------------------

test('renderLine without color produces no ANSI codes', () => {
  const renderer = createPaneRenderer({
    colorEnabled: false,
    startedAt: new Date('2026-01-01T00:00:00Z'),
    now: () => new Date('2026-01-01T00:01:30Z'),
  })

  const result = renderer.renderLine('hello world', 'tool_start')
  assert.ok(!hasAnsi(result), 'should not contain ANSI codes')
  assert.match(result, /\[00:01:30 \+1m30s\]/)
  assert.ok(result.includes('\u25b6 hello world'))
})

// ---------------------------------------------------------------------------
// renderHeader
// ---------------------------------------------------------------------------

test('renderHeader produces colored key-value lines', () => {
  const renderer = createPaneRenderer({
    colorEnabled: true,
    startedAt: new Date('2026-01-01T00:00:00Z'),
    now: () => new Date('2026-01-01T00:00:00Z'),
  })

  const input: HeaderInput = {
    taskId: 'task-xyz',
    title: 'Review checkout patch',
    workspaceMode: 'shared',
    taskType: 'read',
    teamName: 'checkout',
    memberName: 'checkout-reviewer',
    roleKey: 'review',
    executor: 'codex',
    teamColor: 'cyan',
    statusPath: '/tmp/.cco/tasks/task-xyz/status.json',
    handoffPath: '/tmp/.cco/tasks/task-xyz/handoff.json',
  }

  const result = renderer.renderHeader(input)
  const plain = stripAnsi(result)

  assert.ok(hasAnsi(result), 'header should have ANSI codes')
  assert.match(plain, /Codex Worker/)
  assert.match(plain, /task-xyz/)
  assert.match(plain, /Review checkout patch/)
  assert.match(plain, /shared/)
  assert.match(plain, /checkout/)
  assert.match(plain, /checkout-reviewer/)
  assert.match(plain, /review/)
  assert.match(plain, /codex/)
})

test('renderHeader omits team row when teamName is null', () => {
  const renderer = createPaneRenderer({
    colorEnabled: false,
    startedAt: new Date('2026-01-01T00:00:00Z'),
    now: () => new Date('2026-01-01T00:00:00Z'),
  })

  const input: HeaderInput = {
    taskId: 'task-solo',
    title: 'Solo task',
    workspaceMode: 'isolated',
    taskType: 'write',
    teamName: null,
    memberName: null,
    roleKey: null,
    executor: 'codex',
    teamColor: null,
    statusPath: '/tmp/status.json',
    handoffPath: '/tmp/handoff.json',
  }

  const result = renderer.renderHeader(input)
  assert.ok(!result.includes('Team'), 'should not include Team row')
  assert.match(result, /codex/)
})

test('renderHeader wraps long titles naturally without truncation', () => {
  const renderer = createPaneRenderer({
    colorEnabled: false,
    startedAt: new Date('2026-01-01T00:00:00Z'),
    now: () => new Date('2026-01-01T00:00:00Z'),
  })

  const longTitle = 'A'.repeat(100)
  const input: HeaderInput = {
    taskId: 'task-long',
    title: longTitle,
    workspaceMode: 'shared',
    taskType: 'read',
    teamName: null,
    memberName: null,
    roleKey: null,
    executor: null,
    teamColor: null,
    statusPath: '/tmp/status.json',
    handoffPath: '/tmp/handoff.json',
  }

  const result = renderer.renderHeader(input)
  // Full title is present (no truncation — terminal handles wrapping)
  assert.ok(result.includes(longTitle), 'should contain the full long title')
})

// ---------------------------------------------------------------------------
// renderPhaseBanner
// ---------------------------------------------------------------------------

test('renderPhaseBanner shows phase label between dashes', () => {
  const renderer = createPaneRenderer({
    colorEnabled: true,
    startedAt: new Date('2026-01-01T00:00:00Z'),
    now: () => new Date('2026-01-01T00:00:00Z'),
  })

  const result = renderer.renderPhaseBanner('running')
  const plain = stripAnsi(result)
  assert.ok(hasAnsi(result), 'should contain ANSI codes')
  assert.match(plain, /-- running --/)
})

test('renderPhaseBanner without color has no ANSI', () => {
  const renderer = createPaneRenderer({
    colorEnabled: false,
    startedAt: new Date('2026-01-01T00:00:00Z'),
    now: () => new Date('2026-01-01T00:00:00Z'),
  })

  const result = renderer.renderPhaseBanner('ensure_session')
  assert.ok(!hasAnsi(result))
  assert.match(result, /ensure_session/)
})

// ---------------------------------------------------------------------------
// renderCompletionBanner
// ---------------------------------------------------------------------------

test('renderCompletionBanner shows success with stats', () => {
  const renderer = createPaneRenderer({
    colorEnabled: true,
    startedAt: new Date('2026-01-01T00:00:00Z'),
    now: () => new Date('2026-01-01T00:00:24Z'),
  })

  const input: CompletionBannerInput = {
    status: 'succeeded',
    summary: 'Printed HelloWorld.',
    tokensUsed: 1000,
    tokensBudget: 8000,
    toolUses: 3,
    elapsedMs: 24000,
  }

  const result = renderer.renderCompletionBanner(input)
  const plain = stripAnsi(result)

  assert.ok(hasAnsi(result), 'should have ANSI codes')
  assert.match(plain, /\u2713/)
  assert.match(plain, /succeeded/)
  assert.match(plain, /Printed HelloWorld\./)
  assert.match(plain, /tokens=1k\/8k/)
  assert.match(plain, /tools=3/)
  assert.match(plain, /elapsed=24s/)
})

test('renderCompletionBanner shows failure', () => {
  const renderer = createPaneRenderer({
    colorEnabled: true,
    startedAt: new Date('2026-01-01T00:00:00Z'),
    now: () => new Date('2026-01-01T00:05:00Z'),
  })

  const input: CompletionBannerInput = {
    status: 'failed',
    summary: 'Session timed out.',
    tokensUsed: null,
    tokensBudget: null,
    toolUses: null,
    elapsedMs: 300000,
  }

  const result = renderer.renderCompletionBanner(input)
  const plain = stripAnsi(result)

  assert.match(plain, /\u2717/)
  assert.match(plain, /failed/)
  assert.match(plain, /Session timed out\./)
  assert.match(plain, /elapsed=300s/)
  // no tokens/tools line
  assert.ok(!plain.includes('tokens='))
})

test('renderCompletionBanner shows cancelled', () => {
  const renderer = createPaneRenderer({
    colorEnabled: false,
    startedAt: new Date('2026-01-01T00:00:00Z'),
    now: () => new Date('2026-01-01T00:00:10Z'),
  })

  const input: CompletionBannerInput = {
    status: 'cancelled',
    summary: 'Task was cancelled.',
    tokensUsed: 500,
    tokensBudget: 8000,
    toolUses: 1,
    elapsedMs: 10000,
  }

  const result = renderer.renderCompletionBanner(input)
  assert.ok(!hasAnsi(result))
  assert.match(result, /cancelled/)
  assert.match(result, /\u2717/)
  assert.match(result, /tokens=500\/8k/)
})

test('renderCompletionBanner omits stats row when all null', () => {
  const renderer = createPaneRenderer({
    colorEnabled: false,
    startedAt: new Date('2026-01-01T00:00:00Z'),
    now: () => new Date('2026-01-01T00:00:00Z'),
  })

  const input: CompletionBannerInput = {
    status: 'succeeded',
    summary: 'Done.',
    tokensUsed: null,
    tokensBudget: null,
    toolUses: null,
    elapsedMs: null,
  }

  const result = renderer.renderCompletionBanner(input)
  assert.ok(!result.includes('tokens='))
  assert.ok(!result.includes('tools='))
  assert.ok(!result.includes('elapsed='))
})

// ---------------------------------------------------------------------------
// sanitizeForTerminal
// ---------------------------------------------------------------------------

test('sanitizeForTerminal strips ANSI color codes', () => {
  const input = '\x1b[31mred text\x1b[0m and \x1b[1;32mbold green\x1b[0m'
  const result = sanitizeForTerminal(input)
  assert.equal(result, 'red text and bold green')
})

test('sanitizeForTerminal strips CSI cursor movement', () => {
  const input = '\x1b[2Amove up\x1b[10Bmove down\x1b[5Cforward\x1b[3Dback'
  const result = sanitizeForTerminal(input)
  assert.equal(result, 'move upmove downforwardback')
})

test('sanitizeForTerminal strips OSC title sequences', () => {
  // OSC terminated with BEL (\x07)
  const input1 = '\x1b]0;window title\x07visible text'
  assert.equal(sanitizeForTerminal(input1), 'visible text')

  // OSC terminated with ST (\x1b\\)
  const input2 = '\x1b]2;another title\x1b\\visible text'
  assert.equal(sanitizeForTerminal(input2), 'visible text')
})

test('sanitizeForTerminal preserves normal text with tabs and newlines', () => {
  const input = 'hello\tworld\nline two\rcarriage return'
  const result = sanitizeForTerminal(input)
  assert.equal(result, 'hello\tworld\nline two\rcarriage return')
})

test('sanitizeForTerminal strips null bytes and other C0 controls', () => {
  // \x00 = null, \x01 = SOH, \x02 = STX, \x07 = BEL, \x08 = BS, \x0b = VT, \x0e = SO, \x7f = DEL
  const input = 'a\x00b\x01c\x02d\x07e\x08f\x0bg\x0eh\x7fi'
  const result = sanitizeForTerminal(input)
  assert.equal(result, 'abcdefghi')
})
