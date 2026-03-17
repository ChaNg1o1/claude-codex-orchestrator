import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'

import { publishBlackboardSnapshot } from '../src/blackboard.js'
import { resolveTaskArtifacts } from '../src/paths.js'
import { buildTaskPrompt } from '../src/prompt-builder.js'

test('blackboard publication writes a versioned snapshot and refreshes latest.md', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-blackboard-'))

  try {
    const published = publishBlackboardSnapshot({
      projectRoot,
      version: 3,
      content: 'Shared facts:\n- API branch is frozen\n- reuse the existing auth helpers',
    })

    assert.equal(published.historyPath, path.join(projectRoot, '.cco', 'blackboard', 'history', '0003.md'))
    assert.equal(
      readFileSync(published.historyPath, 'utf8'),
      'Shared facts:\n- API branch is frozen\n- reuse the existing auth helpers'
    )
    assert.equal(
      readFileSync(path.join(projectRoot, '.cco', 'blackboard', 'latest.md'), 'utf8'),
      'Shared facts:\n- API branch is frozen\n- reuse the existing auth helpers'
    )
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('task prompt includes workspace policy, blackboard version, and output contract', () => {
  const artifacts = resolveTaskArtifacts('/tmp/demo-repo', 'task-200')
  const prompt = buildTaskPrompt({
    taskId: 'task-200',
    title: 'Investigate flaky checkout test',
    instructions: 'Find the source of nondeterminism and fix it safely.',
    taskType: 'write',
    workspaceMode: 'isolated',
    workspacePath: '/tmp/demo-repo/.cco/worktrees/task-task-200',
    blackboardVersion: 4,
    blackboardContent: 'Known facts:\n- Checkout timeout only appears on CI\n- Do not modify billing flows',
    artifacts,
  })

  assert.match(prompt, /Task ID: task-200/)
  assert.match(prompt, /Workspace mode: isolated/)
  assert.match(prompt, /\/tmp\/demo-repo\/\.cco\/worktrees\/task-task-200/)
  assert.match(prompt, /Blackboard version: 4/)
  assert.match(prompt, /Checkout timeout only appears on CI/)
  assert.match(prompt, /Do not modify billing flows/)
  assert.match(prompt, /You must not orchestrate other tasks or modify shared blackboard content\./)
  assert.match(prompt, /Write your final structured outcome to .*result\.json/)
  assert.match(prompt, /If you change files, summarize the exact edits and verification performed\./)
})
