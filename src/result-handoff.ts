import type {
  AgentFacadeMetadata,
  TaskArtifacts,
  TaskCollaborationRecord,
  TaskContinuationRecord,
  TaskHandoffArtifact,
  TaskParentNotification,
  TaskRecord,
  TaskResultPayload,
  TaskVerificationRecord,
  TaskVerificationStatus,
} from './types.js'

const VERIFICATION_STATUSES = new Set<TaskVerificationStatus>(['passed', 'failed', 'not_run'])
const TERMINAL_STATUSES = new Set<TaskResultPayload['status']>(['succeeded', 'failed', 'cancelled'])

export function normalizeTaskResultPayload(
  raw: unknown,
  fallback: TaskResultPayload
): TaskResultPayload {
  if (!isRecord(raw)) {
    return {
      ...fallback,
      changedFiles: [],
      verification: [],
      openQuestions: [],
      followUpSuggestions: [],
      continuation: buildContinuation(raw, fallback),
    }
  }

  const status =
    typeof raw.status === 'string' && TERMINAL_STATUSES.has(raw.status as TaskResultPayload['status'])
      ? (raw.status as TaskResultPayload['status'])
      : fallback.status
  const summary =
    typeof raw.summary === 'string' && raw.summary.trim() ? raw.summary.trim() : fallback.summary
  const errorCode = typeof raw.errorCode === 'string' && raw.errorCode.trim() ? raw.errorCode.trim() : fallback.errorCode
  const errorMessage =
    typeof raw.errorMessage === 'string' && raw.errorMessage.trim()
      ? raw.errorMessage.trim()
      : fallback.errorMessage

  return {
    status,
    summary,
    ...(errorCode ? { errorCode } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    changedFiles: normalizeStringList(raw.changedFiles),
    verification: normalizeVerificationList(raw.verification),
    openQuestions: normalizeStringList(raw.openQuestions),
    followUpSuggestions: normalizeStringList(raw.followUpSuggestions),
    continuation: buildContinuation(raw.continuation, fallback),
  }
}

export function buildTaskHandoffArtifact(input: {
  task: TaskRecord
  artifacts: TaskArtifacts
  result: TaskResultPayload
  detectedChangedFiles: string[]
  sharedContextManifestPath: string | null
  patchAvailable: boolean
  metadata?: AgentFacadeMetadata | null | undefined
  generatedAt?: string | undefined
}): TaskHandoffArtifact {
  const changedFiles = uniqueStrings([
    ...(input.result.changedFiles ?? []),
    ...input.detectedChangedFiles,
  ])
  const followUpSuggestions = uniqueStrings(input.result.followUpSuggestions ?? [])
  const openQuestions = uniqueStrings(input.result.openQuestions ?? [])

  const continuation = normalizeContinuationRecord(
    input.result.continuation,
    buildFallbackContinuation({
      result: input.result,
      changedFiles,
      artifacts: input.artifacts,
      sharedContextManifestPath: input.sharedContextManifestPath,
      patchAvailable: input.patchAvailable,
      metadata: input.metadata ?? null,
    })
  )
  const collaboration = buildCollaborationRecord({
    metadata: input.metadata ?? null,
    task: input.task,
    artifacts: input.artifacts,
    result: input.result,
    continuation,
    changedFiles,
    openQuestions,
    followUpSuggestions,
  })

  return {
    schemaVersion: 1,
    kind: 'cco-task-handoff',
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    task: {
      taskId: input.task.taskId,
      title: input.task.title,
      taskType: input.task.taskType,
      workspaceMode: input.task.workspaceMode,
      workspacePath: input.task.workspacePath,
      blackboardVersion: input.task.blackboardVersion,
    },
    outcome: {
      status: input.result.status,
      summary: input.result.summary,
      errorCode: input.result.errorCode ?? null,
      errorMessage: input.result.errorMessage ?? null,
    },
    changes: {
      changedFiles,
      patchPath: input.patchAvailable ? input.artifacts.patchPath : null,
    },
    verification: normalizeVerificationList(input.result.verification),
    openQuestions,
    followUpSuggestions,
    continuation,
    collaboration,
    context: {
      sharedContextManifestPath: input.sharedContextManifestPath,
      resultPath: input.artifacts.resultPath,
      summaryPath: input.artifacts.summaryPath,
      progressPath: input.artifacts.progressPath,
      agentEventsPath: input.artifacts.agentEventsPath,
      paneLogPath: input.artifacts.paneLogPath,
      statusPath: input.artifacts.statusPath,
      handoffPath: input.artifacts.handoffPath,
    },
  }
}

function buildContinuation(raw: unknown, fallback: TaskResultPayload): Partial<TaskContinuationRecord> {
  if (!isRecord(raw)) {
    return {
      summary: fallback.summary,
      recommendedNextPrompt: null,
      contextPaths: [],
    }
  }

  return {
    summary:
      typeof raw.summary === 'string' && raw.summary.trim() ? raw.summary.trim() : fallback.summary,
    recommendedNextPrompt:
      typeof raw.recommendedNextPrompt === 'string' && raw.recommendedNextPrompt.trim()
        ? raw.recommendedNextPrompt.trim()
        : null,
    contextPaths: normalizeStringList(raw.contextPaths),
  }
}

function normalizeContinuationRecord(
  partial: Partial<TaskContinuationRecord> | undefined,
  fallback: TaskContinuationRecord
): TaskContinuationRecord {
  const summary =
    typeof partial?.summary === 'string' && partial.summary.trim()
      ? partial.summary.trim()
      : fallback.summary
  const recommendedNextPrompt =
    typeof partial?.recommendedNextPrompt === 'string' && partial.recommendedNextPrompt.trim()
      ? partial.recommendedNextPrompt.trim()
      : fallback.recommendedNextPrompt
  const contextPaths = uniqueStrings([...(partial?.contextPaths ?? []), ...fallback.contextPaths])

  return {
    summary,
    recommendedNextPrompt,
    contextPaths,
  }
}

function buildFallbackContinuation(input: {
  result: TaskResultPayload
  changedFiles: string[]
  artifacts: TaskArtifacts
  sharedContextManifestPath: string | null
  patchAvailable: boolean
  metadata: AgentFacadeMetadata | null
}): TaskContinuationRecord {
  const contextBudget = input.metadata?.collaborationContract.contextBudget ?? 'balanced'

  if (input.metadata?.lineage.sourceKind === 'job_worker') {
    const contextPaths = uniqueStrings([
      input.artifacts.handoffPath,
      input.patchAvailable ? input.artifacts.patchPath : null,
    ]).slice(0, 2)

    if (input.result.status === 'succeeded') {
      return {
        summary: compactSentence(input.result.summary),
        recommendedNextPrompt:
          `Open ${input.artifacts.handoffPath} only if you need this result before dispatching the next narrow job worker.`,
        contextPaths,
      }
    }

    return {
      summary: compactSentence(input.result.summary),
      recommendedNextPrompt:
        `Open ${input.artifacts.handoffPath} and ${input.artifacts.resultPath}. Fix the blocker before dispatching the next narrow job worker.`,
      contextPaths,
    }
  }

  const maxContextPaths =
    contextBudget === 'minimal' ? 2 : contextBudget === 'expanded' ? 4 : 3
  const contextPaths = uniqueStrings(buildInteractiveContinuationPaths(input)).slice(0, maxContextPaths)

  if (input.result.status === 'succeeded') {
    const reviewTarget =
      input.changedFiles.length > 0 ? input.changedFiles.slice(0, 3).join(', ') : 'the task handoff'
    return {
      summary: compactSentence(input.result.summary),
      recommendedNextPrompt:
        `Continue from ${input.artifacts.handoffPath}. Review ${reviewTarget} only if the summary is insufficient, then dispatch a narrower follow-up task.`,
      contextPaths,
    }
  }

  if (input.result.status === 'cancelled') {
    return {
      summary: compactSentence(input.result.summary),
      recommendedNextPrompt:
        `Open ${input.artifacts.handoffPath} and ${input.artifacts.paneLogPath}, then decide whether to resume or redispatch the task with the same shared-context version.`,
      contextPaths,
    }
  }

  return {
    summary: compactSentence(input.result.summary),
    recommendedNextPrompt:
      `Open ${input.artifacts.handoffPath}, ${input.artifacts.paneLogPath}, and ${input.artifacts.resultPath}. Fix the blocker before redispatching a narrower task.`,
    contextPaths,
  }
}

function buildInteractiveContinuationPaths(input: {
  result: TaskResultPayload
  artifacts: TaskArtifacts
  sharedContextManifestPath: string | null
  patchAvailable: boolean
}): Array<string | null> {
  if (input.result.status === 'succeeded') {
    return [
      input.sharedContextManifestPath,
      input.artifacts.handoffPath,
      input.artifacts.summaryPath,
      input.patchAvailable ? input.artifacts.patchPath : null,
    ]
  }

  if (input.result.status === 'cancelled') {
    return [
      input.sharedContextManifestPath,
      input.artifacts.handoffPath,
      input.artifacts.paneLogPath,
      input.artifacts.summaryPath,
    ]
  }

  return [
    input.sharedContextManifestPath,
    input.artifacts.handoffPath,
    input.artifacts.paneLogPath,
    input.artifacts.resultPath,
  ]
}

function buildCollaborationRecord(input: {
  metadata: AgentFacadeMetadata | null
  task: TaskRecord
  artifacts: TaskArtifacts
  result: TaskResultPayload
  continuation: TaskContinuationRecord
  changedFiles: string[]
  openQuestions: string[]
  followUpSuggestions: string[]
}): TaskCollaborationRecord {
  const metadata = input.metadata
  const resumeHint = buildResumeHint(metadata, input.result.status)
  const parentNotification = buildParentNotification({
    metadata,
    task: input.task,
    artifacts: input.artifacts,
    result: input.result,
    continuation: input.continuation,
    changedFiles: input.changedFiles,
    openQuestions: input.openQuestions,
    followUpSuggestions: input.followUpSuggestions,
    resumeHint,
  })

  return {
    sourceKind: metadata?.lineage.sourceKind ?? null,
    contextBudget: metadata?.collaborationContract.contextBudget ?? null,
    parentAgentId: metadata?.lineage.parentAgentId ?? null,
    rootAgentId: metadata?.lineage.rootAgentId ?? null,
    depth: metadata ? metadata.lineage.depth : null,
    parentNotification,
    resumeHint,
  }
}

function buildParentNotification(input: {
  metadata: AgentFacadeMetadata | null
  task: TaskRecord
  artifacts: TaskArtifacts
  result: TaskResultPayload
  continuation: TaskContinuationRecord
  changedFiles: string[]
  openQuestions: string[]
  followUpSuggestions: string[]
  resumeHint: TaskCollaborationRecord['resumeHint']
}): TaskParentNotification | null {
  const parentAgentId = input.metadata?.lineage.parentAgentId
  if (!parentAgentId || input.metadata?.lineage.sourceKind !== 'subagent') {
    return null
  }

  const roleLabel = input.metadata.roleKey ?? input.metadata.lineage.roleName ?? input.metadata.agentType

  return {
    recipientAgentId: parentAgentId,
    taskId: input.task.taskId,
    handoffPath: input.artifacts.handoffPath,
    status: input.result.status,
    summary: `${roleLabel} ${input.result.status}: ${compactSentence(input.result.summary)}`,
    changedFiles: input.changedFiles,
    openQuestions: input.openQuestions,
    followUpSuggestions: input.followUpSuggestions,
    continuationSummary: input.continuation.summary,
    recommendedNextPrompt: input.continuation.recommendedNextPrompt,
    resumeHint: input.resumeHint,
  }
}

function buildResumeHint(
  metadata: AgentFacadeMetadata | null,
  status: TaskResultPayload['status']
): TaskCollaborationRecord['resumeHint'] {
  if (metadata?.lineage.sourceKind === 'job_worker') {
    return {
      resumable: status !== 'succeeded',
      nextAction:
        status === 'succeeded'
          ? 'Inspect the compact handoff only if you need this batch result before dispatching the next narrow job worker.'
          : 'Inspect the compact handoff, fix the blocker, then redispatch the next narrow job worker.',
    }
  }

  if (metadata?.lineage.parentAgentId) {
    return {
      resumable: status !== 'succeeded',
      nextAction:
        status === 'succeeded'
          ? 'Inspect the compact handoff and continue orchestration from the parent agent.'
          : 'Inspect the compact handoff, then decide whether to resume or redispatch the delegated agent from the parent agent.',
    }
  }

  return {
    resumable: status !== 'succeeded',
    nextAction:
      status === 'succeeded'
        ? 'Continue orchestration from the compact handoff.'
        : 'Inspect the compact handoff, then decide whether to resume or redispatch this delegated agent.',
  }
}

function compactSentence(value: string): string {
  const normalized = value.trim().replace(/\s+/g, ' ')
  return normalized.length <= 220 ? normalized : `${normalized.slice(0, 217)}...`
}

function normalizeVerificationList(raw: unknown): TaskVerificationRecord[] {
  if (!Array.isArray(raw)) {
    return []
  }

  const records: TaskVerificationRecord[] = []

  for (const entry of raw) {
    if (!isRecord(entry)) {
      continue
    }

    const command = typeof entry.command === 'string' ? entry.command.trim() : ''
    const status =
      typeof entry.status === 'string' && VERIFICATION_STATUSES.has(entry.status as TaskVerificationStatus)
        ? (entry.status as TaskVerificationStatus)
        : null

    if (!command || !status) {
      continue
    }

    const details =
      typeof entry.details === 'string' && entry.details.trim() ? entry.details.trim() : undefined

    records.push({
      command,
      status,
      ...(details ? { details } : {}),
    })
  }

  return records
}

function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return []
  }

  return uniqueStrings(
    raw
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter(Boolean)
  )
}

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  const results: string[] = []
  const seen = new Set<string>()

  for (const value of values) {
    if (!value) {
      continue
    }

    const normalized = value.trim()
    if (!normalized || seen.has(normalized)) {
      continue
    }

    seen.add(normalized)
    results.push(normalized)
  }

  return results
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
