import { ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { createInterface, Interface as ReadlineInterface } from 'node:readline'

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 types
// ---------------------------------------------------------------------------

export interface JsonRpcRequest {
  jsonrpc: '2.0'
  id: string | number
  method: string
  params?: unknown
}

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

export interface JsonRpcNotification {
  jsonrpc: '2.0'
  method: string
  params?: unknown
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcResponse | JsonRpcNotification

// ---------------------------------------------------------------------------
// StdioJsonRpcTransport — line-delimited JSON-RPC over child process stdio
// ---------------------------------------------------------------------------

export type NotificationHandler = (method: string, params: unknown) => void
export type ServerRequestHandler = (
  id: string | number,
  method: string,
  params: unknown,
) => Promise<unknown>

export class StdioJsonRpcTransport extends EventEmitter {
  private child: ChildProcess | null = null
  private readline: ReadlineInterface | null = null
  private readonly pending = new Map<
    string | number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >()
  private onNotification: NotificationHandler = () => {}
  private onServerRequest: ServerRequestHandler = async () => ({})
  private disposed = false

  constructor(
    private readonly command: string,
    private readonly args: string[],
    private readonly env?: Record<string, string>,
  ) {
    super()
  }

  setNotificationHandler(handler: NotificationHandler): void {
    this.onNotification = handler
  }

  setServerRequestHandler(handler: ServerRequestHandler): void {
    this.onServerRequest = handler
  }

  async start(): Promise<void> {
    this.child = spawn(this.command, this.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...this.env },
    })

    this.readline = createInterface({ input: this.child.stdout! })
    this.readline.on('line', (line) => this.handleLine(line))

    this.child.on('exit', (code) => {
      this.emit('exit', code)
      for (const { reject } of this.pending.values()) {
        reject(new Error(`app-server exited with code ${code}`))
      }
      this.pending.clear()
    })

    this.child.on('error', (err) => {
      this.emit('error', err)
    })
  }

  async request(method: string, params?: unknown): Promise<unknown> {
    if (!this.child?.stdin?.writable) {
      throw new Error('Transport not connected')
    }

    const id = randomUUID()
    const message: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    }

    return new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.child!.stdin!.write(JSON.stringify(message) + '\n')
    })
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (!this.child?.stdin?.writable) {
      throw new Error('Transport not connected')
    }

    const message: JsonRpcNotification = {
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    }

    this.child.stdin.write(JSON.stringify(message) + '\n')
  }

  respondToServerRequest(id: string | number, result: unknown): void {
    if (!this.child?.stdin?.writable) return

    const response: JsonRpcResponse = {
      jsonrpc: '2.0',
      id,
      result,
    }
    this.child.stdin.write(JSON.stringify(response) + '\n')
  }

  respondToServerRequestWithError(
    id: string | number,
    code: number,
    message: string,
  ): void {
    if (!this.child?.stdin?.writable) return

    const response: JsonRpcResponse = {
      jsonrpc: '2.0',
      id,
      error: { code, message },
    }
    this.child.stdin.write(JSON.stringify(response) + '\n')
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true

    this.readline?.close()
    this.child?.stdin?.end()
    this.child?.kill('SIGTERM')

    // Wait briefly for graceful exit
    if (this.child) {
      await Promise.race([
        once(this.child, 'exit').catch(() => {}),
        new Promise((r) => setTimeout(r, 3000)),
      ])
      if (this.child.exitCode === null) {
        this.child.kill('SIGKILL')
      }
    }

    for (const { reject } of this.pending.values()) {
      reject(new Error('Transport disposed'))
    }
    this.pending.clear()
  }

  // -----------------------------------------------------------------------
  // Private
  // -----------------------------------------------------------------------

  private handleLine(line: string): void {
    if (!line.trim()) return

    let message: JsonRpcMessage
    try {
      message = JSON.parse(line)
    } catch {
      return // ignore non-JSON lines (e.g. stderr bleed)
    }

    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
      return
    }

    // Response to our request
    if ('id' in message && message.id !== null && !('method' in message)) {
      const response = message as JsonRpcResponse
      const pending = this.pending.get(response.id!)
      if (pending) {
        this.pending.delete(response.id!)
        if (response.error) {
          pending.reject(
            new Error(`JSON-RPC error ${response.error.code}: ${response.error.message}`),
          )
        } else {
          pending.resolve(response.result)
        }
      }
      return
    }

    // Server request (has both id and method)
    if ('id' in message && 'method' in message) {
      const request = message as JsonRpcRequest
      this.onServerRequest(request.id, request.method, request.params)
        .then((result) => this.respondToServerRequest(request.id, result))
        .catch((err) =>
          this.respondToServerRequestWithError(request.id, -32603, err.message),
        )
      return
    }

    // Notification (has method, no id)
    if ('method' in message && !('id' in message)) {
      const notification = message as JsonRpcNotification
      this.onNotification(notification.method, notification.params)
    }
  }
}
