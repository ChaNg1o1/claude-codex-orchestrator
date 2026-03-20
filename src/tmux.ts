import { createHash } from 'node:crypto'

import type { PrepareCommand } from './types.js'

export type TmuxLaunchMode = 'window' | 'split' | 'none'
export type TmuxSplitDirection = 'right' | 'below'

export interface TmuxLaunchPlan {
  mode: TmuxLaunchMode
  sessionName: string
  windowName: string
  ensureSessionCommand: PrepareCommand | null
  launchCommand: PrepareCommand
  capturePaneMetadataCommand: PrepareCommand | null
}

export interface PlanTmuxTaskLaunchInput {
  projectRoot: string
  taskId: string
  title?: string
  workerCommand: string
  mode?: TmuxLaunchMode
  splitTargetPane?: string
  splitDirection?: TmuxSplitDirection
  splitPercent?: number
}

export interface TmuxPaneMetadata {
  sessionName: string
  windowName: string
  paneId: string
}

export function deriveProjectTmuxSessionName(projectRoot: string): string {
  const hash = createHash('sha1').update(projectRoot).digest('hex').slice(0, 10)
  return `cco-${hash}`
}

export function deriveTaskWindowName(taskId: string, title?: string): string {
  if (!title) {
    return taskId
  }

  const suffix = title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((part) => part.slice(0, 5))
    .join('-')

  return suffix ? `${taskId}-${suffix}` : taskId
}

export function planTmuxTaskLaunch(input: PlanTmuxTaskLaunchInput): TmuxLaunchPlan {
  if (input.mode === 'none') {
    return {
      mode: 'none',
      sessionName: '(none)',
      windowName: '(none)',
      ensureSessionCommand: null,
      launchCommand: ['sh', '-c', input.workerCommand],
      capturePaneMetadataCommand: null,
    }
  }

  if (input.mode === 'split') {
    if (!input.splitTargetPane) {
      throw new Error('splitTargetPane is required when launch mode is split')
    }

    const splitFlag = input.splitDirection === 'below' ? null : '-h'
    const sizeArgs: string[] =
      input.splitPercent != null ? ['-l', `${input.splitPercent}%`] : []

    return {
      mode: 'split',
      sessionName: '(current)',
      windowName: deriveTaskWindowName(input.taskId, input.title),
      ensureSessionCommand: null,
      launchCommand: [
        'tmux',
        'split-window',
        '-d',
        '-P',
        '-F',
        '#{session_name}\t#{window_name}\t#{pane_id}',
        '-t',
        input.splitTargetPane,
        ...(splitFlag ? [splitFlag] : []),
        ...sizeArgs,
        input.workerCommand,
      ],
      capturePaneMetadataCommand: null,
    }
  }

  const sessionName = deriveProjectTmuxSessionName(input.projectRoot)
  const windowName = deriveTaskWindowName(input.taskId, input.title)
  const target = `${sessionName}:${windowName}`

  return {
    mode: 'window',
    sessionName,
    windowName,
    ensureSessionCommand: ['tmux', 'new-session', '-d', '-s', sessionName],
    launchCommand: [
      'tmux',
      'new-window',
      '-d',
      '-t',
      sessionName,
      '-n',
      windowName,
      input.workerCommand,
    ],
    capturePaneMetadataCommand: [
      'tmux',
      'display-message',
      '-p',
      '-t',
      target,
      '#{session_name}\t#{window_name}\t#{pane_id}',
    ],
  }
}

export function parseTmuxPaneMetadata(raw: string): TmuxPaneMetadata {
  const [sessionName, windowName, paneId] = raw.trim().split('\t')

  if (!sessionName || !windowName || !paneId) {
    throw new Error(`Invalid tmux pane metadata: ${raw}`)
  }

  return {
    sessionName,
    windowName,
    paneId,
  }
}
