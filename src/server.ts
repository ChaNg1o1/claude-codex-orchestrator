import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'

import { CodexOrchestratorService, type DispatchTaskInput, type PublishedSharedContext } from './service.js'
import type { TaskRecord } from './types.js'

interface ServiceLike {
  dispatchTask(input: DispatchTaskInput): Promise<unknown>
  getTask(projectRoot: string, taskId: string): TaskRecord | null
  listTasks(projectRoot: string): TaskRecord[]
  publishSharedContext(projectRoot: string, content: string): Promise<PublishedSharedContext>
  getSharedContext(projectRoot: string): Promise<{ state: unknown; content: string | null }>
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

  private registerTool<T>(tool: ToolDefinition<T>): void {
    this.tools.set(tool.name, tool)
  }
}
