import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import {
  resolveBlackboardLatestPath,
  resolveSharedSkillsCurrentDir,
  resolveSharedSkillsCurrentManifestPath,
  resolveSharedSkillsVersionDir,
} from './paths.js'
import type {
  SharedContextCapsuleManifest,
  SharedContextManifest,
  SharedContextReferenceManifest,
} from './types.js'

const MAX_SUMMARY_ITEMS = 8
const MAX_CONSTRAINT_ITEMS = 8
const MAX_REFERENCE_ITEMS = 12
const MAX_ITEM_LENGTH = 160
const CONSTRAINT_PATTERN =
  /\b(?:do not|don't|must not|never|avoid|keep|only|read-only|readonly|required|should not|cannot|can't)\b/i
const PATH_TOKEN_PATTERN =
  /(?:~\/|\/)[^\s`'"]+|(?:\.[/\\]|[A-Za-z0-9_-]+\/)[A-Za-z0-9_./-]+|[A-Za-z0-9._-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|yaml|yml|toml|sql|sh|diff|txt|py|rb|go|rs|java|kt|swift|lock)/g
const WORKFLOW_ITEMS = [
  'Open manifest.json first, then only the capsule or raw artifact you actually need.',
  'Prefer narrow commands such as rg, sed -n, git status --short, and git diff --stat.',
  'Keep verification notes compact; do not paste full logs when a one-line result is enough.',
  'Write a continuation-ready outcome so Claude can continue without re-reading the whole workspace.',
]

export interface PublishSharedContextArtifactsInput {
  projectRoot: string
  version: number
  content: string
  historyPath: string | null
}

export interface PublishedSharedContextArtifacts {
  currentDir: string
  versionDir: string
  manifestPath: string
  manifest: SharedContextManifest
}

export function publishSharedContextArtifacts(
  input: PublishSharedContextArtifactsInput
): PublishedSharedContextArtifacts {
  const currentDir = resolveSharedSkillsCurrentDir(input.projectRoot)
  const versionDir = resolveSharedSkillsVersionDir(input.projectRoot, input.version)
  const latestBlackboardPath = resolveBlackboardLatestPath(input.projectRoot)
  const capsuleContent = buildCapsuleContent(input.content)
  const currentCapsulesDir = path.join(currentDir, 'capsules')
  const versionCapsulesDir = path.join(versionDir, 'capsules')

  mkdirSync(currentCapsulesDir, { recursive: true })
  mkdirSync(versionCapsulesDir, { recursive: true })

  for (const [capsuleId, markdown] of Object.entries(capsuleContent.files)) {
    atomicWrite(path.join(currentCapsulesDir, `${capsuleId}.md`), markdown)
    atomicWrite(path.join(versionCapsulesDir, `${capsuleId}.md`), markdown)
  }

  const currentManifest = buildManifest({
    version: input.version,
    latestBlackboardPath,
    historyBlackboardPath: input.historyPath,
    capsuleContent,
    capsulesDir: currentCapsulesDir,
  })
  const versionManifest = buildManifest({
    version: input.version,
    latestBlackboardPath,
    historyBlackboardPath: input.historyPath,
    capsuleContent,
    capsulesDir: versionCapsulesDir,
  })

  atomicWrite(resolveSharedSkillsCurrentManifestPath(input.projectRoot), `${JSON.stringify(currentManifest, null, 2)}\n`)
  atomicWrite(path.join(versionDir, 'manifest.json'), `${JSON.stringify(versionManifest, null, 2)}\n`)

  return {
    currentDir,
    versionDir,
    manifestPath: resolveSharedSkillsCurrentManifestPath(input.projectRoot),
    manifest: currentManifest,
  }
}

export function loadSharedContextManifest(projectRoot: string): SharedContextManifest | null {
  const manifestPath = resolveSharedSkillsCurrentManifestPath(projectRoot)

  try {
    return JSON.parse(readFileSync(manifestPath, 'utf8')) as SharedContextManifest
  } catch {
    return null
  }
}

function buildManifest(input: {
  version: number
  latestBlackboardPath: string
  historyBlackboardPath: string | null
  capsuleContent: ReturnType<typeof buildCapsuleContent>
  capsulesDir: string
}): SharedContextManifest {
  const capsules: SharedContextCapsuleManifest[] = [
    buildCapsuleManifest('summary', 'Summary', input.capsuleContent.summaryItems, input.capsulesDir),
    buildCapsuleManifest('constraints', 'Constraints', input.capsuleContent.constraintItems, input.capsulesDir),
    buildCapsuleManifest('references', 'References', input.capsuleContent.referenceItems, input.capsulesDir),
    buildCapsuleManifest('workflow', 'Workflow', input.capsuleContent.workflowItems, input.capsulesDir),
  ]

  const references: SharedContextReferenceManifest[] = [
    {
      id: 'blackboard_latest',
      title: 'Latest blackboard snapshot',
      path: input.latestBlackboardPath,
      note: 'Use only when a capsule is insufficient.',
    },
  ]

  if (input.historyBlackboardPath) {
    references.push({
      id: 'blackboard_history',
      title: 'Versioned blackboard snapshot',
      path: input.historyBlackboardPath,
      note: 'Pinned version for auditability and replay.',
    })
  }

  return {
    schemaVersion: 1,
    kind: 'cco-shared-context',
    version: input.version,
    generatedAt: new Date().toISOString(),
    source: {
      latestBlackboardPath: input.latestBlackboardPath,
      historyBlackboardPath: input.historyBlackboardPath,
    },
    retrievalPolicy: [
      'Start with manifest.json, then open only the capsule or raw snapshot you need.',
      'Treat capsule summaries as default context; escalate to raw blackboard only when necessary.',
      'Prefer targeted file reads and narrow searches over loading large files or logs.',
    ],
    capsules,
    references,
  }
}

function buildCapsuleManifest(
  id: string,
  title: string,
  items: string[],
  capsulesDir: string
): SharedContextCapsuleManifest {
  return {
    id,
    title,
    path: path.join(capsulesDir, `${id}.md`),
    summary: items.slice(0, 3),
    itemCount: items.length,
  }
}

function buildCapsuleContent(content: string): {
  summaryItems: string[]
  constraintItems: string[]
  referenceItems: string[]
  workflowItems: string[]
  files: Record<string, string>
} {
  const summaryItems = collectMeaningfulItems(content).slice(0, MAX_SUMMARY_ITEMS)
  const constraintItems = summaryItems.filter((item) => CONSTRAINT_PATTERN.test(item)).slice(0, MAX_CONSTRAINT_ITEMS)
  const referenceItems = collectReferenceItems(content).slice(0, MAX_REFERENCE_ITEMS)

  return {
    summaryItems: summaryItems.length > 0 ? summaryItems : ['No shared context summary is available yet.'],
    constraintItems:
      constraintItems.length > 0
        ? constraintItems
        : ['No explicit shared constraints were detected in the published context.'],
    referenceItems:
      referenceItems.length > 0
        ? referenceItems
        : ['No explicit file or artifact references were detected in the published context.'],
    workflowItems: WORKFLOW_ITEMS,
    files: {
      summary: renderCapsule('Summary', summaryItems, 'High-signal facts that should usually be enough for task start-up.'),
      constraints: renderCapsule(
        'Constraints',
        constraintItems,
        'Guardrails and non-goals that should survive across delegations.'
      ),
      references: renderCapsule(
        'References',
        referenceItems,
        'Paths and artifacts worth opening only when the task truly needs deeper context.'
      ),
      workflow: renderCapsule(
        'Workflow',
        WORKFLOW_ITEMS,
        'Progressive-disclosure working rules that keep worker context, output, and verification compact.'
      ),
    },
  }
}

function renderCapsule(title: string, items: string[], description: string): string {
  const lines = items.length > 0 ? items : ['No entries captured.']

  return [`# ${title}`, '', description, '', ...lines.map((item) => `- ${item}`), ''].join('\n')
}

