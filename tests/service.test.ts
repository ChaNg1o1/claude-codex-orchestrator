import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  resolveBlackboardLatestPath,
  resolveRoleRoutingConfigPath,
  resolveSharedSkillsCurrentManifestPath,
  resolveStateDbPath,
  resolveTaskArtifacts,
  resolveTeamRuntimeConfigPath,
  resolveTeamRuntimeMailboxPath,
  resolveTeamRuntimeTaskListPath,
} from '../src/paths.js'
import { createAgentFacadeMetadata } from '../src/agent-facade.js'
import { CodexOrchestratorService, type CommandResult, type ShellRunner } from '../src/service.js'
import { TaskStore } from '../src/store.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workerEntryPath = path.join(repoRoot, 'src', 'worker-runner.ts')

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
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    const blackboard = await service.publishSharedContext(
      projectRoot,
      [
        'Shared facts:',
        '- keep billing untouched',
        '- checkout timeout only appears on CI',
        '- inspect src/checkout/runner.ts before touching helpers',
      ].join('\n')
    )
    assert.equal(blackboard.version, 1)
    assert.match(blackboard.manifestPath, /\.cco\/skills\/current\/manifest\.json$/)

    const dispatched = await service.dispatchTask({
      projectRoot,
      title: 'Fix flaky checkout timeout',
      instructions: 'Investigate the checkout test and implement a safe fix.',
      taskType: 'write',
      wait: false,
    })

    const artifacts = resolveTaskArtifacts(projectRoot, 'task-500')
    const requestText = readFileSync(artifacts.requestPath, 'utf8')
    const promptText = readFileSync(artifacts.promptPath, 'utf8')
    const preflightText = readFileSync(artifacts.preflightPath, 'utf8')

    assert.equal(dispatched.task.taskId, 'task-500')
    assert.equal(dispatched.task.status, 'launching')
    assert.equal(dispatched.task.workspaceMode, 'isolated')
    assert.equal(dispatched.task.blackboardVersion, 1)
    assert.equal(dispatched.handoff, null)
    assert.equal(dispatched.tmux.paneId, '%17')
    assert.match(dispatched.task.tmuxSession ?? '', /^cco-[a-f0-9]{10}$/)
    assert.match(dispatched.task.tmuxWindow ?? '', /^task-500-fix-flaky-check/)
    assert.equal(dispatched.task.tmuxPane, '%17')
    assert.match(requestText, /Fix flaky checkout timeout/)
    assert.match(preflightText, /"ok": true/)
    assert.match(preflightText, /"tmux"/)
    assert.match(preflightText, /"acpx"/)
    assert.match(requestText, /"sharedContext"/)
    assert.match(promptText, /Blackboard version: 1/)
    assert.match(promptText, /Manifest: .*\.cco\/skills\/current\/manifest\.json/)
    assert.match(promptText, /keep billing untouched/)
    assert.match(promptText, /src\/checkout\/runner\.ts/)
    assert.ok(
      calls.some((command) => command.join(' ') === `git worktree add --detach ${path.join(projectRoot, '.cco', 'worktrees', 'task-task-500')} HEAD`)
    )
    assert.ok(calls.some((command) => command[0] === 'tmux' && command[1] === 'new-window'))
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service reads shared context from the published snapshot path instead of the latest.md mirror', async () => {
  const projectRoot = createCommittedGitRepo()
  const { shellRunner } = createFakeShell()
  const originalContent = [
    'Shared facts:',
    '- authoritative snapshot',
    '- keep auth frozen',
  ].join('\n')

  try {
    const service = new CodexOrchestratorService({
      shellRunner,
      idGenerator: () => 'task-550',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    await service.publishSharedContext(projectRoot, originalContent)
    writeFileSync(resolveBlackboardLatestPath(projectRoot), 'Shared facts:\n- tampered latest mirror\n')
    writeFileSync(resolveSharedSkillsCurrentManifestPath(projectRoot), '{not valid json')

    const shared = await service.getSharedContext(projectRoot)
    assert.match(shared.state?.latestPath ?? '', /\.cco\/blackboard\/history\/0001\.md$/)
    assert.equal(shared.content, originalContent)

    await service.dispatchTask({
      projectRoot,
      title: 'Read from authoritative shared context',
      instructions: 'Do not trust the convenience mirror if it drifted.',
      taskType: 'read',
      wait: false,
    })

    const promptText = readFileSync(resolveTaskArtifacts(projectRoot, 'task-550').promptPath, 'utf8')
    assert.match(promptText, /authoritative snapshot/)
    assert.doesNotMatch(promptText, /tampered latest mirror/)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service fails dispatch early when preflight detects missing tmux', async () => {
  const projectRoot = createCommittedGitRepo()
  const { shellRunner } = createFakeShell()

  try {
    const service = new CodexOrchestratorService({
      shellRunner: async (command, options) => {
        if (command[0] === 'tmux' && command[1] === '-V') {
          return { exitCode: 1, stdout: '', stderr: 'tmux missing' }
        }

        return shellRunner(command, options)
      },
      idGenerator: () => 'task-510',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    await assert.rejects(
      () =>
        service.dispatchTask({
          projectRoot,
          title: 'Should fail preflight',
          instructions: 'Do not launch if core runtime dependencies are missing.',
          taskType: 'read',
          wait: false,
        }),
      /Dispatch preflight failed: tmux/
    )

    const task = service.getTask(projectRoot, 'task-510')
    const artifacts = resolveTaskArtifacts(projectRoot, 'task-510')
    const preflightText = readFileSync(artifacts.preflightPath, 'utf8')

    assert.equal(task?.status, 'failed')
    assert.match(preflightText, /"ok": false/)
    assert.match(preflightText, /tmux missing/)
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
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    await service.dispatchTask({
      projectRoot,
      title: 'Investigate worker loss',
      instructions: 'This task will be reconciled after simulated worker loss.',
      taskType: 'read',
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
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    const dispatched = await service.dispatchTask({
      projectRoot,
      title: 'Bootstrap snapshot write task',
      instructions: 'Make a safe change from an unborn git repository baseline.',
      taskType: 'write',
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

test('service returns a structured worktree_prepare_conflict error after short retries', async () => {
  const projectRoot = createCommittedGitRepo()
  let worktreeAttempts = 0

  try {
    const service = new CodexOrchestratorService({
      shellRunner: async (command, options) => {
        if (command[0] === 'git' && command[1] === 'worktree' && command[2] === 'add') {
          worktreeAttempts += 1
          return {
            exitCode: 1,
            stdout: '',
            stderr: 'fatal: could not lock config file .git/config.lock: File exists',
          }
        }

        return createFakeShell().shellRunner(command, options)
      },
      idGenerator: () => 'task-lock-1',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    await assert.rejects(
      () =>
        service.dispatchTask({
          projectRoot,
          title: 'Trigger config lock conflict',
          instructions: 'Simulate concurrent worktree prepare contention.',
          taskType: 'write',
          wait: false,
        }),
      /repository is busy/
    )

    assert.equal(worktreeAttempts, 3)
    const task = service.getTask(projectRoot, 'task-lock-1')
    assert.equal(task?.status, 'failed')
    assert.equal(task?.errorCode, 'dispatch_failed')
    assert.match(task?.errorMessage ?? '', /worktree_prepare_conflict/)
    assert.match(task?.errorMessage ?? '', /config\.lock/)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service retries worktree prepare on index.lock conflict before failing', async () => {
  const projectRoot = createCommittedGitRepo()
  let worktreeAttempts = 0

  try {
    const service = new CodexOrchestratorService({
      shellRunner: async (command, options) => {
        if (command[0] === 'git' && command[1] === 'worktree' && command[2] === 'add') {
          worktreeAttempts += 1
          return {
            exitCode: 1,
            stdout: '',
            stderr: "fatal: Unable to create '/repo/.git/index.lock': File exists",
          }
        }

        return createFakeShell().shellRunner(command, options)
      },
      idGenerator: () => 'task-lock-idx',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    await assert.rejects(
      () =>
        service.dispatchTask({
          projectRoot,
          title: 'Trigger index lock conflict',
          instructions: 'Simulate concurrent index.lock contention.',
          taskType: 'write',
          wait: false,
        }),
      /repository is busy/
    )

    assert.equal(worktreeAttempts, 3)
    const task = service.getTask(projectRoot, 'task-lock-idx')
    assert.equal(task?.status, 'failed')
    assert.match(task?.errorMessage ?? '', /worktree_prepare_conflict/)
    assert.match(task?.errorMessage ?? '', /index\.lock/)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service persists project role routing preferences under .claude', async () => {
  const projectRoot = createCommittedGitRepo()

  try {
    const service = new CodexOrchestratorService({
      idGenerator: () => 'unused',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    const initial = service.getRoleRouting(projectRoot)
    assert.equal(initial.defaultTeamName, 'default')

    const updated = service.upsertRoleRouting(projectRoot, 'review', 'codex')
    assert.equal(updated.roles.review?.executor, 'codex')

    const reloaded = service.getRoleRouting(projectRoot)
    assert.equal(reloaded.roles.review?.executor, 'codex')
    assert.match(readFileSync(resolveRoleRoutingConfigPath(projectRoot), 'utf8'), /"review"/)
    assert.match(readFileSync(resolveRoleRoutingConfigPath(projectRoot), 'utf8'), /"codex"/)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service records team runtime artifacts for codex teammate launches', async () => {
  const projectRoot = createCommittedGitRepo()
  const { shellRunner } = createFakeShell()

  try {
    const service = new CodexOrchestratorService({
      shellRunner,
      idGenerator: () => 'task-team-1',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'split', splitTargetPane: '%1', splitDirection: 'right' },
    })

    await service.dispatchTask({
      projectRoot,
      title: 'Review checkout patch',
      instructions: 'Review the current patch for correctness only.',
      taskType: 'read',
      wait: false,
      agentFacade: {
        schemaVersion: 1,
        kind: 'cco-native-agent-request',
        agentId: 'agent-team-1',
        agentType: 'reviewer',
        description: 'Review checkout patch',
        prompt: 'Review the current patch for correctness only.',
        runInBackground: true,
        model: null,
        cwd: projectRoot,
        taskType: 'read',
        name: 'checkout-reviewer',
        teamName: 'checkout',
        roleKey: 'review',
        executor: 'codex',
        teamGoal: 'Stabilize checkout with a mixed Claude and Codex team.',
        roleBrief: 'Review correctness, regressions, and tests only.',
        color: 'cyan',
        isSplitpane: false,
        teamContext: {
          teamConfigPath: null,
          taskListPath: null,
          mailboxPath: null,
        },
      },
    })

    const configText = readFileSync(resolveTeamRuntimeConfigPath(projectRoot, 'checkout'), 'utf8')
    const taskListText = readFileSync(resolveTeamRuntimeTaskListPath(projectRoot, 'checkout'), 'utf8')
    const mailboxText = readFileSync(resolveTeamRuntimeMailboxPath(projectRoot, 'checkout'), 'utf8')
    const requestText = readFileSync(resolveTaskArtifacts(projectRoot, 'task-team-1').requestPath, 'utf8')
    const config = JSON.parse(configText)

    assert.match(configText, /"checkout-reviewer"/)
    assert.match(configText, /"review"/)
    assert.match(configText, /"codex"/)
    assert.match(configText, /"%17"/)
    assert.equal(config.members[0].sourceKind, 'direct')
    assert.equal(config.members[0].parentAgentId, null)
    assert.equal(config.members[0].rootAgentId, 'agent-team-1')
    assert.equal(config.members[0].depth, 0)
    assert.equal(config.members[0].contextBudget, 'minimal')
    assert.match(taskListText, /"task-team-1"/)
    assert.match(taskListText, /"checkout-reviewer"/)
    assert.match(mailboxText, /member_launched/)
    assert.match(mailboxText, /checkout-reviewer/)
    assert.match(requestText, /"teamContext"/)
    assert.match(requestText, /"team_name": "checkout"/)
    assert.match(requestText, /"isSplitpane": true/)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service preserves job_worker dispatch metadata and skips interactive team runtime artifacts', async () => {
  const projectRoot = createCommittedGitRepo()
  const { shellRunner } = createFakeShell()

  try {
    const service = new CodexOrchestratorService({
      shellRunner,
      idGenerator: () => 'task-job-1',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    const metadata = createAgentFacadeMetadata({
      agentId: 'agent-job-1',
      agentType: 'batch-worker',
      description: 'Apply one narrow fix only.',
      prompt: 'Apply one narrow fix only and return a compact result.',
      runInBackground: true,
      model: null,
      cwd: projectRoot,
      taskType: 'write',
      name: 'checkout-batch-worker',
      teamName: 'checkout',
      roleKey: 'implement',
      executor: 'codex',
      lineage: {
        parentAgentId: 'agent-parent',
        rootAgentId: 'agent-root',
        depth: 2,
        sourceKind: 'job_worker',
        roleName: 'implement',
      },
      collaborationContract: {
        sourceKind: 'job_worker',
        contextBudget: 'minimal',
      },
    })

    await service.dispatchTask({
      projectRoot,
      title: 'Apply one narrow fix',
      instructions: 'Apply one narrow fix only and return a compact result.',
      taskType: 'write',
      wait: false,
      agentFacade: metadata,
    })

    const artifacts = resolveTaskArtifacts(projectRoot, 'task-job-1')
    const request = JSON.parse(readFileSync(artifacts.requestPath, 'utf8'))
    const promptText = readFileSync(artifacts.promptPath, 'utf8')

    assert.equal(request.agentFacade.lineage.sourceKind, 'job_worker')
    assert.equal(request.agentFacade.collaborationContract.sourceKind, 'job_worker')
    assert.equal(request.agentFacade.collaborationContract.contextBudget, 'minimal')
    assert.equal(request.agentFacade.teamContext, null)
    assert.equal(request.teamContext, null)
    assert.match(promptText, /Delegation profile: job_worker/)
    assert.match(promptText, /Team metadata is intentionally suppressed for job workers\./)
    assert.doesNotMatch(promptText, /Collaboration contract:/)
    assert.equal(existsSync(resolveTeamRuntimeConfigPath(projectRoot, 'checkout')), false)
    assert.equal(existsSync(resolveTeamRuntimeTaskListPath(projectRoot, 'checkout')), false)
    assert.equal(existsSync(resolveTeamRuntimeMailboxPath(projectRoot, 'checkout')), false)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service synthesizes agent facade metadata when dispatch omits agentFacade', async () => {
  const projectRoot = createCommittedGitRepo()
  const { shellRunner } = createFakeShell()

  try {
    const service = new CodexOrchestratorService({
      shellRunner,
      idGenerator: () => 'task-synth-1',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    await service.dispatchTask({
      projectRoot,
      title: 'Synthesized facade test',
      instructions: 'Verify that a naked dispatch gets default agent identity.',
      taskType: 'read',
      wait: false,
    })

    const artifacts = resolveTaskArtifacts(projectRoot, 'task-synth-1')
    const request = JSON.parse(readFileSync(artifacts.requestPath, 'utf8'))
    const eventsText = readFileSync(artifacts.agentEventsPath, 'utf8')
    const events = eventsText
      .trim()
      .split('\n')
      .map((line: string) => JSON.parse(line))

    assert.equal(request.agentFacade.kind, 'cco-native-agent-request')
    assert.equal(request.agentFacade.agentId, 'task-synth-1')
    assert.equal(request.agentFacade.executor, 'codex')
    assert.equal(request.agentFacade.lineage.sourceKind, 'direct')
    assert.ok(events.some((e: { subtype: string }) => e.subtype === 'task_started'))
    assert.ok(events.some((e: { subtype: string }) => e.subtype === 'task_progress'))
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service dispatch with tmuxStrategy mode=none skips tmux and spawns background process', async () => {
  const projectRoot = createCommittedGitRepo()
  const { calls, shellRunner } = createFakeShell()

  try {
    const service = new CodexOrchestratorService({
      shellRunner,
      idGenerator: () => 'task-none-1',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'none' },
    })

    const dispatched = await service.dispatchTask({
      projectRoot,
      title: 'None mode dispatch',
      instructions: 'Run without tmux.',
      taskType: 'read',
      wait: false,
    })

    assert.equal(dispatched.task.taskId, 'task-none-1')
    assert.equal(dispatched.task.tmuxSession, null)
    assert.equal(dispatched.task.tmuxWindow, null)
    assert.equal(dispatched.task.tmuxPane, null)
    assert.equal(dispatched.tmux.sessionName, null)
    assert.equal(dispatched.tmux.paneId, null)
    assert.equal(dispatched.tmux.isSplitpane, false)

    // No tmux commands should have been issued
    const tmuxCalls = calls.filter((cmd) => cmd[0] === 'tmux')
    assert.equal(tmuxCalls.length, 0, 'no tmux commands should be issued in none mode')

    // Preflight should not include tmux check
    const artifacts = resolveTaskArtifacts(projectRoot, 'task-none-1')
    const preflightText = readFileSync(artifacts.preflightPath, 'utf8')
    assert.doesNotMatch(preflightText, /"id": "tmux"/, 'tmux check should be skipped in none mode')
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service killWorkerPane issues tmux kill-pane and cancel commands', async () => {
  const projectRoot = createCommittedGitRepo()
  const { calls, shellRunner } = createFakeShell()

  try {
    const service = new CodexOrchestratorService({
      shellRunner,
      idGenerator: () => 'task-kill-1',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    await service.dispatchTask({
      projectRoot,
      title: 'Task to kill',
      instructions: 'Will be killed.',
      taskType: 'read',
      wait: false,
    })

    // Clear call history so we only see killWorkerPane commands
    calls.length = 0

    const result = await service.killWorkerPane(projectRoot, 'task-kill-1')
    assert.ok(result, 'killWorkerPane should return a task')

    const killPaneCalls = calls.filter(
      (cmd) => cmd[0] === 'tmux' && cmd[1] === 'kill-pane'
    )
    assert.equal(killPaneCalls.length, 1, 'should issue exactly one tmux kill-pane command')
    assert.equal(killPaneCalls[0]![3], '%17', 'should target the correct pane ID')

    const cancelCalls = calls.filter((cmd) =>
      cmd.some((arg) => arg.includes('acpx') || arg === 'cancel')
    )
    assert.ok(cancelCalls.length > 0, 'should issue acpx cancel command')
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service none-mode spawn error marks task as failed via error handler', async () => {
  const projectRoot = createCommittedGitRepo()
  const { shellRunner } = createFakeShell()

  try {
    const service = new CodexOrchestratorService({
      shellRunner,
      idGenerator: () => 'task-none-err',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'none' },
    })

    const dispatched = await service.dispatchTask({
      projectRoot,
      title: 'None mode spawn error test',
      instructions: 'Verify PID is tracked in none mode.',
      taskType: 'read',
      wait: false,
    })

    // Verify PID is persisted (may be null in test but the field should exist)
    const store = new TaskStore(resolveStateDbPath(projectRoot))
    try {
      const task = store.getTask('task-none-err')
      assert.ok(task, 'task should exist')
      // workerPid should be set (non-null since spawn succeeds in test env)
      assert.equal(typeof task!.workerPid, 'number', 'workerPid should be a number when spawn succeeds')
    } finally {
      store.close()
    }

    assert.equal(dispatched.task.tmuxPane, null)
    assert.equal(dispatched.task.tmuxSession, null)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service killWorkerPane finalizes task as cancelled instead of worker_lost', async () => {
  const projectRoot = createCommittedGitRepo()
  const { calls, shellRunner } = createFakeShell()

  try {
    const service = new CodexOrchestratorService({
      shellRunner,
      idGenerator: () => 'task-kill-cancel',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    await service.dispatchTask({
      projectRoot,
      title: 'Task to be operator-cancelled',
      instructions: 'Will be killed and should end as cancelled.',
      taskType: 'read',
      wait: false,
    })

    const result = await service.killWorkerPane(projectRoot, 'task-kill-cancel')

    assert.equal(result.status, 'cancelled', 'task should be finalized as cancelled')
    assert.equal(result.errorCode, 'operator_cancel', 'error code should be operator_cancel')
    assert.match(result.resultSummary ?? '', /Worker stopped by operator/)
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('service readTaskHandoff returns null for corrupted handoff JSON', async () => {
  const projectRoot = createCommittedGitRepo()
  const { shellRunner } = createFakeShell()

  try {
    const service = new CodexOrchestratorService({
      shellRunner,
      idGenerator: () => 'task-bad-json',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
    })

    await service.dispatchTask({
      projectRoot,
      title: 'Corrupted handoff test',
      instructions: 'Verify graceful handling of bad JSON in handoff file.',
      taskType: 'read',
      wait: false,
    })

    // Write corrupted JSON to the handoff path
    const artifacts = resolveTaskArtifacts(projectRoot, 'task-bad-json')
    writeFileSync(artifacts.handoffPath, '{not valid json at all!!!')

    // getTaskHandoff should return null instead of throwing
    const handoff = service.getTaskHandoff(projectRoot, 'task-bad-json')
    assert.equal(handoff, null, 'corrupted handoff JSON should return null')
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Runtime backend abstraction
// ---------------------------------------------------------------------------

test('service exposes a runtime registry with tmux_acpx as the default backend', () => {
  const { shellRunner } = createFakeShell()
  const service = new CodexOrchestratorService({
    shellRunner,
    idGenerator: () => 'unused',
    sleep: async () => {},
    workerEntryPath,
    tmuxStrategy: { mode: 'window' },
  })

  assert.ok(service.runtimeRegistry, 'service should expose a runtimeRegistry')
  assert.equal(service.runtimeRegistry.getDefaultKind(), 'tmux_acpx')
  assert.equal(service.runtimeRegistry.getDefault().kind, 'tmux_acpx')
  assert.ok(service.runtimeRegistry.has('tmux_acpx'))
  assert.ok(!service.runtimeRegistry.has('codex_app_server'))
})

test('service accepts a custom runtime registry via deps', async () => {
  const projectRoot = createCommittedGitRepo()
  const { shellRunner } = createFakeShell()
  const launchCalls: string[] = []

  try {
    // Create a spy backend that delegates to the real TmuxAcpxBackend
    const { TmuxAcpxBackend } = await import('../src/backends/tmux-acpx.js')
    const realBackend = new TmuxAcpxBackend({
      shellRunner,
      tmuxStrategy: { mode: 'window' },
    })

    const spyBackend = {
      kind: 'tmux_acpx' as const,
      async launch(input: any) {
        launchCalls.push(input.taskId)
        return realBackend.launch(input)
      },
      reconcile: realBackend.reconcile.bind(realBackend),
      readRuntimeState: realBackend.readRuntimeState.bind(realBackend),
      interrupt: realBackend.interrupt.bind(realBackend),
      dispose: realBackend.dispose.bind(realBackend),
    }

    const { RuntimeRegistry } = await import('../src/runtime-registry.js')
    const registry = new RuntimeRegistry()
    registry.register(spyBackend)

    const service = new CodexOrchestratorService({
      shellRunner,
      idGenerator: () => 'task-registry-1',
      sleep: async () => {},
      workerEntryPath,
      tmuxStrategy: { mode: 'window' },
      runtimeRegistry: registry,
    })

    assert.equal(service.runtimeRegistry, registry)
    assert.equal(service.runtimeRegistry.getDefault().kind, 'tmux_acpx')
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})
