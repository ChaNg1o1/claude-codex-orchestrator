import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'

import { AgentFacade, type ServiceLike } from './facade.js'
import { CodexOrchestratorService } from './service.js'

// ---------------------------------------------------------------------------
// MCP tool definition plumbing
// ---------------------------------------------------------------------------

interface ToolDefinition<T> {
  name: string
  description: string
  inputSchema: z.ZodType<T>
  inputSchemaJson: Tool['inputSchema']
  handler: (input: T) => Promise<unknown>
}

// ---------------------------------------------------------------------------
// Zod schemas – kept here because they define the MCP JSON-schema surface
// ---------------------------------------------------------------------------

const dispatchSchema = z.object({
  projectRoot: z.string().refine((value) => value.startsWith('/'), {
    message: 'projectRoot must be an absolute path',
  }),
  title: z.string().min(1),
  instructions: z.string().min(1),
  taskType: z.enum(['read', 'write', 'hybrid']),
  wait: z.boolean().default(false),
  timeoutMs: z.number().int().positive().optional(),
}).strict()

const projectTaskSchema = z.object({
  projectRoot: z.string().refine((value) => value.startsWith('/'), {
    message: 'projectRoot must be an absolute path',
  }),
  taskId: z.string().min(1),
}).strict()

const projectRootSchema = z.object({
  projectRoot: z.string().refine((value) => value.startsWith('/'), {
    message: 'projectRoot must be an absolute path',
  }),
}).strict()

const publishSharedContextSchema = z.object({
  projectRoot: z.string().refine((value) => value.startsWith('/'), {
    message: 'projectRoot must be an absolute path',
  }),
  content: z.string(),
}).strict()

