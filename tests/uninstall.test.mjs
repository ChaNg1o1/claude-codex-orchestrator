import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const uninstallScript = path.join(
  root,
  'skills',
  'coco',
  'scripts',
  'uninstall.mjs',
)

const AGENT_FILES = [
  'codex-worker.md',
  'codex-implementer.md',
  'codex-reviewer.md',
  'codex-investigator.md',
]

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create a temp directory whose name starts with the given prefix. */
function makeTmpDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), `cco-uninstall-test-${prefix}-`))
}

/** Scaffold the standard ~/.claude artifact tree inside `homeDir`. */
function scaffoldClaudeHome(homeDir) {
  const claudeDir = path.join(homeDir, '.claude')
  const agentsDir = path.join(claudeDir, 'agents')
  const binDir = path.join(claudeDir, 'bin')
  const hooksDir = path.join(claudeDir, 'hooks')
  const skillDir = path.join(claudeDir, 'skills', 'coco')

  mkdirSync(agentsDir, { recursive: true })
  mkdirSync(binDir, { recursive: true })
  mkdirSync(hooksDir, { recursive: true })
  mkdirSync(skillDir, { recursive: true })

  for (const name of AGENT_FILES) {
    writeFileSync(path.join(agentsDir, name), `# ${name}\n`)
  }
  writeFileSync(path.join(binDir, 'cco'), '#!/bin/sh\necho cco\n')
  writeFileSync(path.join(hooksDir, 'cco-allow.sh'), '#!/bin/sh\nexit 0\n')
  writeFileSync(path.join(skillDir, 'SKILL.md'), '# skill\n')

  return claudeDir
}

/**
 * Run the uninstall script with HOME overridden to `homeDir`.
 * Returns { stdout, result } where result is the parsed JSON summary.
 */
