#!/usr/bin/env node

const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 5)) {
  console.error(JSON.stringify({
    error: `Node.js >= 22.5 required (current: ${process.version}). node:sqlite is not available in older versions.`
  }))
  process.exit(1)
}

import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function usage() {
  console.log(`coco skill installer

Usage:
  node scripts/install.mjs [options]

Options:
  --project-root <path>   Install role-routing.json into <path>/.claude/
  --agent-scope <scope>   user | project | none (default: user)
  --force                 Overwrite existing files
  --skip-skill-copy       Do not copy the skill into ~/.claude/skills
  --help                  Show this help
`)
}

function parseArgs(argv) {
  const options = {
    projectRoot: null,
    agentScope: 'user',
    force: false,
    skipSkillCopy: false,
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

    if (token === '--agent-scope') {
      const value = argv[index + 1]
      if (!value || !['user', 'project', 'none'].includes(value)) {
        throw new Error('Expected --agent-scope user|project|none')
      }
      options.agentScope = value
      index += 1
      continue
    }

    if (token === '--force') {
      options.force = true
      continue
    }

    if (token === '--skip-skill-copy') {
      options.skipSkillCopy = true
      continue
    }

    if (token === '--help') {
      usage()
      process.exit(0)
    }

    throw new Error(`Unknown argument: ${token}`)
  }

  if (options.agentScope === 'project' && !options.projectRoot) {
    throw new Error('--agent-scope project requires --project-root')
  }

  return options
}

function ensureDir(dirPath) {
  mkdirSync(dirPath, { recursive: true })
}

function copyPath(sourcePath, destinationPath, force) {
  if (existsSync(destinationPath) && !force) {
    throw new Error(`Refusing to overwrite existing path without --force: ${destinationPath}`)
  }

  ensureDir(path.dirname(destinationPath))
  cpSync(sourcePath, destinationPath, {
    recursive: true,
    force,
  })
}

const options = parseArgs(process.argv.slice(2))
const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const skillDir = path.resolve(scriptDir, '..')
const assetDir = path.join(skillDir, 'assets')
const skillName = path.basename(skillDir)
const claudeHome = path.join(os.homedir(), '.claude')
const repoRoot = path.resolve(skillDir, '..', '..')
const cliPath = path.join(repoRoot, 'dist', 'cli.js')
const installedPaths = []
const warnings = []

// Preflight: verify build artifacts exist before writing anything
if (!existsSync(cliPath)) {
  console.error(JSON.stringify({
    error: `dist/cli.js not found at ${cliPath}. Run 'npm run build' in the repository root first, or run this installer from the repository (not from ~/.claude/skills/).`,
  }))
  process.exit(1)
}

if (!options.skipSkillCopy) {
  const skillDestination = path.join(claudeHome, 'skills', skillName)
  copyPath(skillDir, skillDestination, options.force)
  installedPaths.push({
    type: 'skill',
    path: skillDestination,
  })
}

if (options.agentScope !== 'none') {
  const agentBaseDir = options.agentScope === 'project'
    ? path.join(options.projectRoot, '.claude', 'agents')
    : path.join(claudeHome, 'agents')

  const agentFiles = readdirSync(assetDir)
    .filter(f => f.startsWith('codex-') && f.endsWith('.md'))

  for (const agentFile of agentFiles) {
    const agentDestination = path.join(agentBaseDir, agentFile)
    copyPath(path.join(assetDir, agentFile), agentDestination, options.force)
    installedPaths.push({ type: 'agent', path: agentDestination })
  }
}

const binDir = path.join(claudeHome, 'bin')
ensureDir(binDir)
const ccoWrapper = path.join(binDir, 'cco')

writeFileSync(ccoWrapper, `#!/usr/bin/env bash\nexec node "${cliPath}" "$@"\n`)
chmodSync(ccoWrapper, 0o755)
installedPaths.push({ type: 'cli', path: ccoWrapper })

// Install cco-allow hook for subagent Bash permission auto-approval
const hooksDir = path.join(claudeHome, 'hooks')
ensureDir(hooksDir)
const hookSource = path.join(assetDir, 'cco-allow.sh')
const hookDest = path.join(hooksDir, 'cco-allow.sh')
if (existsSync(hookSource)) {
  copyPath(hookSource, hookDest, options.force)
  chmodSync(hookDest, 0o755)
  installedPaths.push({ type: 'hook', path: hookDest })

  // Register the hook in user-level settings.json if not already present
  const settingsPath = path.join(claudeHome, 'settings.json')
  try {
    const settings = existsSync(settingsPath)
      ? JSON.parse(readFileSync(settingsPath, 'utf8'))
      : {}
    if (!settings.hooks) settings.hooks = {}
    if (!Array.isArray(settings.hooks.PreToolUse)) settings.hooks.PreToolUse = []

    const hookEntry = {
      matcher: 'Bash',
      hooks: [{ type: 'command', command: hookDest }],
    }
    const alreadyRegistered = settings.hooks.PreToolUse.some(
      (entry) => entry.hooks?.some?.((h) => h.command?.includes?.('cco-allow'))
    )
    if (!alreadyRegistered) {
      // Insert at the beginning so cco-allow fires before other Bash hooks
      settings.hooks.PreToolUse.unshift(hookEntry)
      writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n')
      installedPaths.push({ type: 'hook-registration', path: settingsPath })
    }
  } catch (err) {
    warnings.push(`Failed to register hook: ${err.message}`)
  }
}

