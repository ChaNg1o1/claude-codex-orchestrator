import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { resolveTaskArtifacts } from '../src/paths.js'
import { CodexOrchestratorService, type CommandResult, type ShellRunner } from '../src/service.js'
import { TaskStore } from '../src/store.js'

function createCommittedGitRepo(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'cco-service-git-'))
  writeFileSync(path.join(directory, 'README.md'), '# demo\n')
  execFileSync('git', ['init'], { cwd: directory })
  execFileSync('git', ['config', 'user.name', 'Codex Test'], { cwd: directory })
  execFileSync('git', ['config', 'user.email', 'codex@example.com'], { cwd: directory })
  execFileSync('git', ['add', 'README.md'], { cwd: directory })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: directory })
  return directory
}

function createUnbornGitRepo(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'cco-service-unborn-git-'))
  writeFileSync(path.join(directory, 'README.md'), '# demo\n')
  writeFileSync(path.join(directory, 'draft.txt'), 'uncommitted snapshot\n')
  execFileSync('git', ['init'], { cwd: directory })
  return directory
}

function createFakeShell(): { calls: string[][]; shellRunner: ShellRunner } {
  const calls: string[][] = []

  return {
    calls,
    shellRunner: async (command): Promise<CommandResult> => {
      calls.push(command)

      if (command[0] === 'tmux' && command[1] === 'has-session') {
        return { exitCode: 1, stdout: '', stderr: 'missing' }
      }

      if (command[0] === 'tmux' && command[1] === 'display-message') {
        const target = command[4] ?? ''
        const [sessionName, windowName] = target.split(':')
        return {
          exitCode: 0,
          stdout: `${sessionName}\t${windowName}\t%17`,
          stderr: '',
        }
      }

      if (command[0] === 'acpx') {
        return { exitCode: 0, stdout: '', stderr: '' }
      }

      return { exitCode: 0, stdout: '', stderr: '' }
    },
  }
}

test('service publishes blackboard and dispatches a write task with durable artifacts', async () => {
  const projectRoot = createCommittedGitRepo()
  const { calls, shellRunner } = createFakeShell()

  try {
    const service = new CodexOrchestratorService({
      shellRunner,
      idGenerator: () => 'task-500',
      sleep: async () => {},
      workerEntryPath: '/opt/cco/dist/worker-runner.js',
      tmuxStrategy: { mode: 'window' },
    })

    const blackboard = await service.publishSharedContext(projectRoot, 'Shared facts:\n- keep billing untouched')
    assert.equal(blackboard.version, 1)

    const dispatched = await service.dispatchTask({
      projectRoot,
      title: 'Fix flaky checkout timeout',
      instructions: 'Investigate the checkout test and implement a safe fix.',
      taskType: 'write',
      allowSharedWriteFallback: false,
      wait: false,
    })

    const artifacts = resolveTaskArtifacts(projectRoot, 'task-500')
    const requestText = readFileSync(artifacts.requestPath, 'utf8')
    const promptText = readFileSync(artifacts.promptPath, 'utf8')

    assert.equal(dispatched.task.taskId, 'task-500')
    assert.equal(dispatched.task.status, 'launching')
    assert.equal(dispatched.task.workspaceMode, 'isolated')
    assert.equal(dispatched.task.blackboardVersion, 1)
    assert.equal(dispatched.tmux.paneId, '%17')
    assert.match(requestText, /Fix flaky checkout timeout/)
    assert.match(promptText, /Blackboard version: 1/)
    assert.match(promptText, /keep billing untouched/)
    assert.ok(
      calls.some((command) => command.join(' ') === `git worktree add --detach ${path.join(projectRoot, '.cco', 'worktrees', 'task-task-500')} HEAD`)
    )
    assert.ok(calls.some((command) => command[0] === 'tmux' && command[1] === 'new-window'))
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service reconciles a lost tmux worker into a failed task', async () => {
  const projectRoot = createCommittedGitRepo()
  const { shellRunner } = createFakeShell()

  try {
    const service = new CodexOrchestratorService({
      shellRunner: async (command) => {
        if (command[0] === 'tmux' && command[1] === 'display-message' && command[5] === '#{pane_id}') {
          return { exitCode: 1, stdout: '', stderr: 'missing pane' }
        }

        return shellRunner(command)
      },
      idGenerator: () => 'task-600',
      sleep: async () => {},
      workerEntryPath: '/opt/cco/dist/worker-runner.js',
      tmuxStrategy: { mode: 'window' },
    })

    await service.dispatchTask({
      projectRoot,
      title: 'Investigate worker loss',
      instructions: 'This task will be reconciled after simulated worker loss.',
      taskType: 'read',
      allowSharedWriteFallback: false,
      wait: false,
    })

    const store = new TaskStore(path.join(projectRoot, '.cco', 'state.sqlite'))
    try {
      store.transitionTask('task-600', 'running')
    } finally {
      store.close()
    }

    const reconciled = await service.reconcileTask(projectRoot, 'task-600')
    assert.equal(reconciled.status, 'failed')
    assert.equal(reconciled.errorCode, 'worker_lost')
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service dispatches write tasks from unborn git repos via isolated snapshot baselines', async () => {
  const projectRoot = createUnbornGitRepo()
  const { calls, shellRunner } = createFakeShell()

  try {
    const service = new CodexOrchestratorService({
      shellRunner,
      idGenerator: () => 'task-700',
      sleep: async () => {},
      workerEntryPath: '/opt/cco/dist/worker-runner.js',
      tmuxStrategy: { mode: 'window' },
    })

    const dispatched = await service.dispatchTask({
      projectRoot,
      title: 'Bootstrap snapshot write task',
      instructions: 'Make a safe change from an unborn git repository baseline.',
      taskType: 'write',
      allowSharedWriteFallback: false,
      wait: false,
    })

    const snapshotPath = path.join(projectRoot, '.cco', 'worktrees', 'task-task-700')

    assert.equal(dispatched.task.workspaceMode, 'isolated')
    assert.equal(dispatched.task.workspacePath, snapshotPath)
    assert.ok(
      calls.some(
        (command) =>
          command.join(' ') ===
          `rsync -a --exclude .git --exclude .cco ${projectRoot}/ ${snapshotPath}/`
      )
    )
    assert.ok(
      calls.some(
        (command) =>
          command.join(' ') ===
          `git init -b snapshot-main ${snapshotPath}`
      )
    )
    assert.ok(
      calls.some(
        (command) =>
          command.join(' ') ===
          `git -C ${snapshotPath} add -A`
      )
    )
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})