const agentLookupSchema = z.object({
  agentId: z.string().min(1),
  cwd: z.string().optional(),
  projectRoot: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
}).strict().superRefine((value, context) => {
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
}).strict().superRefine((value, context) => {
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

const teamContextBaseShape = {
  team_name: z.string().min(1),
  context_budget: z.enum(['minimal', 'balanced', 'expanded']).optional(),
  cwd: z.string().optional(),
  projectRoot: z.string().optional(),
} as const

function refineTeamRoot(value: { cwd?: string | undefined; projectRoot?: string | undefined }, context: z.RefinementCtx): void {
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
}

const teamContextSchema = z.object(teamContextBaseShape).strict().superRefine(refineTeamRoot)

const teammateMailboxSchema = z.object({
  ...teamContextBaseShape,
  agent_name: z.string().min(1).optional(),
  since: z.string().min(1).optional(),
  limit: z.number().int().positive().max(200).optional(),
  task_id: z.string().min(1).optional(),
  role_key: z.enum(['implement', 'review', 'verify', 'investigate', 'synthesize', 'general']).optional(),
  mode: z.enum(['full', 'digest']).optional(),
}).strict().superRefine(refineTeamRoot)

const mailboxDigestSchema = z.object({
  ...teamContextBaseShape,
  agent_name: z.string().min(1).optional(),
  since: z.string().min(1).optional(),
  limit: z.number().int().positive().max(200).optional(),
  task_id: z.string().min(1).optional(),
  role_key: z.enum(['implement', 'review', 'verify', 'investigate', 'synthesize', 'general']).optional(),
}).strict().superRefine(refineTeamRoot)

const sendMessageSchema = z.object({
  ...teamContextBaseShape,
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
}).strict().superRefine((value, context) => {
  refineTeamRoot(value, context)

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

// ---------------------------------------------------------------------------
// MCP Server – thin wrapper that delegates all business logic to AgentFacade
// ---------------------------------------------------------------------------

export class ClaudeCodexOrchestratorServer {
  private readonly server: Server
  private readonly tools = new Map<string, ToolDefinition<any>>()
  readonly facade: AgentFacade

  constructor(service: ServiceLike = new CodexOrchestratorService()) {
    this.facade = new AgentFacade(service)
    this.server = new Server(
      { name: 'coco', version: '0.1.0' },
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

  // -------------------------------------------------------------------------
  // Tool registration – schemas + JSON-schema definitions stay here;
  // every handler is a one-liner delegation to this.facade
  // -------------------------------------------------------------------------

  private registerTools(): void {
    // -- Category A: service pass-through tools -------------------------------

    this.registerTool({
      name: 'dispatch_codex_task',
      description:
        'Dispatch a Codex worker task for a target project root, optionally waiting for completion.',
      inputSchema: dispatchSchema,
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['projectRoot', 'title', 'instructions', 'taskType'],
        properties: {
          projectRoot: { type: 'string' },
          title: { type: 'string' },
          instructions: { type: 'string' },
          taskType: { type: 'string', enum: ['read', 'write', 'hybrid'] },
          wait: { type: 'boolean' },
          timeoutMs: { type: 'number' },
        },
      },
      handler: (input) => this.facade.dispatchTask(input),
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
      handler: async (input) => this.facade.getTask(input.projectRoot, input.taskId),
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
      handler: async (input) => this.facade.getTaskHandoff(input.projectRoot, input.taskId),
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
      handler: async (input) => this.facade.listTasks(input.projectRoot),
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
      handler: (input) => this.facade.publishSharedContext(input.projectRoot, input.content),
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
      handler: (input) => this.facade.getSharedContext(input.projectRoot),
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
      handler: (input) => this.facade.cancelTask(input.projectRoot, input.taskId),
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
      handler: async (input) => this.facade.listTmuxTargets(input.projectRoot),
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
      handler: (input) => this.facade.reconcileTask(input.projectRoot, input.taskId),
    })

    // -- Category A2: Approval control plane tools ----------------------------

    this.registerTool({
      name: 'approval_list',
      description: 'List pending approval requests, optionally filtered by taskId.',
      inputSchema: z.object({
        projectRoot: z.string().optional(),
        cwd: z.string().optional(),
        taskId: z.string().optional(),
      }),
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        properties: {
          projectRoot: { type: 'string' },
          cwd: { type: 'string' },
          taskId: { type: 'string' },
        },
      },
      handler: async (input) => this.facade.listApprovals(input),
    })

    this.registerTool({
      name: 'approval_resolve',
      description: 'Resolve a pending approval request by approving or denying it.',
      inputSchema: z.object({
        projectRoot: z.string().optional(),
        cwd: z.string().optional(),
        approvalId: z.string(),
        resolution: z.enum(['approved', 'denied']),
      }),
      inputSchemaJson: {
        type: 'object',
        additionalProperties: false,
        required: ['approvalId', 'resolution'],
        properties: {
          projectRoot: { type: 'string' },
          cwd: { type: 'string' },
          approvalId: { type: 'string' },
          resolution: { type: 'string', enum: ['approved', 'denied'] },
        },
      },
      handler: async (input) => this.facade.resolveApproval(input),
    })

    // -- Category B: Agent lifecycle tools ------------------------------------
    // NOTE: The `Agent` dispatch tool is intentionally NOT registered here.
    // Codex dispatch goes through Claude Code's built-in Agent tool
    // (codex-worker / codex-implementer / codex-reviewer / codex-investigator)
    // which calls `cco dispatch` via Bash, rendering with native Agent card UI.
    // The MCP tools below are for lifecycle management of already-dispatched agents.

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
      handler: (input) => this.facade.status(input),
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
      handler: (input) => this.facade.close(input),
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
      handler: (input) => this.facade.wait(input),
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
      handler: (input) => this.facade.result(input),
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
      handler: (input) => this.facade.events(input),
    })

    // -- Category C: Team coordination tools ----------------------------------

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
      handler: (input) => this.facade.teamContext(input),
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
      handler: (input) => this.facade.teammateMailbox(input),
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
      handler: (input) => this.facade.mailboxDigest(input),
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
      handler: (input) => this.facade.sendMessage(input),
    })
  }

  // -------------------------------------------------------------------------
  // MCP protocol handlers
  // -------------------------------------------------------------------------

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

  private registerTool<T>(tool: ToolDefinition<T>): void {
    this.tools.set(tool.name, tool)
  }
}
