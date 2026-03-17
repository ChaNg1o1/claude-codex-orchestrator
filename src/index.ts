import { ClaudeCodexOrchestratorServer } from './server.js'

const server = new ClaudeCodexOrchestratorServer()

server.startStdio().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error))
  process.exitCode = 1
})
