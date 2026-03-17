import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

import { WorkspacePlanError, planWorkspace } from '../src/workspace.js'

function createDirectory(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix))
}

function createCommittedGitRepo(): string {
  const directory = createDirectory('cco-workspace-git-')
  writeFileSync(path.join(directory, 'README.md'), '# demo\n')
  execFileSync('git', ['init'], { cwd: directory })
  execFileSync('git', ['config', 'user.name', 'Codex Test'], { cwd: directory })
  execFileSync('git', ['config', 'user.email', 'codex@example.com'], { cwd: directory })
  execFileSync('git', ['add', 'README.md'], { cwd: directory })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: directory })
  return directory
}

function createUnbornGitRepo(): string {
  const directory = createDirectory('cco-workspace-unborn-')
  writeFileSync(path.join(directory, 'README.md'), '# demo\n')
  writeFileSync(path.join(directory, 'draft.txt'), 'work in progress\n')
  execFileSync('git', ['init'], { cwd: directory })
  return directory
}

test('read tasks default to the shared project workspace', () => {
  const projectRoot = createDirectory('cco-workspace-read-')

  try {
    const plan = planWorkspace({
      projectRoot,
      taskId: 'task-100',
      taskType: 'read',
      allowSharedWriteFallback: false,
    })

    assert.equal(plan.workspaceMode, 'shared')
    assert.equal(plan.workspacePath, projectRoot)
    assert.deepEqual(plan.prepareCommands, [])
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('write tasks in git repos default to isolated worktrees', () => {
  const projectRoot = createCommittedGitRepo()

  try {
    const plan = planWorkspace({
      projectRoot,
      taskId: 'task-101',
      taskType: 'write',
      allowSharedWriteFallback: false,
    })

    assert.equal(plan.workspaceMode, 'isolated')
    assert.equal(plan.workspacePath, path.join(projectRoot, '.cco', 'worktrees', 'task-task-101'))
    assert.deepEqual(plan.prepareCommands, [
      ['mkdir', '-p', path.join(projectRoot, '.cco', 'worktrees')],
      ['git', 'worktree', 'add', '--detach', path.join(projectRoot, '.cco', 'worktrees', 'task-task-101'), 'HEAD'],
    ])
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('write tasks in git repos without a resolvable HEAD use an isolated snapshot baseline', () => {
  const projectRoot = createUnbornGitRepo()

  try {
    const plan = planWorkspace({
      projectRoot,
      taskId: 'task-103',
      taskType: 'write',
      allowSharedWriteFallback: false,
    })

    assert.equal(plan.workspaceMode, 'isolated')
    assert.equal(plan.workspacePath, path.join(projectRoot, '.cco', 'worktrees', 'task-task-103'))
    assert.deepEqual(plan.prepareCommands, [
      ['mkdir', '-p', path.join(projectRoot, '.cco', 'worktrees')],
      [
        'rsync',
        '-a',
        '--exclude',
        '.git',
        '--exclude',
        '.cco',
        `${projectRoot}/`,
        `${path.join(projectRoot, '.cco', 'worktrees', 'task-task-103')}/`,
      ],
      ['git', 'init', '-b', 'snapshot-main', path.join(projectRoot, '.cco', 'worktrees', 'task-task-103')],
      ['git', '-C', path.join(projectRoot, '.cco', 'worktrees', 'task-task-103'), 'add', '-A'],
      [
        'git',
        '-C',
        path.join(projectRoot, '.cco', 'worktrees', 'task-task-103'),
        '-c',
        'user.name=Codex Snapshot',
        '-c',
        'user.email=codex-snapshot@example.invalid',
        'commit',
        '-m',
        'snapshot baseline',
        '--quiet',
        '--allow-empty',
      ],
    ])
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('write tasks in non-git repos are rejected unless fallback is explicitly allowed', () => {
  const projectRoot = createDirectory('cco-workspace-non-git-')

  try {
    assert.throws(
      () =>
        planWorkspace({
          projectRoot,
          taskId: 'task-102',
          taskType: 'write',
          allowSharedWriteFallback: false,
        }),
      (error: unknown) =>
        error instanceof WorkspacePlanError &&
        error.message.includes('isolated worktree')
    )

    const fallback = planWorkspace({
      projectRoot,
      taskId: 'task-102',
      taskType: 'write',
      allowSharedWriteFallback: true,
    })

    assert.equal(fallback.workspaceMode, 'shared')
    assert.equal(fallback.workspacePath, projectRoot)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})
