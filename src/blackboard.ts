import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { resolveBlackboardHistoryDir, resolveBlackboardLatestPath } from './paths.js'

export interface PublishBlackboardSnapshotInput {
  projectRoot: string
  version: number
  content: string
}

export interface PublishedBlackboardSnapshot {
  latestPath: string
  historyPath: string
  content: string
}

export function publishBlackboardSnapshot(
  input: PublishBlackboardSnapshotInput
): PublishedBlackboardSnapshot {
  const latestPath = resolveBlackboardLatestPath(input.projectRoot)
  const historyDir = resolveBlackboardHistoryDir(input.projectRoot)
  const historyPath = path.join(historyDir, `${String(input.version).padStart(4, '0')}.md`)

  mkdirSync(historyDir, { recursive: true })
  atomicWrite(historyPath, input.content)
  atomicWrite(latestPath, input.content)

  return {
    latestPath,
    historyPath,
    content: input.content,
  }
}

export function loadBlackboardSnapshot(projectRoot: string): string | null {
  const latestPath = resolveBlackboardLatestPath(projectRoot)

  try {
    return readFileSync(latestPath, 'utf8')
  } catch {
    return null
  }
}

function atomicWrite(targetPath: string, content: string): void {
  const tempPath = `${targetPath}.tmp-${process.pid}`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, targetPath)
}
