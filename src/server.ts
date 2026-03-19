import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'

import {
  buildAgentTitle,
  createAgentFacadeMetadata,
  DEFAULT_AGENT_TYPE,
  inferTaskTypeFromAgentInput,
  readAgentFacadeMetadata,
  readAgentLifecycleEvents,
} from './agent-facade.js'
import { resolveTaskArtifacts, resolveTaskClosePath } from './paths.js'
import { loadRoleRoutingConfig, resolveRoleExecutor } from './role-routing.js'
import { CodexOrchestratorService, type DispatchTaskInput, type PublishedSharedContext } from './service.js'
import {
  appendTeamMailboxEvent,
  buildTeamMailboxDigest,
  loadTeamRuntimeSnapshot,
  recordManagedTeammateRoute,
  readTeamMailboxEvents,
} from './team-runtime.js'
import type {
  CanonicalRoleKey,
  ContextBudgetPolicy,
  ExecutorKind,
  TaskHandoffArtifact,
  TaskRecord,
  TeamMailboxEvent,
  TeamRuntimeMember,
  TeamTaskListItem,
} from './types.js'

interface ServiceLike {
  dispatchTask(input: DispatchTaskInput): Promise<unknown>
  getTask(projectRoot: string, taskId: string): TaskRecord | null
  getTaskHandoff(projectRoot: string, taskId: string): TaskHandoffArtifact | null
  listTasks(projectRoot: string): TaskRecord[]
  publishSharedContext(projectRoot: string, content: string): Promise<PublishedSharedContext>
  getSharedContext(projectRoot: string): Promise<{
    state: unknown
    content: string | null
    manifestPath: string | null
    manifest: unknown
  }>
  cancelTask(projectRoot: string, taskId: string): Promise<TaskRecord>
  listTmuxTargets(projectRoot: string): unknown[]
  reconcileTask(projectRoot: string, taskId: string): Promise<TaskRecord>
}

interface ToolDefinition<T> {
  name: string
  description: string
  inputSchema: z.ZodType<T>
  inputSchemaJson: Tool['inputSchema']
  handler: (input: T) => Promise<unknown>
}

type TaskArtifactsShape = ReturnType<typeof resolveTaskArtifacts>
type ResolvedAgentTask = {
  task: TaskRecord
  artifacts: TaskArtifactsShape
  metadata: NonNullable<ReturnType<typeof readAgentFacadeMetadata>>
}

interface AgentCloseRecord {
  schemaVersion: 1
  kind: 'cco-agent-close'
  agentId: string
  taskId: string
  requestedAt: string
  requestReason: string | null
  shutdownRequestId: string | null
}

const dispatchSchema = z.object({
  projectRoot: z.string().refine((value) => value.startsWith('/'), {
    message: 'projectRoot must be an absolute path',
  }),
  title: z.string().min(1),
  instructions: z.string().min(1),
  taskType: z.enum(['read', 'write', 'hybrid']),
  allowSharedWriteFallback: z.boolean().default(false),
  wait: z.boolean().default(false),
  timeoutMs: z.number().int().positive().optional(),
})

const projectTaskSchema = z.object({
  projectRoot: z.string().refine((value) => value.startsWith('/'), {
    message: 'projectRoot must be an absolute path',
  }),
  taskId: z.string().min(1),
})

const projectRootSchema = z.object({
  projectRoot: z.string().refine((value) => value.startsWith('/'), {
    message: 'projectRoot must be an absolute path',
  }),
})

const publishSharedContextSchema = z.object({
  projectRoot: z.string().refine((value) => value.startsWith('/'), {
    message: 'projectRoot must be an absolute path',
  }),
  content: z.string(),
})

const agentToolSchema = z.object({
  prompt: z.string().min(1),
  subagent_type: z.string().min(1).optional(),
  source_kind: z.enum(['direct', 'subagent', 'team_member', 'job_worker']).optional(),
  context_budget: z.enum(['minimal', 'balanced', 'expanded']).optional(),
  description: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  resume: z.string().min(1).optional(),
  run_in_background: z.boolean().optional(),
  name: z.string().min(1).optional(),
  team_name: z.string().min(1).optional(),
  role_key: z.enum(['implement', 'review', 'verify', 'investigate', 'synthesize', 'general']).optional(),
  executor: z.enum(['claude', 'codex', 'human']).optional(),
  team_goal: z.string().min(1).optional(),
  role_brief: z.string().min(1).optional(),
  color: z.string().min(1).optional(),
  mode: z.enum(['default', 'plan']).optional(),
  isolation: z.string().min(1).optional(),
  cwd: z.string().optional(),
  projectRoot: z.string().optional(),
  task_type: z.enum(['read', 'write', 'hybrid']).optional(),
  allow_shared_write_fallback: z.boolean().optional(),
  timeout_ms: z.number().int().positive().optional(),
}).superRefine((value, context) => {
  const root = value.cwd ?? value.projectRoot
  if (!root) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cwd'],
      message: 'cwd or projectRoot must be an absolute path',
    })
    return
  }

  if (!root.startsWith('/')) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: value.cwd ? ['cwd'] : ['projectRoot'],
      message: 'cwd/projectRoot must be an absolute path',
    })
  }

  if (value.team_name && !value.name) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['name'],
      message: 'name is required when team_name is provided',
    })
  }

})

const agentLookupSchema = z.object({
  agentId: z.string().min(1),
  cwd: z.string().optional(),
  projectRoot: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
}).superRefine((value, context) => {
  const root = value.cwd ?? value.projectRoot
  if (!root) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cwd'],
      message: 'cwd or projectRoot must be an absolute path',
    })
    return
  }

  if (!root.startsWith('/')) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: value.cwd ? ['cwd'] : ['projectRoot'],
      message: 'cwd/projectRoot must be an absolute path',
    })
  }
})

const agentCloseSchema = z.object({
  agentId: z.string().min(1),
  cwd: z.string().optional(),
  projectRoot: z.string().optional(),
  reason: z.string().min(1).optional(),
}).superRefine((value, context) => {
  const root = value.cwd ?? value.projectRoot
  if (!root) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cwd'],
      message: 'cwd or projectRoot must be an absolute path',
    })
    return
  }

  if (!root.startsWith('/')) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: value.cwd ? ['cwd'] : ['projectRoot'],
      message: 'cwd/projectRoot must be an absolute path',
    })
  }
})

