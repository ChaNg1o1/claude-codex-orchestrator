import type { TaskArtifacts } from './types.js'

export interface BuildTaskPromptInput {
  taskId: string
  title: string
  instructions: string
  taskType: 'read' | 'write' | 'hybrid'
  workspaceMode: 'shared' | 'isolated'
  workspacePath: string
  blackboardVersion: number
  blackboardContent: string | null
  artifacts: TaskArtifacts
}

export function buildTaskPrompt(input: BuildTaskPromptInput): string {
  const blackboardContent = input.blackboardContent?.trim() || '(empty)'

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
    '',
    'Primary instructions:',
    input.instructions,
    '',
    'Shared blackboard context (read-only):',
    blackboardContent,
    '',
    'Execution rules:',
    '- Stay inside the assigned workspace path.',
    '- Treat the shared blackboard as read-only context.',
    '- You must not orchestrate other tasks or modify shared blackboard content.',
    '- Do not delete unrelated user changes.',
    '- If the task is read-only, do not edit files.',
    '',
    'Output contract:',
    `- Append structured progress events to ${input.artifacts.progressPath} if asked by the runtime wrapper.`,
    `- Write your final structured outcome to ${input.artifacts.resultPath}.`,
    `- Write a concise human summary to ${input.artifacts.summaryPath}.`,
    '- If you change files, summarize the exact edits and verification performed.',
    '- If you fail, explain the blocker, the partial work completed, and the next recommended step.',
  ].join('\n')
}