function runUninstall(homeDir, extraArgs = []) {
  const stdout = execFileSync(
    process.execPath,
    [uninstallScript, ...extraArgs],
    {
      env: { ...process.env, HOME: homeDir },
      encoding: 'utf8',
    },
  )
  // The script prints informational lines then a final JSON blob.
  // Extract the last JSON object from stdout.
  const jsonMatch = stdout.match(/\{[\s\S]*\}\s*$/)
  const result = jsonMatch ? JSON.parse(jsonMatch[0]) : null
  return { stdout, result }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('--dry-run lists artifacts without removing', () => {
  const homeDir = makeTmpDir('dryrun')
  try {
    const claudeDir = scaffoldClaudeHome(homeDir)

    const { stdout, result } = runUninstall(homeDir, ['--dry-run'])

    // All files should still exist
    for (const name of AGENT_FILES) {
      assert.ok(
        existsSync(path.join(claudeDir, 'agents', name)),
        `agent file ${name} should still exist after --dry-run`,
      )
    }
    assert.ok(existsSync(path.join(claudeDir, 'bin', 'cco')), 'bin/cco should still exist')
    assert.ok(
      existsSync(path.join(claudeDir, 'hooks', 'cco-allow.sh')),
      'hooks/cco-allow.sh should still exist',
    )
    assert.ok(
      existsSync(path.join(claudeDir, 'skills', 'coco', 'SKILL.md')),
      'skill dir should still exist',
    )

    // stdout should contain dry-run markers
    assert.ok(stdout.includes('[dry-run]'), 'stdout should contain [dry-run] entries')

    // The result should list items in removed (dry-run still marks them as "would remove")
    assert.ok(result.removed.length > 0, 'result.removed should be non-empty in dry-run')
  } finally {
    rmSync(homeDir, { recursive: true, force: true })
  }
})

test('removes agent definition files', () => {
  const homeDir = makeTmpDir('agents')
  try {
    const claudeDir = scaffoldClaudeHome(homeDir)

    // Verify files exist before uninstall
    for (const name of AGENT_FILES) {
      assert.ok(existsSync(path.join(claudeDir, 'agents', name)), `precondition: ${name} exists`)
    }

    const { result } = runUninstall(homeDir)

    // All agent files should be gone
    for (const name of AGENT_FILES) {
      assert.ok(
        !existsSync(path.join(claudeDir, 'agents', name)),
        `agent file ${name} should be deleted`,
      )
    }

    // Result should list them as removed
    for (const name of AGENT_FILES) {
      assert.ok(
        result.removed.includes(`agent:${name}`),
        `result.removed should include agent:${name}`,
      )
    }
  } finally {
    rmSync(homeDir, { recursive: true, force: true })
  }
})

test('cleans hook from settings.json', () => {
  const homeDir = makeTmpDir('settings')
  try {
    const claudeDir = scaffoldClaudeHome(homeDir)

    const settingsPath = path.join(claudeDir, 'settings.json')
    const settings = {
      hooks: {
        PreToolUse: [
          {
            matcher: 'Bash',
            hooks: [{ type: 'command', command: '/path/to/cco-allow.sh' }],
          },
          {
            matcher: 'Write',
            hooks: [{ type: 'command', command: '/path/to/other-hook.sh' }],
          },
        ],
      },
    }
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n')

    const { result } = runUninstall(homeDir)

    // Read back settings.json
    const updated = JSON.parse(readFileSync(settingsPath, 'utf8'))

    // The cco-allow entry should be removed
    assert.equal(
      updated.hooks.PreToolUse.length,
      1,
      'should have exactly one hook entry remaining',
    )
    assert.equal(
      updated.hooks.PreToolUse[0].matcher,
      'Write',
      'the remaining hook should be the non-cco one',
    )
    assert.ok(
      !updated.hooks.PreToolUse[0].hooks.some((h) =>
        h.command?.includes('cco-allow'),
      ),
      'remaining hook should not reference cco-allow',
    )

    // Result should note the removal
    assert.ok(
      result.removed.includes('hook-registration:settings.json'),
      'result should report hook-registration removal',
    )
  } finally {
    rmSync(homeDir, { recursive: true, force: true })
  }
})

test('removes CLAUDE.md managed section', () => {
  const homeDir = makeTmpDir('claudemd')
  const projectDir = makeTmpDir('project')
  try {
    // Scaffold home dir so the script doesn't fail on missing home artifacts
    scaffoldClaudeHome(homeDir)

    // Create project-level .claude/CLAUDE.md with managed section
    const projectClaudeDir = path.join(projectDir, '.claude')
    mkdirSync(projectClaudeDir, { recursive: true })

    const claudeMdPath = path.join(projectClaudeDir, 'CLAUDE.md')
    const content = [
      '# My Project',
      '',
      'Some existing content here.',
      '',
      '<!-- BEGIN cco-managed -->',
      '## coco',
      'This section is managed by cco.',
      '<!-- END cco-managed -->',
      '',
      '## Other Section',
      'This should remain.',
      '',
    ].join('\n')
    writeFileSync(claudeMdPath, content)

    const { result } = runUninstall(homeDir, ['--project-root', projectDir])

    // File should still exist (it had content outside the markers)
    assert.ok(existsSync(claudeMdPath), 'CLAUDE.md should still exist')

    const updated = readFileSync(claudeMdPath, 'utf8')

    // Managed section markers and content should be gone
    assert.ok(
      !updated.includes('<!-- BEGIN cco-managed -->'),
      'BEGIN marker should be removed',
    )
    assert.ok(
      !updated.includes('<!-- END cco-managed -->'),
      'END marker should be removed',
    )
    assert.ok(
      !updated.includes('This section is managed by cco'),
      'managed content should be removed',
    )

    // Surrounding content should be preserved
    assert.ok(
      updated.includes('# My Project'),
      'content before markers should be preserved',
    )
    assert.ok(
      updated.includes('Some existing content here.'),
      'content before markers should be preserved',
    )
    assert.ok(
      updated.includes('## Other Section'),
      'content after markers should be preserved',
    )
    assert.ok(
      updated.includes('This should remain.'),
      'content after markers should be preserved',
    )

    // Result should note snippet removal
    assert.ok(
      result.removed.includes('claude-md-snippet'),
      'result should report claude-md-snippet removal',
    )
  } finally {
    rmSync(homeDir, { recursive: true, force: true })
    rmSync(projectDir, { recursive: true, force: true })
  }
})

test('idempotent — second run does not error', () => {
  const homeDir = makeTmpDir('idempotent')
  try {
    scaffoldClaudeHome(homeDir)

    // First run: removes everything
    const { result: firstResult } = runUninstall(homeDir)
    assert.ok(firstResult.removed.length > 0, 'first run should remove items')

    // Second run: should not throw (exit code 0) and should skip previously removed items
    const { result: secondResult } = runUninstall(homeDir)

    // Agent files should now be in skipped
    for (const name of AGENT_FILES) {
      assert.ok(
        secondResult.skipped.includes(`agent:${name}`),
        `second run should skip agent:${name}`,
      )
    }
    assert.ok(
      secondResult.skipped.includes('cli:cco'),
      'second run should skip cli:cco',
    )
    assert.ok(
      secondResult.skipped.includes('hook:cco-allow.sh'),
      'second run should skip hook:cco-allow.sh',
    )

    // No warnings expected
    assert.equal(secondResult.warnings.length, 0, 'second run should produce no warnings')
  } finally {
    rmSync(homeDir, { recursive: true, force: true })
  }
})