const teamContextSchema = z.object({
  team_name: z.string().min(1),
  context_budget: z.enum(['minimal', 'balanced', 'expanded']).optional(),
  cwd: z.string().optional(),
  projectRoot: z.string().optional(),
}).superRefine((value, context) => {
  const root = value.cwd ?? value.projectRoot
  if (!root) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cwd'],
      message: 'cwd or projectRoot must be an absolute path',
    })
    return
  }

  if (!root.startsWith('/')) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: value.cwd ? ['cwd'] : ['projectRoot'],
      message: 'cwd/projectRoot must be an absolute path',
    })
  }
})

const teammateMailboxSchema = teamContextSchema.extend({
  agent_name: z.string().min(1).optional(),
  since: z.string().min(1).optional(),
  limit: z.number().int().positive().max(200).optional(),
  task_id: z.string().min(1).optional(),
  role_key: z.enum(['implement', 'review', 'verify', 'investigate', 'synthesize', 'general']).optional(),
  mode: z.enum(['full', 'digest']).optional(),
})

const mailboxDigestSchema = teamContextSchema.extend({
  agent_name: z.string().min(1).optional(),
  since: z.string().min(1).optional(),
  limit: z.number().int().positive().max(200).optional(),
  task_id: z.string().min(1).optional(),
  role_key: z.enum(['implement', 'review', 'verify', 'investigate', 'synthesize', 'general']).optional(),
})

const sendMessageSchema = teamContextSchema.extend({
  from: z.string().min(1),
  type: z.enum([
    'message',
    'broadcast',
    'shutdown_request',
    'shutdown_response',
  ]),
  recipient: z.string().min(1).optional(),
  content: z.string().min(1).optional(),
  summary: z.string().min(1).optional(),
  request_id: z.string().min(1).optional(),
  approve: z.boolean().optional(),
  task_id: z.string().min(1).optional(),
  role_key: z.enum(['implement', 'review', 'verify', 'investigate', 'synthesize', 'general']).optional(),
  executor: z.enum(['claude', 'codex', 'human']).optional(),
}).superRefine((value, context) => {
  if (value.type === 'message') {
    if (!value.recipient) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['recipient'],
        message: 'recipient is required for direct messages',
      })
    }
    if (!value.content) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['content'],
        message: 'content is required for direct messages',
      })
    }
    if (!value.summary) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['summary'],
        message: 'summary is required for direct messages',
      })
    }
  }

  if (value.type === 'broadcast') {
    if (!value.content) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['content'],
        message: 'content is required for broadcasts',
      })
    }
    if (!value.summary) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['summary'],
        message: 'summary is required for broadcasts',
      })
    }
  }

  if (value.type === 'shutdown_request' && !value.recipient) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['recipient'],
      message: 'recipient is required for shutdown requests',
    })
  }

  if (value.type === 'shutdown_response') {
    if (!value.request_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['request_id'],
        message: 'request_id is required for shutdown responses',
      })
    }
    if (typeof value.approve !== 'boolean') {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['approve'],
        message: 'approve is required for shutdown responses',
      })
    }
  }
})

export class ClaudeCodexOrchestratorServer {
  private readonly server: Server
  private readonly tools = new Map<string, ToolDefinition<any>>()

  constructor(private readonly service: ServiceLike = new CodexOrchestratorService()) {
    this.server = new Server(
      { name: 'claude-codex-orchestrator', version: '0.1.0' },
      { capabilities: { tools: { listChanged: true } } }
    )

    this.registerTools()
    this.registerHandlers()
  }

