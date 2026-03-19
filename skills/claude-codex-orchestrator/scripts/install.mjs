#!/usr/bin/env node

import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function usage() {
  console.log(`claude-codex-orchestrator skill installer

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
const installedPaths = []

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
const projectRoot = path.resolve(skillDir, '..', '..')
const cliPath = path.join(projectRoot, 'dist', 'cli.js')
writeFileSync(ccoWrapper, `#!/usr/bin/env bash\nexec node "${cliPath}" "$@"\n`)
chmodSync(ccoWrapper, 0o755)
installedPaths.push({ type: 'cli', path: ccoWrapper })

if (options.projectRoot) {
  const roleRoutingDestination = path.join(options.projectRoot, '.claude', 'role-routing.json')
  copyPath(path.join(assetDir, 'role-routing.json'), roleRoutingDestination, options.force)
  installedPaths.push({
    type: 'role-routing',
    path: roleRoutingDestination,
  })
}

console.log(JSON.stringify({
  installed: installedPaths,
  mcpSnippet: path.join(assetDir, 'mcp.json'),
  nextSteps: [
    'Merge the mcp.json snippet into the target project .mcp.json if needed.',
    'Restart Claude Code after installing or updating skills and agents.',
  ],
}, null, 2))
