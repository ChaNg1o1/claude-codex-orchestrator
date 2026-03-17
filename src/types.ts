export type CodexTaskType = 'read' | 'write' | 'hybrid'

export type WorkspaceMode = 'shared' | 'isolated'

export type TaskStatus =
  | 'queued'
  | 'launching'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancel_requested'
  | 'cancelled'

export interface TaskArtifacts {
  taskDir: string
  requestPath: string
  promptPath: string
  progressPath: string
  paneLogPath: string
  resultPath: string
  patchPath: string
  summaryPath: string
}

export interface TaskRecord {
  taskId: string
  title: string
  instructions: string
  taskType: CodexTaskType
  workspaceMode: WorkspaceMode
  status: TaskStatus
  workspacePath: string
  blackboardVersion: number
  acpxSessionName: string
  tmuxSession: string | null
  tmuxWindow: string | null
  tmuxPane: string | null
  resultSummary: string | null
  resultPayloadPath: string | null
  errorCode: string | null
  errorMessage: string | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  finishedAt: string | null
}

export interface CreateTaskInput {
  taskId: string
  title: string
  instructions: string
  taskType: CodexTaskType
  workspaceMode: WorkspaceMode
  workspacePath: string
  blackboardVersion: number
  acpxSessionName: string
}

export interface FinalizeTaskInput {
  status: Extract<TaskStatus, 'succeeded' | 'failed' | 'cancelled'>
  resultSummary?: string | undefined
  resultPayloadPath?: string | undefined
  errorCode?: string | undefined
  errorMessage?: string | undefined
}

export interface BlackboardState {
  version: number
  latestPath: string | null
  updatedAt: string
}

export type PrepareCommand = string[]

export interface WorkspacePlan {
  workspaceMode: WorkspaceMode
  workspacePath: string
  prepareCommands: PrepareCommand[]
}
