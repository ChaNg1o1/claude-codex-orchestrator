#!/usr/bin/env node

import {
  existsSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  rmSync,
  renameSync,
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function usage() {
  console.log(`coco uninstaller

Usage:
  node scripts/uninstall.mjs [options]

Options:
  --project-root <path>   Also remove project-level artifacts
  --keep-skill            Keep ~/.claude/skills/coco
  --dry-run               Show what would be removed without doing it
  --help                  Show this help
`)
}

function parseArgs(argv) {
  const options = {
    projectRoot: null,
    keepSkill: false,
    dryRun: false,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]

    if (token === '--project-root') {
      const value = argv[index + 1]
      if (!value) {
        throw new Error('Missing value for --project-root')
      }
      options.projectRoot = path.resolve(value)
      index += 1
      continue
    }

    if (token === '--keep-skill') {
      options.keepSkill = true
      continue
    }

    if (token === '--dry-run') {
      options.dryRun = true
      continue
    }

    if (token === '--help') {
      usage()
      process.exit(0)
    }

    throw new Error(`Unknown argument: ${token}`)
  }

  return options
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const result = { removed: [], skipped: [], warnings: [] }

function atomicWrite(filePath, content) {
  const tmpPath = filePath + '.tmp.' + randomBytes(4).toString('hex')
  writeFileSync(tmpPath, content)
  renameSync(tmpPath, filePath)
}

function removeFile(filePath, label, opts) {
  if (!existsSync(filePath)) {
    result.skipped.push(label || filePath)
    return
  }
  if (opts.dryRun) {
    console.log(`[dry-run] would remove: ${filePath}`)
    result.removed.push(label || filePath)
    return
  }
  unlinkSync(filePath)
  console.log(`removed: ${filePath}`)
  result.removed.push(label || filePath)
}

function removeDir(dirPath, label, opts) {
  if (!existsSync(dirPath)) {
    result.skipped.push(label || dirPath)
    return
  }
  if (opts.dryRun) {
    console.log(`[dry-run] would remove directory: ${dirPath}`)
    result.removed.push(label || dirPath)
    return
  }
  rmSync(dirPath, { recursive: true, force: true })
  console.log(`removed directory: ${dirPath}`)
  result.removed.push(label || dirPath)
}

function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return null
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch (err) {
    result.warnings.push(`Could not parse ${filePath}: ${err.message}`)
    return null
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const options = parseArgs(process.argv.slice(2))
const claudeHome = path.join(homedir(), '.claude')

// ---- 1. Agent markdown files ----

const agentFiles = [
  'codex-worker.md',
  'codex-implementer.md',
  'codex-reviewer.md',
  'codex-investigator.md',
]

for (const agentFile of agentFiles) {
  const agentPath = path.join(claudeHome, 'agents', agentFile)
  removeFile(agentPath, `agent:${agentFile}`, options)
}

// ---- 2. cco CLI wrapper ----

const ccoPath = path.join(claudeHome, 'bin', 'cco')
removeFile(ccoPath, 'cli:cco', options)

// ---- 3. cco-allow.sh hook file ----

const hookPath = path.join(claudeHome, 'hooks', 'cco-allow.sh')
removeFile(hookPath, 'hook:cco-allow.sh', options)

// ---- 4. Skill directory (unless --keep-skill) ----

const skillDir = path.join(claudeHome, 'skills', 'coco')
if (options.keepSkill) {
  result.skipped.push('skill-dir (--keep-skill)')
} else {
  removeDir(skillDir, 'skill-dir', options)
}

// ---- 5. Hook entry in ~/.claude/settings.json ----

const settingsPath = path.join(claudeHome, 'settings.json')
const settings = readJsonSafe(settingsPath)

if (settings) {
  const preToolUse = settings.hooks?.PreToolUse
  if (Array.isArray(preToolUse)) {
    const originalLength = preToolUse.length
    settings.hooks.PreToolUse = preToolUse.filter(
      (entry) => !entry.hooks?.some?.((h) => h.command?.includes?.('cco-allow'))
    )
    if (settings.hooks.PreToolUse.length < originalLength) {
      if (options.dryRun) {
        console.log(`[dry-run] would remove cco-allow hook entry from: ${settingsPath}`)
      } else {
        atomicWrite(settingsPath, JSON.stringify(settings, null, 2) + '\n')
        console.log(`removed cco-allow hook entry from: ${settingsPath}`)
      }
      result.removed.push('hook-registration:settings.json')
    } else {
      result.skipped.push('hook-registration:settings.json (not found)')
    }
  } else {
    result.skipped.push('hook-registration:settings.json (no PreToolUse array)')
  }
} else if (existsSync(settingsPath)) {
  // readJsonSafe already pushed a warning
} else {
  result.skipped.push('hook-registration:settings.json (file missing)')
}

// ---- 6-8. Project-level artifacts (require --project-root) ----

if (options.projectRoot) {
  const projectClaudeDir = path.join(options.projectRoot, '.claude')

  // ---- 6. Permission entry in settings.local.json ----

  const settingsLocalPath = path.join(projectClaudeDir, 'settings.local.json')
  const settingsLocal = readJsonSafe(settingsLocalPath)

  if (settingsLocal) {
    const allowList = settingsLocal.permissions?.allow
    if (Array.isArray(allowList)) {
      const originalLength = allowList.length
      settingsLocal.permissions.allow = allowList.filter(
        (entry) => typeof entry !== 'string' || !entry.includes('cco')
      )
      if (settingsLocal.permissions.allow.length < originalLength) {
        if (options.dryRun) {
          console.log(`[dry-run] would remove cco permission from: ${settingsLocalPath}`)
        } else {
          atomicWrite(settingsLocalPath, JSON.stringify(settingsLocal, null, 2) + '\n')
          console.log(`removed cco permission from: ${settingsLocalPath}`)
        }
        result.removed.push('permission:settings.local.json')
      } else {
        result.skipped.push('permission:settings.local.json (not found)')
      }
    } else {
      result.skipped.push('permission:settings.local.json (no allow array)')
    }
  } else if (existsSync(settingsLocalPath)) {
    // readJsonSafe already pushed a warning
  } else {
    result.skipped.push('permission:settings.local.json (file missing)')
  }

  // ---- 7. CLAUDE.md managed section ----

  const claudeMdPath = path.join(projectClaudeDir, 'CLAUDE.md')
  if (existsSync(claudeMdPath)) {
    try {
      const content = readFileSync(claudeMdPath, 'utf8')
      const beginMarker = '<!-- BEGIN cco-managed -->'
      const endMarker = '<!-- END cco-managed -->'
      const beginIdx = content.indexOf(beginMarker)
      const endIdx = content.indexOf(endMarker)

      if (beginIdx !== -1 && endIdx !== -1) {
        // Remove the managed section and any surrounding blank lines
        const before = content.slice(0, beginIdx).replace(/\n+$/, '')
        const after = content.slice(endIdx + endMarker.length).replace(/^\n+/, '')
        const cleaned = before + (before && after ? '\n' : '') + after

        if (options.dryRun) {
          console.log(`[dry-run] would remove cco-managed section from: ${claudeMdPath}`)
        } else {
          if (cleaned.trim() === '') {
            // File would be empty after removal; delete it
            unlinkSync(claudeMdPath)
            console.log(`removed (now empty): ${claudeMdPath}`)
          } else {
            atomicWrite(claudeMdPath, cleaned.endsWith('\n') ? cleaned : cleaned + '\n')
            console.log(`removed cco-managed section from: ${claudeMdPath}`)
          }
        }
        result.removed.push('claude-md-snippet')
      } else {
        result.skipped.push('claude-md-snippet (markers not found)')
      }
    } catch (err) {
      result.warnings.push(`Could not process ${claudeMdPath}: ${err.message}`)
    }
  } else {
    result.skipped.push('claude-md-snippet (file missing)')
  }

  // ---- 8. role-routing.json ----

  const roleRoutingPath = path.join(projectClaudeDir, 'role-routing.json')
  removeFile(roleRoutingPath, 'role-routing.json', options)
} else {
  result.skipped.push('project-level artifacts (no --project-root)')
}

// ---- 9. PATH export line in shell profile ----

const pathComment = '# Added by coco installer'
const pathExportLine = 'export PATH="$HOME/.claude/bin:$PATH"'
let shellProfileCleaned = false

for (const profileName of ['.zshrc', '.bashrc', '.bash_profile']) {
  const profilePath = path.join(homedir(), profileName)
  if (!existsSync(profilePath)) continue

  try {
    const content = readFileSync(profilePath, 'utf8')
    if (!content.includes('.claude/bin')) continue

    const lines = content.split('\n')
    const filtered = lines.filter((line) => {
      const trimmed = line.trim()
      if (trimmed === pathComment) return false
      if (trimmed === pathExportLine) return false
      // Also handle slight variations where the line includes .claude/bin
      if (trimmed.startsWith('export PATH=') && trimmed.includes('.claude/bin')) return false
      return true
    })

    // Remove trailing blank lines that were left behind
    while (filtered.length > 0 && filtered[filtered.length - 1].trim() === '') {
      filtered.pop()
    }

    const cleaned = filtered.join('\n') + '\n'

    if (cleaned !== content) {
      if (options.dryRun) {
        console.log(`[dry-run] would remove PATH export from: ${profilePath}`)
      } else {
        atomicWrite(profilePath, cleaned)
        console.log(`removed PATH export from: ${profilePath}`)
      }
      result.removed.push(`path-setup:${profileName}`)
      shellProfileCleaned = true
    }
  } catch (err) {
    result.warnings.push(`Could not process ${profilePath}: ${err.message}`)
  }
}

if (!shellProfileCleaned) {
  result.skipped.push('path-setup (not found in shell profiles)')
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

console.log(JSON.stringify(result, null, 2))
process.exit(0)
