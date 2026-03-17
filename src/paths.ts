import path from 'node:path'

import type { TaskArtifacts } from './types.js'

function resolveProjectRoot(projectRoot: string): string {
  return path.resolve(projectRoot)
}

export function resolveProjectControlDir(projectRoot: string): string {
  return path.join(resolveProjectRoot(projectRoot), '.cco')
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

export function resolveTaskDir(projectRoot: string, taskId: string): string {
  return path.join(resolveProjectControlDir(projectRoot), 'tasks', taskId)
}

export function resolveTaskArtifacts(projectRoot: string, taskId: string): TaskArtifacts {
  const taskDir = resolveTaskDir(projectRoot, taskId)

  return {
    taskDir,
    requestPath: path.join(taskDir, 'request.json'),
    promptPath: path.join(taskDir, 'prompt.md'),
    progressPath: path.join(taskDir, 'progress.ndjson'),
    paneLogPath: path.join(taskDir, 'pane.log'),
    resultPath: path.join(taskDir, 'result.json'),
    patchPath: path.join(taskDir, 'patch.diff'),
    summaryPath: path.join(taskDir, 'summary.md'),
  }
}

export function resolveWorktreeDir(projectRoot: string, taskId: string): string {
  return path.join(resolveProjectControlDir(projectRoot), 'worktrees', `task-${taskId}`)
}