// Ensure ~/.claude/bin is on PATH via shell profile
const pathExportLine = `export PATH="$HOME/.claude/bin:$PATH"`
const pathComment = '# Added by coco installer'
let shellProfileUpdated = false

for (const profileName of ['.zshrc', '.bashrc', '.bash_profile']) {
  const profilePath = path.join(os.homedir(), profileName)
  if (!existsSync(profilePath)) continue

  const content = readFileSync(profilePath, 'utf8')
  if (content.includes('.claude/bin')) {
    shellProfileUpdated = true
    break
  }

  appendFileSync(profilePath, `\n${pathComment}\n${pathExportLine}\n`)
  installedPaths.push({ type: 'path-setup', path: profilePath })
  shellProfileUpdated = true
  break
}

if (!shellProfileUpdated) {
  // No existing profile found — create .zshrc on macOS, .bashrc elsewhere
  const fallbackProfile = process.platform === 'darwin' ? '.zshrc' : '.bashrc'
  const profilePath = path.join(os.homedir(), fallbackProfile)
  writeFileSync(profilePath, `${pathComment}\n${pathExportLine}\n`)
  installedPaths.push({ type: 'path-setup', path: profilePath })
}

if (options.projectRoot) {
  const roleRoutingDestination = path.join(options.projectRoot, '.claude', 'role-routing.json')
  copyPath(path.join(assetDir, 'role-routing.json'), roleRoutingDestination, options.force)
  installedPaths.push({
    type: 'role-routing',
    path: roleRoutingDestination,
  })

  // Ensure cco Bash permission is in project settings.local.json
  const settingsLocalPath = path.join(options.projectRoot, '.claude', 'settings.local.json')
  const ccoPermission = 'Bash($HOME/.claude/bin/cco:*)'
  try {
    const settingsContent = existsSync(settingsLocalPath)
      ? JSON.parse(readFileSync(settingsLocalPath, 'utf8'))
      : {}
    if (!settingsContent.permissions) settingsContent.permissions = {}
    if (!Array.isArray(settingsContent.permissions.allow)) settingsContent.permissions.allow = []
    if (!settingsContent.permissions.allow.includes(ccoPermission)) {
      settingsContent.permissions.allow.unshift(ccoPermission)
      ensureDir(path.dirname(settingsLocalPath))
      writeFileSync(settingsLocalPath, JSON.stringify(settingsContent, null, 2) + '\n')
      installedPaths.push({ type: 'permission', path: settingsLocalPath })
    }
  } catch (err) {
    warnings.push(`Failed to add permission to settings.local.json: ${err.message}`)
  }

  const snippetPath = path.join(assetDir, 'CLAUDE.md.snippet')
  if (existsSync(snippetPath)) {
    const projectClaudeDir = path.join(options.projectRoot, '.claude')
    ensureDir(projectClaudeDir)
    const claudeMdPath = path.join(projectClaudeDir, 'CLAUDE.md')
    const rawSnippet = readFileSync(snippetPath, 'utf8')
    const beginMarker = '<!-- BEGIN cco-managed -->'
    const endMarker = '<!-- END cco-managed -->'
    const wrappedSnippet = `${beginMarker}\n${rawSnippet.replace(/^\n/, '')}\n${endMarker}`

    if (existsSync(claudeMdPath)) {
      const existing = readFileSync(claudeMdPath, 'utf8')
      const beginIdx = existing.indexOf(beginMarker)
      const endIdx = existing.indexOf(endMarker)

      if (beginIdx !== -1 && endIdx !== -1) {
        if (options.force) {
          const before = existing.slice(0, beginIdx)
          const after = existing.slice(endIdx + endMarker.length)
          writeFileSync(claudeMdPath, before + wrappedSnippet + after)
          installedPaths.push({ type: 'claude-md-snippet', path: claudeMdPath })
        }
      } else if (!existing.includes('## coco')) {
        appendFileSync(claudeMdPath, '\n' + wrappedSnippet + '\n')
        installedPaths.push({ type: 'claude-md-snippet', path: claudeMdPath })
      } else if (options.force) {
        // Legacy: old marker without begin/end, replace from marker to EOF
        const legacyIdx = existing.indexOf('## coco')
        const before = existing.slice(0, legacyIdx)
        writeFileSync(claudeMdPath, before + wrappedSnippet + '\n')
        installedPaths.push({ type: 'claude-md-snippet', path: claudeMdPath })
      }
    } else {
      writeFileSync(claudeMdPath, wrappedSnippet + '\n')
      installedPaths.push({ type: 'claude-md-snippet', path: claudeMdPath })
    }
  }
}

const result = {
  installed: installedPaths,
  mcpSnippet: path.join(assetDir, 'mcp.json'),
  nextSteps: [
    'Run `source ~/.zshrc` (or restart your shell) so `cco` is on PATH.',
    'Merge the mcp.json snippet into the target project .mcp.json if needed.',
    'Restart Claude Code after installing or updating skills and agents.',
  ],
}

// Check for jq dependency
try {
  execSync('command -v jq', { stdio: 'pipe' })
} catch {
  warnings.push(
    'jq is not installed. The cco-allow.sh hook requires jq for auto-approval of cco commands. ' +
    'Without jq, Claude Code will prompt for permission on every cco Bash call. ' +
    'Install: brew install jq (macOS) or apt install jq (Linux).'
  )
}

// Warn about mcp.json placeholder path
warnings.push(
  'If using the optional MCP server, update .mcp.json: replace /ABSOLUTE/PATH/TO/coco with ' + repoRoot
)

if (warnings.length > 0) result.warnings = warnings

console.log(JSON.stringify(result, null, 2))
