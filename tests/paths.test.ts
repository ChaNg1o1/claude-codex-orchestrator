import test from 'node:test'
import assert from 'node:assert/strict'

import {
  resolveBlackboardDir,
  resolveBlackboardHistoryDir,
  resolveBlackboardLatestPath,
  resolveProjectControlDir,
  resolveRoleRoutingConfigPath,
  resolveSharedSkillsCurrentDir,
  resolveSharedSkillsCurrentManifestPath,
  resolveSharedSkillsDir,
  resolveSharedSkillsHistoryDir,
  resolveSharedSkillsVersionCapsulePath,
  resolveSharedSkillsVersionDir,
  resolveSharedSkillsVersionManifestPath,
  resolveStateDbPath,
  resolveTaskArtifacts,
  resolveTaskClosePath,
  resolveTaskDir,
  resolveTeamRuntimeConfigPath,
  resolveTeamRuntimeDir,
  resolveTeamRuntimeMailboxPath,
  resolveTeamRuntimeTaskListPath,
  resolveWorktreeDir,
} from '../src/paths.js'

test('project control paths are derived under .cco', () => {
  const projectRoot = '/tmp/demo-repo'

  assert.equal(resolveProjectControlDir(projectRoot), '/tmp/demo-repo/.cco')
  assert.equal(resolveStateDbPath(projectRoot), '/tmp/demo-repo/.cco/state.sqlite')
  assert.equal(resolveBlackboardDir(projectRoot), '/tmp/demo-repo/.cco/blackboard')
  assert.equal(
    resolveBlackboardHistoryDir(projectRoot),
    '/tmp/demo-repo/.cco/blackboard/history'
  )
  assert.equal(
    resolveBlackboardLatestPath(projectRoot),
    '/tmp/demo-repo/.cco/blackboard/latest.md'
  )
  assert.equal(resolveSharedSkillsDir(projectRoot), '/tmp/demo-repo/.cco/skills')
  assert.equal(resolveSharedSkillsCurrentDir(projectRoot), '/tmp/demo-repo/.cco/skills/current')
  assert.equal(resolveSharedSkillsHistoryDir(projectRoot), '/tmp/demo-repo/.cco/skills/history')
  assert.equal(resolveSharedSkillsVersionDir(projectRoot, 7), '/tmp/demo-repo/.cco/skills/history/0007')
  assert.equal(
    resolveSharedSkillsVersionManifestPath(projectRoot, 7),
    '/tmp/demo-repo/.cco/skills/history/0007/manifest.json'
  )
  assert.equal(
    resolveSharedSkillsVersionCapsulePath(projectRoot, 7, 'workflow'),
    '/tmp/demo-repo/.cco/skills/history/0007/capsules/workflow.md'
  )
  assert.equal(
    resolveSharedSkillsCurrentManifestPath(projectRoot),
    '/tmp/demo-repo/.cco/skills/current/manifest.json'
  )
  assert.equal(
    resolveRoleRoutingConfigPath(projectRoot),
    '/tmp/demo-repo/.claude/role-routing.json'
  )
  assert.equal(resolveTeamRuntimeDir(projectRoot, 'default'), '/tmp/demo-repo/.cco/teams/default')
  assert.equal(
    resolveTeamRuntimeConfigPath(projectRoot, 'default'),
    '/tmp/demo-repo/.cco/teams/default/config.json'
  )
  assert.equal(
    resolveTeamRuntimeTaskListPath(projectRoot, 'default'),
    '/tmp/demo-repo/.cco/teams/default/task-list.json'
  )
  assert.equal(
    resolveTeamRuntimeMailboxPath(projectRoot, 'default'),
    '/tmp/demo-repo/.cco/teams/default/mailbox.ndjson'
  )
})

test('task artifact paths are stable and colocated', () => {
  const projectRoot = '/tmp/demo-repo'
  const taskId = 'task-000123'

  assert.equal(
    resolveTaskDir(projectRoot, taskId),
    '/tmp/demo-repo/.cco/tasks/task-000123'
  )

  assert.deepEqual(resolveTaskArtifacts(projectRoot, taskId), {
    taskDir: '/tmp/demo-repo/.cco/tasks/task-000123',
    requestPath: '/tmp/demo-repo/.cco/tasks/task-000123/request.json',
    promptPath: '/tmp/demo-repo/.cco/tasks/task-000123/prompt.md',
    preflightPath: '/tmp/demo-repo/.cco/tasks/task-000123/preflight.json',
    progressPath: '/tmp/demo-repo/.cco/tasks/task-000123/progress.ndjson',
    agentEventsPath: '/tmp/demo-repo/.cco/tasks/task-000123/agent-events.ndjson',
    paneLogPath: '/tmp/demo-repo/.cco/tasks/task-000123/pane.log',
    statusPath: '/tmp/demo-repo/.cco/tasks/task-000123/status.json',
    resultPath: '/tmp/demo-repo/.cco/tasks/task-000123/result.json',
    handoffPath: '/tmp/demo-repo/.cco/tasks/task-000123/handoff.json',
    patchPath: '/tmp/demo-repo/.cco/tasks/task-000123/patch.diff',
    summaryPath: '/tmp/demo-repo/.cco/tasks/task-000123/summary.md',
  })
  assert.equal(
    resolveTaskClosePath(projectRoot, taskId),
    '/tmp/demo-repo/.cco/tasks/task-000123/close.json'
  )
})

test('worktree path is stable for a task', () => {
  const projectRoot = '/tmp/demo-repo'

  assert.equal(
    resolveWorktreeDir(projectRoot, 'task-000123'),
    '/tmp/demo-repo/.cco/worktrees/task-task-000123'
  )
})
