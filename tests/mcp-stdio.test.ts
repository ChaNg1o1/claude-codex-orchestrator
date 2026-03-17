import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const indexEntryPath = path.join(repoRoot, 'src', 'index.ts')

test('stdio MCP server supports tool discovery and request handling over the real protocol', { timeout: 15_000 }, async () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-mcp-stdio-'))
  const client = new Client({
    name: 'cco-test-client',
    version: '0.1.0',
  })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', indexEntryPath],
    cwd: repoRoot,
    env: {
      CCO_TMUX_MODE: 'window',
    },
    stderr: 'pipe',
  })

  try {
    await client.connect(transport)

    const listedTools = await client.listTools()
    assert.ok(listedTools.tools.some((tool) => tool.name === 'dispatch_codex_task'))
    assert.ok(listedTools.tools.some((tool) => tool.name === 'publish_shared_context'))

    const result = await client.callTool({
      name: 'get_shared_context',
      arguments: { projectRoot },
    })

    assert.equal(result.content[0]?.type, 'text')
    const payload = JSON.parse(result.content[0]?.type === 'text' ? result.content[0].text : '{}')
    assert.equal(payload.content, null)
    assert.equal(payload.state.version, 0)
    assert.equal(payload.state.latestPath, null)
    assert.equal(typeof payload.state.updatedAt, 'string')
  } finally {
    await transport.close()
    rmSync(projectRoot, { recursive: true, force: true })
  }
})
