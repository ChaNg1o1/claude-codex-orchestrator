import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { resolveRoleRoutingConfigPath } from './paths.js'
import type { CanonicalRoleKey, ExecutorKind, RoleRoutingConfig } from './types.js'

export function createDefaultRoleRoutingConfig(): RoleRoutingConfig {
  return {
    schemaVersion: 1,
    defaultTeamName: 'default',
    roles: {},
  }
}

export function loadRoleRoutingConfig(projectRoot: string): RoleRoutingConfig {
  const configPath = resolveRoleRoutingConfigPath(projectRoot)
  if (!existsSync(configPath)) {
    return createDefaultRoleRoutingConfig()
  }

  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as Partial<RoleRoutingConfig>
    return {
      schemaVersion: 1,
      defaultTeamName:
        typeof parsed.defaultTeamName === 'string' && parsed.defaultTeamName.trim()
          ? parsed.defaultTeamName.trim()
          : 'default',
      roles: isRecord(parsed.roles) ? parsed.roles : {},
    }
  } catch {
    return createDefaultRoleRoutingConfig()
  }
}

export function saveRoleRoutingConfig(projectRoot: string, config: RoleRoutingConfig): RoleRoutingConfig {
  const normalized: RoleRoutingConfig = {
    schemaVersion: 1,
    defaultTeamName: config.defaultTeamName.trim() || 'default',
    roles: config.roles ?? {},
  }
  const configPath = resolveRoleRoutingConfigPath(projectRoot)
  atomicWrite(configPath, `${JSON.stringify(normalized, null, 2)}\n`)
  return normalized
}

export function upsertRoleRoutingEntry(
  projectRoot: string,
  roleKey: CanonicalRoleKey,
  executor: ExecutorKind
): RoleRoutingConfig {
  const current = loadRoleRoutingConfig(projectRoot)
  return saveRoleRoutingConfig(projectRoot, {
    ...current,
    roles: {
      ...current.roles,
      [roleKey]: {
        executor,
        updatedAt: new Date().toISOString(),
      },
    },
  })
}

export function resolveRoleExecutor(
  config: RoleRoutingConfig,
  roleKey: CanonicalRoleKey
): ExecutorKind | null {
  return config.roles[roleKey]?.executor ?? null
}

function atomicWrite(targetPath: string, content: string): void {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, targetPath)
}

function isRecord(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
