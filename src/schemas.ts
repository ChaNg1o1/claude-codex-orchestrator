import { z } from 'zod'

/**
 * Shared sendMessage type-level validation rules.
 *
 * The server (MCP) schema and facade (CLI) schema intentionally differ:
 * - Server includes task_id, role_key, executor, and cwd/projectRoot validation via .strict()
 * - Facade is a simpler subset used by the CLI path, which passes routing fields separately
 *
 * This shared refine function validates message-type-specific field requirements
 * that both schemas enforce identically.
 */
export function refineSendMessageFields(
  value: {
    type: string
    recipient?: string | undefined
    content?: string | undefined
    summary?: string | undefined
    request_id?: string | undefined
    approve?: boolean | undefined
  },
  context: z.RefinementCtx
): void {
  if (value.type === 'message' || value.type === 'shutdown_request') {
    if (!value.recipient) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['recipient'],
        message: `recipient is required for ${value.type} messages`,
      })
    }
  }
  if (value.type === 'message' || value.type === 'broadcast') {
    if (!value.content) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['content'],
        message: `content is required for ${value.type}`,
      })
    }
    if (!value.summary) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['summary'],
        message: `summary is required for ${value.type}`,
      })
    }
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
}

/**
 * Base shape for sendMessage fields shared between server and facade schemas.
 */
export const sendMessageBaseShape = {
  from: z.string().min(1),
  type: z.enum(['message', 'broadcast', 'shutdown_request', 'shutdown_response']),
  recipient: z.string().min(1).optional(),
  content: z.string().min(1).optional(),
  summary: z.string().min(1).optional(),
  request_id: z.string().min(1).optional(),
  approve: z.boolean().optional(),
} as const
