import path from 'node:path'

import type { TaskArtifacts } from './types.js'

function resolveProjectRoot(projectRoot: string): string {
  return path.resolve(projectRoot)
}

export function resolveProjectClaudeDir(projectRoot: string): string {
  return path.join(resolveProjectRoot(projectRoot), '.claude')
}

export function resolveProjectControlDir(projectRoot: string): string {
  return path.join(resolveProjectRoot(projectRoot), '.cco')
}

export function resolveRoleRoutingConfigPath(projectRoot: string): string {
  return path.join(resolveProjectClaudeDir(projectRoot), 'role-routing.json')
}

export function resolveStateDbPath(projectRoot: string): string {
  return path.join(resolveProjectControlDir(projectRoot), 'state.sqlite')
}

export function resolveBlackboardDir(projectRoot: string): string {
  return path.join(resolveProjectControlDir(projectRoot), 'blackboard')
}

export function resolveBlackboardHistoryDir(projectRoot: string): string {
  return path.join(resolveBlackboardDir(projectRoot), 'history')
}

export function resolveBlackboardLatestPath(projectRoot: string): string {
  return path.join(resolveBlackboardDir(projectRoot), 'latest.md')
}

export function resolveSharedSkillsDir(projectRoot: string): string {
  return path.join(resolveProjectControlDir(projectRoot), 'skills')
}

export function resolveSharedSkillsCurrentDir(projectRoot: string): string {
  return path.join(resolveSharedSkillsDir(projectRoot), 'current')
}

export function resolveSharedSkillsHistoryDir(projectRoot: string): string {
  return path.join(resolveSharedSkillsDir(projectRoot), 'history')
}

export function resolveSharedSkillsVersionDir(projectRoot: string, version: number): string {
  return path.join(resolveSharedSkillsHistoryDir(projectRoot), String(version).padStart(4, '0'))
}

export function resolveSharedSkillsCurrentManifestPath(projectRoot: string): string {
  return path.join(resolveSharedSkillsCurrentDir(projectRoot), 'manifest.json')
}

export function resolveSharedSkillsVersionManifestPath(projectRoot: string, version: number): string {
  return path.join(resolveSharedSkillsVersionDir(projectRoot, version), 'manifest.json')
}

export function resolveSharedSkillsVersionCapsulePath(
  projectRoot: string,
  version: number,
  capsuleId: string
): string {
  return path.join(resolveSharedSkillsVersionDir(projectRoot, version), 'capsules', `${capsuleId}.md`)
}

export function resolveTaskDir(projectRoot: string, taskId: string): string {
  return path.join(resolveProjectControlDir(projectRoot), 'tasks', taskId)
}

export function resolveTeamRuntimeDir(projectRoot: string, teamName: string): string {
  return path.join(resolveProjectControlDir(projectRoot), 'teams', teamName)
}

export function resolveTeamRuntimeConfigPath(projectRoot: string, teamName: string): string {
  return path.join(resolveTeamRuntimeDir(projectRoot, teamName), 'config.json')
}

export function resolveTeamRuntimeTaskListPath(projectRoot: string, teamName: string): string {
  return path.join(resolveTeamRuntimeDir(projectRoot, teamName), 'task-list.json')
}

export function resolveTeamRuntimeMailboxPath(projectRoot: string, teamName: string): string {
  return path.join(resolveTeamRuntimeDir(projectRoot, teamName), 'mailbox.ndjson')
}

export function resolveTaskArtifacts(projectRoot: string, taskId: string): TaskArtifacts {
  const taskDir = resolveTaskDir(projectRoot, taskId)

  return {
    taskDir,
    requestPath: path.join(taskDir, 'request.json'),
    promptPath: path.join(taskDir, 'prompt.md'),
    preflightPath: path.join(taskDir, 'preflight.json'),
    progressPath: path.join(taskDir, 'progress.ndjson'),
    agentEventsPath: path.join(taskDir, 'agent-events.ndjson'),
    paneLogPath: path.join(taskDir, 'pane.log'),
    statusPath: path.join(taskDir, 'status.json'),
    resultPath: path.join(taskDir, 'result.json'),
    handoffPath: path.join(taskDir, 'handoff.json'),
    patchPath: path.join(taskDir, 'patch.diff'),
    summaryPath: path.join(taskDir, 'summary.md'),
  }
}

export function resolveTaskClosePath(projectRoot: string, taskId: string): string {
  return path.join(resolveTaskDir(projectRoot, taskId), 'close.json')
}

export function resolveWorktreeDir(projectRoot: string, taskId: string): string {
  return path.join(resolveProjectControlDir(projectRoot), 'worktrees', `task-${taskId}`)
}
