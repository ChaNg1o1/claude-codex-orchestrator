import type {
  AgentFacadeMetadata,
  ContextBudgetPolicy,
  SharedContextManifest,
  TaskArtifacts,
} from './types.js'

export interface BuildTaskPromptInput {
  taskId: string
  title: string
  instructions: string
  taskType: 'read' | 'write' | 'hybrid'
  workspaceMode: 'shared' | 'isolated'
  workspacePath: string
  blackboardVersion: number
  sharedContextManifestPath: string | null
  sharedContextManifest: SharedContextManifest | null
  agentFacade?: AgentFacadeMetadata | null | undefined
  artifacts: TaskArtifacts
}

export function buildTaskPrompt(input: BuildTaskPromptInput): string {
  const contextBudget = input.agentFacade?.collaborationContract.contextBudget ?? 'balanced'
  const sourceKind =
    input.agentFacade?.lineage.sourceKind ?? input.agentFacade?.collaborationContract.sourceKind ?? 'direct'
  const isJobWorker = sourceKind === 'job_worker'
  const rosterLimit = contextBudget === 'expanded' ? 10 : contextBudget === 'minimal' ? 4 : 6
  const teammateRegistry = Object.values(input.agentFacade?.teamContext?.teammates ?? {})
    .slice(0, rosterLimit)
    .map((member) => {
      const fragments = [
        member.name,
        member.agentType,
        member.executor ?? member.backendType ?? 'unassigned',
        member.status ?? 'unknown',
      ]
      return `- ${fragments.join(' | ')}`
    })

  const teammateLines = !isJobWorker && input.agentFacade?.teamName && input.agentFacade.name
    ? [
        'Collaboration contract:',
        `- Team: ${input.agentFacade.teamName}`,
        `- Agent: ${input.agentFacade.name}`,
        `- Canonical role: ${input.agentFacade.roleKey ?? 'general'}`,
        `- Executor: ${input.agentFacade.executor ?? 'codex'}`,
        `- Source kind: ${input.agentFacade.lineage.sourceKind}`,
        `- Agent depth: ${input.agentFacade.lineage.depth}`,
        `- Context budget: ${input.agentFacade.collaborationContract.contextBudget}`,
        ...(input.agentFacade.lineage.parentAgentId
          ? [`- Parent agent: ${input.agentFacade.lineage.parentAgentId}`]
          : []),
        ...(input.agentFacade.roleBrief ? [`- Role brief: ${input.agentFacade.roleBrief}`] : []),
        ...(input.agentFacade.teamGoal ? [`- Team goal: ${input.agentFacade.teamGoal}`] : []),
        ...(input.agentFacade.teamContext?.mailboxPath
          ? [`- Mailbox path: ${input.agentFacade.teamContext.mailboxPath}`]
          : []),
        ...(teammateRegistry.length > 0
          ? ['- Active roster snapshot:', ...teammateRegistry]
          : []),
        '',
      ]
    : []

  const sharedContextLines = buildSharedContextLines(
    input.sharedContextManifest,
    input.sharedContextManifestPath,
    contextBudget
  )

  return [
    'You are a Codex worker executing a delegated task for Claude Code.',
    '',
    'Task metadata:',
    `- Task ID: ${input.taskId}`,
    `- Title: ${input.title}`,
    `- Task type: ${input.taskType}`,
    `- Workspace mode: ${input.workspaceMode}`,
    `- Workspace path: ${input.workspacePath}`,
    `- Blackboard version: ${input.blackboardVersion}`,
    ...(isJobWorker
      ? [
          '- Delegation profile: job_worker',
          '- Team metadata is intentionally suppressed for job workers.',
        ]
      : []),
    '',
    ...teammateLines,
    'Primary instructions:',
    input.instructions,
    '',
    'Shared context package (read-only, progressive disclosure):',
    ...sharedContextLines,
    '',
    'Execution rules:',
    '- Stay inside the assigned workspace path.',
    '- Treat the shared context package as read-only context.',
    ...(isJobWorker
      ? [
          '- Team metadata is intentionally suppressed for job workers; do not spend tokens on roster or mailbox inspection.',
          '- Do not use teammate coordination tools unless Claude redispatches you as an interactive subagent.',
        ]
      : [
          '- Prefer TeamContext, MailboxDigest, and the default digest view from TeammateMailbox over opening raw runtime files.',
          '- Read mailbox digests first; request TeammateMailbox mode=full only when the digest indicates you need more detail.',
          '- Use SendMessage only for concise, high-signal coordination.',
        ]),
    '- If your context budget is minimal, do not proactively read raw blackboard snapshots or long logs.',
    '- Do not delete unrelated user changes.',
    '- If the task is read-only, do not edit files.',
    '',
    'Token and context discipline:',
    '- Default to capsule summaries and the handoff summary; escalate only when they are insufficient.',
    '- Open manifest.json first, then only the capsule or reference file you actually need.',
    '- Prefer targeted reads and narrow searches over loading whole files or logs.',
    '- Keep intermediate notes compact so Claude can continue from the handoff without replaying the whole task.',
    '',
    'Thinking and reasoning:',
    '- Use Chinese (simplified) for your internal reasoning and thinking process.',
    '- All code, comments, identifiers, and commit messages must remain in English.',
    '- Final structured output (CCO_RESULT_JSON) must be in English.',
    '',
    'Output contract:',
    `- Append structured progress events to ${input.artifacts.progressPath} if asked by the runtime wrapper.`,
    '- Do not write task artifact files yourself unless the runtime explicitly asks you to do so.',
    `- Return your final structured outcome in your final assistant message, prefixed exactly with CCO_RESULT_JSON: .`,
    `- The runtime will persist the parsed result to ${input.artifacts.resultPath}, normalize it into ${input.artifacts.handoffPath}, and derive ${input.artifacts.summaryPath}.`,
    '- Your final CCO_RESULT_JSON payload must be a single-line compact JSON object with only what Claude needs next: `status`, `summary`, optional `changedFiles`, optional compact `verification`, optional `openQuestions`, optional `followUpSuggestions`, and optional `continuation`.',
    '- Do not wrap the final JSON in code fences or surround it with additional commentary.',
    '- If you record verification, prefer one line per command with pass/fail/not_run instead of pasting raw logs.',
    '- If you change files, summarize the exact edits and verification performed.',
    '- If you fail, explain the blocker, the partial work completed, and the next recommended step.',
  ].join('\n')
}

function buildSharedContextLines(
  manifest: SharedContextManifest | null,
  manifestPath: string | null,
  contextBudget: ContextBudgetPolicy
): string[] {
  if (!manifest) {
    return ['- No shared context manifest is published for this task.']
  }

  const capsuleLines = manifest.capsules.map((capsule) => {
    const capsuleSummary = capsule.summary.length > 0 ? capsule.summary.join(' | ') : 'Open capsule file if needed.'
    return `- ${capsule.title} capsule: ${capsuleSummary} (${capsule.path})`
  })

  const referenceLines =
    contextBudget === 'minimal'
      ? [
          '- Raw references are withheld for minimal-budget workers; open manifest.json and escalate to a specific reference only if capsule summaries are insufficient.',
        ]
      : manifest.references.map(
          (reference) => `- ${reference.title}: ${reference.path} (${reference.note})`
        )

  return [
    `- Manifest: ${manifestPath ?? '(missing)'}`,
    ...capsuleLines,
    ...referenceLines,
  ]
}
