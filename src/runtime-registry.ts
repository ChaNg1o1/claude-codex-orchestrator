import type { RuntimeBackend, RuntimeKind } from './backends/runtime-backend.js'

// ---------------------------------------------------------------------------
// RuntimeRegistry — selects backend by kind
// ---------------------------------------------------------------------------

export class RuntimeRegistry {
  private readonly backends = new Map<RuntimeKind, RuntimeBackend>()
  private defaultKind: RuntimeKind = 'tmux_acpx'

  register(backend: RuntimeBackend): void {
    this.backends.set(backend.kind, backend)
  }

  setDefault(kind: RuntimeKind): void {
    if (!this.backends.has(kind)) {
      throw new Error(`Cannot set default to unregistered backend: ${kind}`)
    }
    this.defaultKind = kind
  }

  get(kind: RuntimeKind): RuntimeBackend {
    const backend = this.backends.get(kind)
    if (!backend) {
      throw new Error(`No backend registered for kind: ${kind}`)
    }
    return backend
  }

  getDefault(): RuntimeBackend {
    return this.get(this.defaultKind)
  }

  getDefaultKind(): RuntimeKind {
    return this.defaultKind
  }

  has(kind: RuntimeKind): boolean {
    return this.backends.has(kind)
  }

  async disposeAll(): Promise<void> {
    for (const backend of this.backends.values()) {
      await backend.dispose()
    }
    this.backends.clear()
  }
}