function collectMeaningfulItems(content: string): string[] {
  const items: string[] = []
  const seen = new Set<string>()

  for (const rawLine of content.split(/\r?\n/)) {
    const normalized = normalizeItem(rawLine)
    if (!normalized || seen.has(normalized)) {
      continue
    }
    seen.add(normalized)
    items.push(normalized)
  }

  return items
}

function collectReferenceItems(content: string): string[] {
  const references: string[] = []
  const seen = new Set<string>()

  for (const match of content.matchAll(PATH_TOKEN_PATTERN)) {
    const token = truncateItem(match[0]?.trim() ?? '')
    if (!token || seen.has(token)) {
      continue
    }
    seen.add(token)
    references.push(token)
  }

  return references
}

function normalizeItem(line: string): string | null {
  const normalized = truncateItem(
    line
      .trim()
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+\.\s+/, '')
      .replace(/^#+\s+/, '')
      .replace(/^>\s+/, '')
      .replace(/\s+/g, ' ')
  )

  if (!normalized || normalized === '```') {
    return null
  }

  return normalized
}

function truncateItem(value: string): string {
  if (!value) {
    return ''
  }

  if (value.length <= MAX_ITEM_LENGTH) {
    return value
  }

  return `${value.slice(0, MAX_ITEM_LENGTH - 1)}…`
}

function atomicWrite(targetPath: string, content: string): void {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, targetPath)
}
