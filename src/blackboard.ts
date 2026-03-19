import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { resolveBlackboardHistoryDir, resolveBlackboardLatestPath } from './paths.js'
import type { BlackboardState } from './types.js'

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
  try {
    atomicWrite(historyPath, input.content)
    atomicWrite(latestPath, input.content)
  } catch (error) {
    rmSync(historyPath, { force: true })
    throw error
  }

  return {
    latestPath,
    historyPath,
    content: input.content,
  }
}

export function loadBlackboardSnapshot(projectRoot: string): string | null {
  return loadBlackboardSnapshotFromPath(resolveBlackboardLatestPath(projectRoot))
}

export function loadBlackboardSnapshotFromPath(snapshotPath: string | null): string | null {
  return loadBlackboardSnapshotFromPaths([snapshotPath])
}

export function loadBlackboardSnapshotForState(
  state: Pick<BlackboardState, 'latestPath'> | null
): string | null {
  return loadBlackboardSnapshotFromPaths([state?.latestPath ?? null])
}

function loadBlackboardSnapshotFromPaths(candidatePaths: Array<string | null>): string | null {
  const seen = new Set<string>()

  for (const candidatePath of candidatePaths) {
    if (!candidatePath || seen.has(candidatePath)) {
      continue
    }

    seen.add(candidatePath)

    try {
      return readFileSync(candidatePath, 'utf8')
    } catch (error) {
      if (isMissingFileError(error)) {
        continue
      }

      throw error
    }
  }

  return null
}

function isMissingFileError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function atomicWrite(targetPath: string, content: string): void {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, targetPath)
}