  listTools(): Tool[] {
    return Array.from(this.tools.values()).map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchemaJson,
    }))
  }

  async callTool(name: string, args: unknown): Promise<string> {
    const tool = this.tools.get(name)
    if (!tool) {
      throw new Error(`Unknown tool: ${name}`)
    }

    const parsed = tool.inputSchema.safeParse(args)
    if (!parsed.success) {
      const message = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ')
      throw new Error(message)
    }

    const result = await tool.handler(parsed.data)
    return JSON.stringify(result, null, 2)
  }

  async startStdio(): Promise<void> {
    await this.server.connect(new StdioServerTransport())
  }

  private registerTools(): void {
    this.registerTool({
      name: 'dispatch_codex_task',
      description:
        'Dispatch a Codex worker task for a target project root, optionally waiting for completion.',
      inputSchema: dispatchSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: [
          'projectRoot',
          'title',
          'instructions',
          'taskType',
          'allowSharedWriteFallback',
          'wait',
        ],
        properties: {
          projectRoot: { type: 'string' },
          title: { type: 'string' },
          instructions: { type: 'string' },
          taskType: { type: 'string', enum: ['read', 'write', 'hybrid'] },
          allowSharedWriteFallback: { type: 'boolean' },
          wait: { type: 'boolean' },
          timeoutMs: { type: 'number' },
        },
      },
      handler: (input) => this.service.dispatchTask(input),
    })

    this.registerTool({
      name: 'Agent',
      description:
        'Native-like compatibility facade for launching a Codex-backed subagent with Claude-style input and output shapes.',
      inputSchema: agentToolSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['prompt'],
        properties: {
          prompt: { type: 'string' },
          subagent_type: { type: 'string' },
          source_kind: { type: 'string', enum: ['direct', 'subagent', 'team_member', 'job_worker'] },
          context_budget: { type: 'string', enum: ['minimal', 'balanced', 'expanded'] },
          description: { type: 'string' },
          model: { type: 'string' },
          resume: { type: 'string' },
          run_in_background: { type: 'boolean' },
          name: { type: 'string' },
          team_name: { type: 'string' },
          role_key: {
            type: 'string',
            enum: ['implement', 'review', 'verify', 'investigate', 'synthesize', 'general'],
          },
          executor: { type: 'string', enum: ['claude', 'codex', 'human'] },
          team_goal: { type: 'string' },
          role_brief: { type: 'string' },
          color: { type: 'string' },
          mode: { type: 'string', enum: ['default', 'plan'] },
          isolation: { type: 'string' },
          cwd: { type: 'string' },
          projectRoot: { type: 'string' },
          task_type: { type: 'string', enum: ['read', 'write', 'hybrid'] },
          allow_shared_write_fallback: { type: 'boolean' },
          timeout_ms: { type: 'number' },
        },
      },
      handler: async (input) => this.handleAgentTool(input),
    })

    this.registerTool({
      name: 'AgentStatus',
      description: 'Read the current synthetic Claude-like subagent state for one Codex-backed agent.',
      inputSchema: agentLookupSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['agentId'],
        properties: {
          agentId: { type: 'string' },
          cwd: { type: 'string' },
          projectRoot: { type: 'string' },
          timeoutMs: { type: 'number' },
        },
      },
      handler: async (input) => this.handleAgentStatus(input),
    })

    this.registerTool({
      name: 'AgentClose',
      description: 'Persist an explicit close request for one delegated agent and request cooperative shutdown when needed.',
      inputSchema: agentCloseSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['agentId'],
        properties: {
          agentId: { type: 'string' },
          cwd: { type: 'string' },
          projectRoot: { type: 'string' },
          reason: { type: 'string' },
        },
      },
      handler: async (input) => this.handleAgentClose(input),
    })

    this.registerTool({
      name: 'AgentWait',
      description: 'Wait for a Codex-backed agent to reach a terminal state and return a native-like completion payload.',
      inputSchema: agentLookupSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['agentId'],
        properties: {
          agentId: { type: 'string' },
          cwd: { type: 'string' },
          projectRoot: { type: 'string' },
          timeoutMs: { type: 'number' },
        },
      },
      handler: async (input) => this.handleAgentWait(input),
    })

    this.registerTool({
      name: 'AgentResult',
      description: 'Read the normalized handoff/result payload for one Codex-backed agent.',
      inputSchema: agentLookupSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['agentId'],
        properties: {
          agentId: { type: 'string' },
          cwd: { type: 'string' },
          projectRoot: { type: 'string' },
          timeoutMs: { type: 'number' },
        },
      },
      handler: async (input) => this.handleAgentResult(input),
    })

    this.registerTool({
      name: 'AgentEvents',
      description: 'Read synthetic task_started/task_progress/task_notification events for one Codex-backed agent.',
      inputSchema: agentLookupSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['agentId'],
        properties: {
          agentId: { type: 'string' },
          cwd: { type: 'string' },
          projectRoot: { type: 'string' },
          timeoutMs: { type: 'number' },
        },
      },
      handler: async (input) => this.handleAgentEvents(input),
    })

    this.registerTool({
      name: 'TeamContext',
      description: 'Read the live Claude-like team context, member registry, and task list for a team.',
      inputSchema: teamContextSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['team_name'],
        properties: {
          team_name: { type: 'string' },
          context_budget: { type: 'string', enum: ['minimal', 'balanced', 'expanded'] },
          cwd: { type: 'string' },
          projectRoot: { type: 'string' },
        },
      },
      handler: async (input) => this.handleTeamContext(input),
    })

    this.registerTool({
      name: 'TeammateMailbox',
      description: 'Read the digest-first team mailbox view for one teammate or for the whole team; pass mode=full only when you need raw messages.',
      inputSchema: teammateMailboxSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['team_name'],
        properties: {
          team_name: { type: 'string' },
          cwd: { type: 'string' },
          projectRoot: { type: 'string' },
          agent_name: { type: 'string' },
          since: { type: 'string' },
          limit: { type: 'number' },
          task_id: { type: 'string' },
          role_key: {
            type: 'string',
            enum: ['implement', 'review', 'verify', 'investigate', 'synthesize', 'general'],
          },
          mode: { type: 'string', enum: ['full', 'digest'] },
        },
      },
      handler: async (input) => this.handleTeammateMailbox(input),
    })

    this.registerTool({
      name: 'MailboxDigest',
      description: 'Read the compact digest-first mailbox summary for a team or teammate.',
      inputSchema: mailboxDigestSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['team_name'],
        properties: {
          team_name: { type: 'string' },
          cwd: { type: 'string' },
          projectRoot: { type: 'string' },
          agent_name: { type: 'string' },
          since: { type: 'string' },
          limit: { type: 'number' },
          task_id: { type: 'string' },
          role_key: {
            type: 'string',
            enum: ['implement', 'review', 'verify', 'investigate', 'synthesize', 'general'],
          },
        },
      },
      handler: async (input) => this.handleMailboxDigest(input),
    })

    this.registerTool({
      name: 'SendMessage',
      description: 'Send a direct message, broadcast, or shutdown response inside a Claude-like team mailbox.',
      inputSchema: sendMessageSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['team_name', 'from', 'type'],
        properties: {
          team_name: { type: 'string' },
          cwd: { type: 'string' },
          projectRoot: { type: 'string' },
          from: { type: 'string' },
          type: {
            type: 'string',
            enum: ['message', 'broadcast', 'shutdown_request', 'shutdown_response'],
          },
          recipient: { type: 'string' },
          content: { type: 'string' },
          summary: { type: 'string' },
          request_id: { type: 'string' },
          approve: { type: 'boolean' },
          task_id: { type: 'string' },
          role_key: {
            type: 'string',
            enum: ['implement', 'review', 'verify', 'investigate', 'synthesize', 'general'],
          },
          executor: { type: 'string', enum: ['claude', 'codex', 'human'] },
        },
      },
      handler: async (input) => this.handleSendMessage(input),
    })

    this.registerTool({
      name: 'get_codex_task',
      description: 'Get the current persisted state for one Codex task.',
      inputSchema: projectTaskSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['projectRoot', 'taskId'],
        properties: {
          projectRoot: { type: 'string' },
          taskId: { type: 'string' },
        },
      },
      handler: async (input) => this.service.getTask(input.projectRoot, input.taskId),
    })

    this.registerTool({
      name: 'get_codex_task_handoff',
      description: 'Read the normalized continuation-ready handoff artifact for one Codex task.',
      inputSchema: projectTaskSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['projectRoot', 'taskId'],
        properties: {
          projectRoot: { type: 'string' },
          taskId: { type: 'string' },
        },
      },
      handler: async (input) => this.service.getTaskHandoff(input.projectRoot, input.taskId),
    })

    this.registerTool({
      name: 'list_codex_tasks',
      description: 'List all persisted Codex tasks for a project root.',
      inputSchema: projectRootSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['projectRoot'],
        properties: {
          projectRoot: { type: 'string' },
        },
      },
      handler: async (input) => this.service.listTasks(input.projectRoot),
    })

    this.registerTool({
      name: 'publish_shared_context',
      description: 'Publish a new read-only shared blackboard snapshot for future workers.',
      inputSchema: publishSharedContextSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['projectRoot', 'content'],
        properties: {
          projectRoot: { type: 'string' },
          content: { type: 'string' },
        },
      },
      handler: (input) => this.service.publishSharedContext(input.projectRoot, input.content),
    })

    this.registerTool({
      name: 'get_shared_context',
      description: 'Read the current shared blackboard snapshot and metadata.',
      inputSchema: projectRootSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['projectRoot'],
        properties: {
          projectRoot: { type: 'string' },
        },
      },
      handler: (input) => this.service.getSharedContext(input.projectRoot),
    })

    this.registerTool({
      name: 'cancel_codex_task',
      description: 'Request cooperative cancellation for a running Codex task.',
      inputSchema: projectTaskSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['projectRoot', 'taskId'],
        properties: {
          projectRoot: { type: 'string' },
          taskId: { type: 'string' },
        },
      },
      handler: (input) => this.service.cancelTask(input.projectRoot, input.taskId),
    })

    this.registerTool({
      name: 'list_tmux_targets',
      description: 'List live tmux targets tracked for a project root.',
      inputSchema: projectRootSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['projectRoot'],
        properties: {
          projectRoot: { type: 'string' },
        },
      },
      handler: async (input) => this.service.listTmuxTargets(input.projectRoot),
    })

    this.registerTool({
      name: 'reconcile_codex_task',
      description: 'Reconcile a non-terminal task from persisted artifacts and tmux liveness.',
      inputSchema: projectTaskSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['projectRoot', 'taskId'],
        properties: {
          projectRoot: { type: 'string' },
          taskId: { type: 'string' },
        },
      },
      handler: (input) => this.service.reconcileTask(input.projectRoot, input.taskId),
    })
  }

  private registerHandlers(): void {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: this.listTools(),
    }))

    this.server.setRequestHandler(
      CallToolRequestSchema,
      async (request): Promise<CallToolResult> => {
        try {
          const text = await this.callTool(request.params.name, request.params.arguments)
          return {
            content: [{ type: 'text', text }],
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return {
            isError: true,
            content: [{ type: 'text', text: message }],
          }
        }
      }
    )
  }

  private async handleAgentTool(input: z.infer<typeof agentToolSchema>): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const runInBackground = input.run_in_background ?? true
    const timeoutMs = input.timeout_ms ?? 30_000

    if (input.resume) {
      const resolved = this.findAgentTask(projectRoot, input.resume)
      if (!resolved) {
        throw new Error(`No delegated agent found for agentId ${input.resume}`)
      }

      if (this.isTerminalTaskStatus(resolved.task.status)) {
        const handoff = this.service.getTaskHandoff(projectRoot, resolved.task.taskId)
        if (handoff) {
          return this.buildAgentCompletedPayload(
            resolved.metadata,
            resolved.task,
            resolved.artifacts,
            handoff,
            {
              resumed: true,
              resumedFromAgentId: input.resume,
            }
          )
        }
      }

      if (runInBackground) {
        return this.buildAgentAsyncPayload(resolved.metadata, resolved.task, resolved.artifacts, {
          resumed: true,
          resumedFromAgentId: input.resume,
        })
      }

      const waited = await this.waitForTaskTerminalState(projectRoot, resolved.task.taskId, timeoutMs)
      if (!waited.timedOut && waited.handoff) {
        return this.buildAgentCompletedPayload(
          resolved.metadata,
          waited.task,
          resolved.artifacts,
          waited.handoff,
          {
            resumed: true,
            resumedFromAgentId: input.resume,
          }
        )
      }

      return this.buildAgentAsyncPayload(resolved.metadata, waited.task, resolved.artifacts, {
        resumed: true,
        resumedFromAgentId: input.resume,
      })
    }

    const agentId = randomUUID()
    const taskType =
      input.task_type ??
      inferTaskTypeFromAgentInput({
        agentType: input.subagent_type ?? DEFAULT_AGENT_TYPE,
        prompt: input.prompt,
      })
    const metadata = createAgentFacadeMetadata({
      agentId,
      agentType: input.subagent_type,
      description: input.description ?? null,
      prompt: input.prompt,
      runInBackground,
      model: input.model ?? null,
      cwd: projectRoot,
      taskType,
      name: input.name ?? null,
      teamName: input.team_name ?? null,
      roleKey: input.role_key ?? null,
      executor: input.executor ?? null,
      teamGoal: input.team_goal ?? null,
      roleBrief: input.role_brief ?? null,
      planModeRequired: input.mode === 'plan',
      color: input.color ?? null,
      lineage: input.source_kind
        ? {
            sourceKind: input.source_kind,
          }
        : undefined,
      collaborationContract:
        input.source_kind || input.context_budget
          ? {
              ...(input.source_kind ? { sourceKind: input.source_kind } : {}),
              ...(input.context_budget ? { contextBudget: input.context_budget } : {}),
            }
          : undefined,
    })

    const effectiveExecutor = this.resolveEffectiveExecutor(projectRoot, metadata)
    const routedMetadata = createAgentFacadeMetadata({
      agentId: metadata.agentId,
      agentType: metadata.agentType,
      description: metadata.description,
      prompt: metadata.prompt,
      runInBackground: metadata.runInBackground,
      model: metadata.model,
      cwd: metadata.cwd,
      taskType: metadata.taskType,
      name: metadata.name,
      teamName: metadata.teamName,
      roleKey: metadata.roleKey,
      executor: effectiveExecutor,
      teamGoal: metadata.teamGoal,
      roleBrief: metadata.roleBrief,
      planModeRequired: metadata.planModeRequired,
      color: metadata.color,
      lineage: metadata.lineage,
      collaborationContract: metadata.collaborationContract,
      isSplitpane: false,
      teamContext:
        effectiveExecutor !== 'codex' && metadata.lineage.sourceKind !== 'job_worker'
          ? recordManagedTeammateRoute({
              projectRoot,
              metadata,
              executor: effectiveExecutor ?? 'claude',
            })
          : metadata.teamContext,
    })

    if (effectiveExecutor && effectiveExecutor !== 'codex') {
      return this.buildAgentRoutePayload(routedMetadata, effectiveExecutor)
    }

    const dispatched = await this.service.dispatchTask({
      projectRoot,
      title: buildAgentTitle(input.description ?? null, input.prompt),
      instructions: input.prompt,
      taskType,
      allowSharedWriteFallback: input.allow_shared_write_fallback ?? false,
      wait: !runInBackground,
      timeoutMs,
      agentFacade: routedMetadata,
    }) as {
      task: TaskRecord
      artifacts: ReturnType<typeof resolveTaskArtifacts>
      tmux: {
        sessionName: string | null
        windowName: string | null
        paneId: string | null
        isSplitpane?: boolean | undefined
      }
      handoff: TaskHandoffArtifact | null
      timedOut?: boolean
    }

    if (!runInBackground && dispatched.handoff && !dispatched.timedOut) {
      return this.buildAgentCompletedPayload(routedMetadata, dispatched.task, dispatched.artifacts, dispatched.handoff, {
        isSplitpane: dispatched.tmux.isSplitpane,
      })
    }

    return this.buildAgentAsyncPayload(routedMetadata, dispatched.task, dispatched.artifacts, {
      isSplitpane: dispatched.tmux.isSplitpane,
    })
  }

  private async handleAgentStatus(input: z.infer<typeof agentLookupSchema>): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const resolved = this.requireAgentTask(projectRoot, input.agentId)
    return this.buildAgentStatusPayload(projectRoot, resolved.metadata, resolved.task, resolved.artifacts)
  }

  private async handleAgentClose(input: z.infer<typeof agentCloseSchema>): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const resolved = this.requireAgentTask(projectRoot, input.agentId)
    const existingCloseRecord = this.readAgentCloseRecord(projectRoot, resolved.task.taskId)

    if (existingCloseRecord) {
      const currentTask = this.service.getTask(projectRoot, resolved.task.taskId) ?? resolved.task
      return this.buildAgentStatusPayload(projectRoot, resolved.metadata, currentTask, resolved.artifacts, {
        closeRecord: existingCloseRecord,
      })
    }

    const requestReason = this.normalizeCloseRequestReason(input.reason)
    let shutdownRequestId: string | null = null

    if (
      !this.isTerminalTaskStatus(resolved.task.status) &&
      resolved.metadata.lineage.sourceKind !== 'job_worker' &&
      resolved.metadata.teamName &&
      resolved.metadata.name
    ) {
      shutdownRequestId = randomUUID()
      appendTeamMailboxEvent(projectRoot, resolved.metadata.teamName, {
        type: 'shutdown_request',
        from: resolved.metadata.lineage.parentAgentId ?? 'team-lead',
        to: resolved.metadata.name,
        roleKey: resolved.metadata.roleKey,
        executor: resolved.metadata.executor,
        taskId: resolved.task.taskId,
        summary: requestReason ?? `Close requested for ${resolved.metadata.name}`,
        content: requestReason,
        requestId: shutdownRequestId,
      })
    }

    const updatedTask = !this.isTerminalTaskStatus(resolved.task.status)
      ? await this.service.cancelTask(projectRoot, resolved.task.taskId)
      : resolved.task

    const closeRecord = this.writeAgentCloseRecord(projectRoot, {
      agentId: resolved.metadata.agentId,
      taskId: updatedTask.taskId,
      requestReason,
      shutdownRequestId,
    })

    return this.buildAgentStatusPayload(projectRoot, resolved.metadata, updatedTask, resolved.artifacts, {
      closeRecord,
    })
  }

  private async handleAgentWait(input: z.infer<typeof agentLookupSchema>): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const resolved = this.requireAgentTask(projectRoot, input.agentId)
    const waited = await this.waitForTaskTerminalState(
      projectRoot,
      resolved.task.taskId,
      input.timeoutMs ?? 30_000
    )

    if (!waited.timedOut && waited.handoff) {
      return this.buildAgentCompletedPayload(resolved.metadata, waited.task, resolved.artifacts, waited.handoff)
    }

    return this.buildAgentStatusPayload(projectRoot, resolved.metadata, waited.task, resolved.artifacts, {
      timedOut: waited.timedOut,
    })
  }

  private async handleAgentResult(input: z.infer<typeof agentLookupSchema>): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const resolved = this.requireAgentTask(projectRoot, input.agentId)
    const handoff = this.service.getTaskHandoff(projectRoot, resolved.task.taskId)
    const closeRecord = this.readAgentCloseRecord(projectRoot, resolved.task.taskId)
    const data = {
      agentId: resolved.metadata.agentId,
      agent_id: resolved.metadata.agentId,
      agentType: resolved.metadata.agentType,
      agent_type: resolved.metadata.agentType,
      ...this.buildAgentIdentityFields(resolved.metadata),
      description: resolved.metadata.description,
      prompt: resolved.metadata.prompt,
      taskId: resolved.task.taskId,
      status: handoff?.outcome.status ?? resolved.task.status,
      ...this.buildAgentTerminalFields(resolved.task),
      ...this.buildAgentCloseFields(resolved.task, closeRecord),
      resultAvailable: handoff !== null,
      continuation_digest: this.buildContinuationDigest(handoff),
      collaboration_summary: this.buildCollaborationSummary(resolved.metadata),
      parent_notification: handoff?.collaboration?.parentNotification ?? null,
      handoff,
      outputFile: resolved.artifacts.handoffPath,
      paneLogFile: resolved.artifacts.paneLogPath,
      eventsFile: resolved.artifacts.agentEventsPath,
    }

    return {
      data: this.prunePayloadForSourceKind(resolved.metadata, data),
    }
  }

  private async handleAgentEvents(input: z.infer<typeof agentLookupSchema>): Promise<unknown> {
    const resolved = this.requireAgentTask(this.resolveAgentProjectRoot(input), input.agentId)
    return {
      data: {
        agentId: resolved.metadata.agentId,
        agent_id: resolved.metadata.agentId,
        agentType: resolved.metadata.agentType,
        agent_type: resolved.metadata.agentType,
        ...this.buildAgentIdentityFields(resolved.metadata),
        taskId: resolved.task.taskId,
        events: readAgentLifecycleEvents(resolved.artifacts.agentEventsPath),
        eventsFile: resolved.artifacts.agentEventsPath,
      },
    }
  }

  private async handleTeamContext(input: z.infer<typeof teamContextSchema>): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const snapshot = loadTeamRuntimeSnapshot(projectRoot, input.team_name)
    const effectiveBudget = input.context_budget ?? null

    return {
      data: {
        team_name: snapshot.context.teamName,
        team_context: snapshot.context,
        teamContext: snapshot.context,
        lead_name: 'team-lead',
        members: this.pruneTeamMembersForBudget(snapshot.config.members, effectiveBudget),
        tasks: this.pruneTeamTasksForBudget(snapshot.taskList.items, effectiveBudget),
        mailbox_path: snapshot.context.mailboxPath,
        mailbox_digest: buildTeamMailboxDigest(projectRoot, input.team_name),
      },
    }
  }

  private async handleTeammateMailbox(input: z.infer<typeof teammateMailboxSchema>): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const includeMessages = input.mode === 'full'
    const messages = includeMessages
      ? readTeamMailboxEvents(projectRoot, input.team_name, {
          agentName: input.agent_name ?? null,
          since: input.since ?? null,
          limit: input.limit,
          taskId: input.task_id ?? null,
          roleKey: input.role_key ?? null,
        })
      : []

    const digest = buildTeamMailboxDigest(projectRoot, input.team_name, {
      agentName: input.agent_name ?? null,
      since: input.since ?? null,
      limit: input.limit,
      taskId: input.task_id ?? null,
      roleKey: input.role_key ?? null,
    })

    return {
      data: {
        team_name: input.team_name,
        agent_name: input.agent_name ?? null,
        messages,
        count: messages.length,
        digest,
      },
    }
  }

  private async handleMailboxDigest(input: z.infer<typeof mailboxDigestSchema>): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)

    return {
      data: buildTeamMailboxDigest(projectRoot, input.team_name, {
        agentName: input.agent_name ?? null,
        since: input.since ?? null,
        limit: input.limit,
        taskId: input.task_id ?? null,
        roleKey: input.role_key ?? null,
      }),
    }
  }

  private async handleSendMessage(input: z.infer<typeof sendMessageSchema>): Promise<unknown> {
    const projectRoot = this.resolveAgentProjectRoot(input)
    const teamName = input.team_name
    const event = appendTeamMailboxEvent(projectRoot, teamName, {
      type: input.type as TeamMailboxEvent['type'],
      from: input.from,
      to: input.type === 'broadcast' ? null : input.recipient ?? null,
      roleKey: input.role_key ?? null,
      executor: input.executor ?? null,
      taskId: input.task_id ?? null,
      summary: input.summary ?? null,
      content: input.content ?? null,
      requestId: input.request_id ?? null,
      approve: typeof input.approve === 'boolean' ? input.approve : null,
    })

    return {
      data: {
        team_name: teamName,
        event,
      },
    }
  }

  private resolveAgentProjectRoot(input: { cwd?: string | undefined; projectRoot?: string | undefined }): string {
    const projectRoot = input.cwd ?? input.projectRoot
    if (!projectRoot || !projectRoot.startsWith('/')) {
      throw new Error('cwd or projectRoot must be an absolute path')
    }

    return projectRoot
  }

  private requireAgentTask(projectRoot: string, agentId: string): ResolvedAgentTask {
    const resolved = this.findAgentTask(projectRoot, agentId)
    if (!resolved) {
      throw new Error(`No delegated agent found for agentId ${agentId}`)
    }

    return resolved
  }

  private findAgentTask(projectRoot: string, agentId: string): ResolvedAgentTask | null {
    for (const task of this.service.listTasks(projectRoot)) {
      const artifacts = resolveTaskArtifacts(projectRoot, task.taskId)
      const metadata = readAgentFacadeMetadata(artifacts.requestPath)
      if (metadata && metadata.agentId === agentId) {
        return {
          task,
          artifacts,
          metadata,
        }
      }
    }

    return null
  }

  private async waitForTaskTerminalState(
    projectRoot: string,
    taskId: string,
    timeoutMs: number
  ): Promise<{ task: TaskRecord; handoff: TaskHandoffArtifact | null; timedOut: boolean }> {
    const startedAt = Date.now()

    while (Date.now() - startedAt < timeoutMs) {
      const task = this.service.getTask(projectRoot, taskId)
      if (!task) {
        throw new Error(`Unknown task ${taskId}`)
      }

      if (this.isTerminalTaskStatus(task.status)) {
        return {
          task,
          handoff: this.service.getTaskHandoff(projectRoot, taskId),
          timedOut: false,
        }
      }

      const reconciled = await this.service.reconcileTask(projectRoot, taskId)
      if (this.isTerminalTaskStatus(reconciled.status)) {
        return {
          task: reconciled,
          handoff: this.service.getTaskHandoff(projectRoot, taskId),
          timedOut: false,
        }
      }

      await new Promise((resolve) => setTimeout(resolve, 250))
    }

    const task = await this.service.reconcileTask(projectRoot, taskId)
    return {
      task,
      handoff: this.service.getTaskHandoff(projectRoot, taskId),
      timedOut: true,
    }
  }

  private buildAgentAsyncPayload(
    metadata: ResolvedAgentTask['metadata'],
    task: TaskRecord,
    artifacts: TaskArtifactsShape,
    options: {
      isSplitpane?: boolean | undefined
      resumed?: boolean | undefined
      resumedFromAgentId?: string | undefined
    } = {}
  ): unknown {
    const closeRecord = this.readAgentCloseRecord(metadata.cwd, task.taskId)
    const data = {
      isAsync: true,
      status: 'async_launched',
      agentId: metadata.agentId,
      agent_id: metadata.agentId,
      agentType: metadata.agentType,
      agent_type: metadata.agentType,
      ...this.buildAgentIdentityFields(metadata, options),
      description: metadata.description,
      prompt: metadata.prompt,
      taskId: task.taskId,
      ...this.buildAgentTerminalFields(task),
      ...this.buildAgentCloseFields(task, closeRecord),
      collaboration_summary: this.buildCollaborationSummary(metadata),
      parent_notification: null,
      ...(options.resumed
        ? {
            resumed: true,
            resume_context: this.buildResumeContext(
              options.resumedFromAgentId ?? metadata.agentId,
              task,
              artifacts,
              null
            ),
          }
        : {}),
      outputFile: artifacts.paneLogPath,
      canReadOutputFile: true,
      handoffFile: artifacts.handoffPath,
      eventsFile: artifacts.agentEventsPath,
      teamContext: metadata.teamContext,
      team_context: metadata.teamContext,
      tmux_session_name: task.tmuxSession,
      tmux_window_name: task.tmuxWindow,
      tmux_pane_id: task.tmuxPane,
    }

    return {
      data: this.prunePayloadForSourceKind(metadata, data),
    }
  }

  private buildAgentCompletedPayload(
    metadata: ResolvedAgentTask['metadata'],
    task: TaskRecord,
    artifacts: TaskArtifactsShape,
    handoff: TaskHandoffArtifact,
    options: {
      isSplitpane?: boolean | undefined
      resumed?: boolean | undefined
      resumedFromAgentId?: string | undefined
    } = {}
  ): unknown {
    const closeRecord = this.readAgentCloseRecord(metadata.cwd, task.taskId)
    const data = {
      status: 'completed',
      prompt: metadata.prompt,
      agentId: metadata.agentId,
      agent_id: metadata.agentId,
      agentType: metadata.agentType,
      agent_type: metadata.agentType,
      ...this.buildAgentIdentityFields(metadata, options),
      description: metadata.description,
      taskId: task.taskId,
      ...this.buildAgentTerminalFields(task),
      ...this.buildAgentCloseFields(task, closeRecord),
      continuation_digest: this.buildContinuationDigest(handoff),
      collaboration_summary: this.buildCollaborationSummary(metadata),
      parent_notification: handoff.collaboration?.parentNotification ?? null,
      ...(options.resumed
        ? {
            resumed: true,
            resume_context: this.buildResumeContext(
              options.resumedFromAgentId ?? metadata.agentId,
              task,
              artifacts,
              handoff
            ),
          }
        : {}),
      content: [
        {
          type: 'text',
          text: handoff.outcome.summary,
        },
      ],
      handoff,
      outputFile: artifacts.handoffPath,
      eventsFile: artifacts.agentEventsPath,
      teamContext: metadata.teamContext,
      team_context: metadata.teamContext,
      tmux_session_name: task.tmuxSession,
      tmux_window_name: task.tmuxWindow,
      tmux_pane_id: task.tmuxPane,
    }

    return {
      data: this.prunePayloadForSourceKind(metadata, data),
    }
  }

  private buildAgentStatusPayload(
    projectRoot: string,
    metadata: ResolvedAgentTask['metadata'],
    task: TaskRecord,
    artifacts: TaskArtifactsShape,
    options: { timedOut?: boolean | undefined; closeRecord?: AgentCloseRecord | null | undefined } = {}
  ): unknown {
    const handoff = this.service.getTaskHandoff(projectRoot, task.taskId)
    const closeRecord = options.closeRecord ?? this.readAgentCloseRecord(projectRoot, task.taskId)
    const data = {
      agentId: metadata.agentId,
      agent_id: metadata.agentId,
      agentType: metadata.agentType,
      agent_type: metadata.agentType,
      ...this.buildAgentIdentityFields(metadata),
      description: metadata.description,
      prompt: metadata.prompt,
      taskId: task.taskId,
      status: task.status,
      ...this.buildAgentTerminalFields(task, options),
      ...this.buildAgentCloseFields(task, closeRecord),
      collaboration_summary: this.buildCollaborationSummary(metadata),
      resultAvailable: handoff !== null,
      resultSummary: handoff?.outcome.summary ?? task.resultSummary,
      parent_notification: handoff?.collaboration?.parentNotification ?? null,
      error: task.errorMessage,
      outputFile: artifacts.paneLogPath,
      handoffFile: artifacts.handoffPath,
      eventsFile: artifacts.agentEventsPath,
      teamContext: metadata.teamContext,
      team_context: metadata.teamContext,
      tmux_session_name: task.tmuxSession,
      tmux_window_name: task.tmuxWindow,
      tmux_pane_id: task.tmuxPane,
      timedOut: options.timedOut ?? false,
    }

    return {
      data: this.prunePayloadForSourceKind(metadata, data),
    }
  }

  private buildAgentRoutePayload(
    metadata: ResolvedAgentTask['metadata'],
    executor: ExecutorKind
  ): unknown {
    const data = {
      status: 'executor_routed',
      agentId: metadata.agentId,
      agent_id: metadata.agentId,
      agentType: metadata.agentType,
      agent_type: metadata.agentType,
      ...this.buildAgentIdentityFields(metadata, { isSplitpane: false }),
      description: metadata.description,
      prompt: metadata.prompt,
      collaboration_summary: this.buildCollaborationSummary(metadata),
      route_target: executor,
      externalDispatch: false,
      teamContext: metadata.teamContext,
      team_context: metadata.teamContext,
      nextAction:
        executor === 'human'
          ? 'A human teammate should pick up this role outside the Codex tmux runtime.'
          : 'Claude should handle this role natively instead of dispatching a Codex worker.',
    }

    return {
      data: this.prunePayloadForSourceKind(metadata, data),
    }
  }

  private buildAgentIdentityFields(
    metadata: ResolvedAgentTask['metadata'],
    options: { isSplitpane?: boolean | undefined } = {}
  ): Record<string, unknown> {
    const isSplitpane = options.isSplitpane ?? metadata.isSplitpane

    return {
      name: metadata.name,
      team_name: metadata.teamName,
      teamName: metadata.teamName,
      role_key: metadata.roleKey,
      roleKey: metadata.roleKey,
      executor: metadata.executor,
      lineage: metadata.lineage,
      source_kind: metadata.lineage.sourceKind,
      sourceKind: metadata.lineage.sourceKind,
      parent_agent_id: metadata.lineage.parentAgentId,
      parentAgentId: metadata.lineage.parentAgentId,
      root_agent_id: metadata.lineage.rootAgentId,
      rootAgentId: metadata.lineage.rootAgentId,
      agent_depth: metadata.lineage.depth,
      agentDepth: metadata.lineage.depth,
      collaboration_contract: metadata.collaborationContract,
      collaborationContract: metadata.collaborationContract,
      context_budget: metadata.collaborationContract.contextBudget,
      contextBudget: metadata.collaborationContract.contextBudget,
      team_goal: metadata.teamGoal,
      role_brief: metadata.roleBrief,
      color: metadata.color,
      is_splitpane: isSplitpane,
      isSplitpane,
      plan_mode_required: metadata.planModeRequired,
      planModeRequired: metadata.planModeRequired,
    }
  }

  private prunePayloadForSourceKind(
    metadata: ResolvedAgentTask['metadata'],
    data: Record<string, unknown>
  ): Record<string, unknown> {
    if (metadata.lineage.sourceKind !== 'job_worker') {
      return data
    }

    const pruned = { ...data }
    for (const key of [
      'name',
      'team_name',
      'teamName',
      'role_key',
      'roleKey',
      'team_goal',
      'role_brief',
      'color',
      'is_splitpane',
      'isSplitpane',
      'plan_mode_required',
      'planModeRequired',
      'collaboration_contract',
      'collaborationContract',
      'description',
      'prompt',
      'collaboration_summary',
      'parent_notification',
      'teamContext',
      'team_context',
    ]) {
      delete pruned[key]
    }

    return pruned
  }

  private buildAgentTerminalFields(
    task: TaskRecord,
    options: { timedOut?: boolean | undefined } = {}
  ): Record<string, unknown> {
    const terminal = this.isTerminalTaskStatus(task.status)
    const terminalKind = terminal ? task.status : null
    const timedOut = options.timedOut ?? false
    const resumable = timedOut || task.status === 'failed' || task.status === 'cancelled'

    return {
      terminal,
      terminal_kind: terminalKind,
      terminalKind,
      resumable,
      timed_out: timedOut,
      timedOut,
      timed_out_reason: timedOut ? 'timeout_wait_elapsed' : null,
      timedOutReason: timedOut ? 'timeout_wait_elapsed' : null,
    }
  }

  private buildAgentCloseFields(
    task: TaskRecord,
    closeRecord: AgentCloseRecord | null
  ): Record<string, unknown> {
    const closeRequested = closeRecord !== null
    const closed = closeRequested && this.isTerminalTaskStatus(task.status)
    const closeReason = closed ? 'explicit_close' : null

    return {
      close_requested: closeRequested,
      closeRequested,
      close_request_reason: closeRecord?.requestReason ?? null,
      closeRequestReason: closeRecord?.requestReason ?? null,
      close_request_id: closeRecord?.shutdownRequestId ?? null,
      closeRequestId: closeRecord?.shutdownRequestId ?? null,
      closed,
      closed_reason: closeReason,
      closedReason: closeReason,
    }
  }

  private buildContinuationDigest(handoff: TaskHandoffArtifact | null): Record<string, unknown> | null {
    if (!handoff) {
      return null
    }

    return {
      summary: handoff.continuation.summary,
      recommended_next_prompt: handoff.continuation.recommendedNextPrompt,
      context_paths: handoff.continuation.contextPaths,
    }
  }

  private buildCollaborationSummary(metadata: ResolvedAgentTask['metadata']): Record<string, unknown> {
    return {
      team_name: metadata.teamName,
      role_key: metadata.roleKey,
      executor: metadata.executor,
      source_kind: metadata.lineage.sourceKind,
      context_budget: metadata.collaborationContract.contextBudget,
      parent_agent_id: metadata.lineage.parentAgentId,
      root_agent_id: metadata.lineage.rootAgentId,
      depth: metadata.lineage.depth,
    }
  }

  private buildResumeContext(
    resumedFromAgentId: string,
    task: TaskRecord,
    artifacts: TaskArtifactsShape,
    handoff: TaskHandoffArtifact | null
  ): Record<string, unknown> {
    return {
      resumed_from_agent_id: resumedFromAgentId,
      task_id: task.taskId,
      current_status: handoff?.outcome.status ?? task.status,
      result_available: handoff !== null,
      handoff_path: artifacts.handoffPath,
      handoff_summary: handoff?.outcome.summary ?? null,
      continuation_digest: this.buildContinuationDigest(handoff),
      parent_notification: handoff?.collaboration?.parentNotification ?? null,
      resume_hint: handoff?.collaboration?.resumeHint ?? {
        resumable: task.status === 'failed' || task.status === 'cancelled',
        nextAction:
          'Inspect the compact handoff before deciding whether to continue or redispatch this delegated agent.',
      },
    }
  }

  private resolveEffectiveExecutor(
    projectRoot: string,
    metadata: ResolvedAgentTask['metadata']
  ): ExecutorKind | null {
    const routedExecutor =
      metadata.roleKey !== null
        ? resolveRoleExecutor(loadRoleRoutingConfig(projectRoot), metadata.roleKey)
        : null

    return routedExecutor ?? metadata.executor ?? (metadata.teamName && metadata.name ? 'codex' : null)
  }

  private isTerminalTaskStatus(status: TaskRecord['status']): boolean {
    return status === 'succeeded' || status === 'failed' || status === 'cancelled'
  }

  private normalizeCloseRequestReason(reason: string | undefined): string | null {
    if (!reason) {
      return null
    }

    const trimmed = reason.trim()
    return trimmed ? trimmed : null
  }

  private readAgentCloseRecord(projectRoot: string, taskId: string): AgentCloseRecord | null {
    const closePath = resolveTaskClosePath(projectRoot, taskId)
    if (!existsSync(closePath)) {
      return null
    }

    try {
      const parsed = JSON.parse(readFileSync(closePath, 'utf8')) as Partial<AgentCloseRecord>
      if (
        parsed?.schemaVersion !== 1 ||
        parsed?.kind !== 'cco-agent-close' ||
        typeof parsed.agentId !== 'string' ||
        typeof parsed.taskId !== 'string' ||
        typeof parsed.requestedAt !== 'string'
      ) {
        return null
      }

      return {
        schemaVersion: 1,
        kind: 'cco-agent-close',
        agentId: parsed.agentId,
        taskId: parsed.taskId,
        requestedAt: parsed.requestedAt,
        requestReason:
          typeof parsed.requestReason === 'string' && parsed.requestReason.trim()
            ? parsed.requestReason.trim()
            : null,
        shutdownRequestId:
          typeof parsed.shutdownRequestId === 'string' && parsed.shutdownRequestId.trim()
            ? parsed.shutdownRequestId.trim()
            : null,
      }
    } catch {
      return null
    }
  }

  private writeAgentCloseRecord(
    projectRoot: string,
    input: {
      agentId: string
      taskId: string
      requestReason: string | null
      shutdownRequestId: string | null
    }
  ): AgentCloseRecord {
    const closePath = resolveTaskClosePath(projectRoot, input.taskId)
    const record: AgentCloseRecord = {
      schemaVersion: 1,
      kind: 'cco-agent-close',
      agentId: input.agentId,
      taskId: input.taskId,
      requestedAt: new Date().toISOString(),
      requestReason: input.requestReason,
      shutdownRequestId: input.shutdownRequestId,
    }

    atomicWrite(closePath, `${JSON.stringify(record, null, 2)}\n`)
    return record
  }

  private pruneTeamMembersForBudget(
    members: TeamRuntimeMember[],
    contextBudget: ContextBudgetPolicy | null
  ): unknown[] {
    if (contextBudget !== 'minimal') {
      return members
    }

    return members.map((member) => ({
      name: member.name,
      agentId: member.agentId,
      agentType: member.agentType,
      roleKey: member.roleKey,
      executor: member.executor,
      backendType: member.backendType,
      taskId: member.taskId,
      taskType: member.taskType,
      status: member.status,
      sourceKind: member.sourceKind,
      parentAgentId: member.parentAgentId,
      rootAgentId: member.rootAgentId,
      depth: member.depth,
      contextBudget: member.contextBudget,
      tmuxSessionName: member.tmuxSessionName,
      tmuxWindowName: member.tmuxWindowName,
      tmuxPaneId: member.tmuxPaneId,
      joinedAt: member.joinedAt,
      launchedAt: member.launchedAt,
      updatedAt: member.updatedAt,
    }))
  }

  private pruneTeamTasksForBudget(
    tasks: TeamTaskListItem[],
    contextBudget: ContextBudgetPolicy | null
  ): unknown[] {
    if (contextBudget !== 'minimal') {
      return tasks
    }

    return tasks.map((task) => ({
      taskId: task.taskId,
      title: task.title,
      assignedTo: task.assignedTo,
      roleKey: task.roleKey,
      executor: task.executor,
      taskType: task.taskType,
      status: task.status,
      summary: task.summary,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    }))
  }

  private registerTool<T>(tool: ToolDefinition<T>): void {
    this.tools.set(tool.name, tool)
  }
}

function atomicWrite(targetPath: string, content: string): void {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, targetPath)
}
