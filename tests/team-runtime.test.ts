import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createAgentFacadeMetadata } from '../src/agent-facade.js'
import { appendTeamMailboxEvent, buildTeamMailboxDigest, readTeamMailboxEvents, recordTeamTaskCompletion } from '../src/team-runtime.js'

test('mailbox digest summarizes team events and agent-scoped unread state', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-team-runtime-'))

  try {
    appendTeamMailboxEvent(projectRoot, 'checkout', {
      type: 'member_completed',
      from: 'checkout-reviewer',
      to: 'team-lead',
      taskId: 'task-stale',
      summary: 'checkout-reviewer completed stale review',
      createdAt: '2026-03-17T23:59:00.000Z',
    })
    appendTeamMailboxEvent(projectRoot, 'checkout', {
      type: 'member_launched',
      from: 'checkout-reviewer',
      to: 'team-lead',
      taskId: 'task-review-1',
      summary: 'checkout-reviewer launched review',
      createdAt: '2026-03-18T00:00:00.000Z',
    })
    appendTeamMailboxEvent(projectRoot, 'checkout', {
      type: 'broadcast',
      from: 'team-lead',
      summary: 'Shared status update',
      content: 'Shared status update',
      createdAt: '2026-03-18T00:01:00.000Z',
    })
    appendTeamMailboxEvent(projectRoot, 'checkout', {
      type: 'shutdown_request',
      from: 'team-lead',
      to: 'checkout-reviewer',
      summary: 'Stop after current review',
      createdAt: '2026-03-18T00:02:00.000Z',
    })
    appendTeamMailboxEvent(projectRoot, 'checkout', {
      type: 'message',
      from: 'implementer',
      to: 'checkout-reviewer',
      summary: 'Need review on retry patch',
      createdAt: '2026-03-18T00:03:00.000Z',
    })

    const teamDigest = buildTeamMailboxDigest(projectRoot, 'checkout')
    assert.equal(teamDigest.teamName, 'checkout')
    assert.equal(teamDigest.agentName, null)
    assert.equal(teamDigest.totalEvents, 5)
    assert.equal(teamDigest.unreadLikeCount, 5)
    assert.equal(teamDigest.pendingShutdown, true)
    assert.deepEqual(teamDigest.decisionsNeeded, ['Stop after current review'])
    assert.deepEqual(teamDigest.directSummaries, [
      'Stop after current review',
      'Need review on retry patch',
    ])
    assert.deepEqual(teamDigest.broadcastSummaries, ['Shared status update'])
    assert.deepEqual(teamDigest.taskSummaries, ['checkout-reviewer launched review'])
    assert.equal(teamDigest.noiseSuppressedCount, 1)
    assert.deepEqual(teamDigest.latestSummaries, [
      'Stop after current review',
      'Need review on retry patch',
      'checkout-reviewer launched review',
      'Shared status update'
    ])

    const agentDigest = buildTeamMailboxDigest(projectRoot, 'checkout', {
      agentName: 'checkout-reviewer',
    })
    assert.equal(agentDigest.agentName, 'checkout-reviewer')
    assert.equal(agentDigest.totalEvents, 5)
    assert.equal(agentDigest.unreadLikeCount, 3)
    assert.equal(agentDigest.pendingShutdown, true)
    assert.deepEqual(agentDigest.decisionsNeeded, ['Stop after current review'])
    assert.deepEqual(agentDigest.directSummaries, [
      'Stop after current review',
      'Need review on retry patch',
    ])
    assert.deepEqual(agentDigest.broadcastSummaries, ['Shared status update'])
    assert.deepEqual(agentDigest.taskSummaries, ['checkout-reviewer launched review'])
    assert.equal(agentDigest.noiseSuppressedCount, 1)
    assert.deepEqual(agentDigest.latestSummaries, [
      'Stop after current review',
      'Need review on retry patch',
      'checkout-reviewer launched review',
      'Shared status update'
    ])
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('team completion notifications target the parent agent when available', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-parent-notify-'))

  try {
    const metadata = createAgentFacadeMetadata({
      agentId: 'agent-sub-2',
      agentType: 'reviewer',
      description: 'Review patch',
      prompt: 'Review patch for regressions only.',
      runInBackground: true,
      model: null,
      cwd: projectRoot,
      taskType: 'read',
      name: 'checkout-reviewer',
      teamName: 'checkout',
      roleKey: 'review',
      executor: 'codex',
      lineage: {
        parentAgentId: 'agent-parent',
        rootAgentId: 'agent-root',
        depth: 1,
        sourceKind: 'subagent',
        roleName: 'review',
      },
      collaborationContract: {
        sourceKind: 'subagent',
        contextBudget: 'minimal',
      },
    })

    recordTeamTaskCompletion({
      projectRoot,
      metadata,
      task: {
        taskId: 'task-parent-1',
        title: 'Review patch',
        instructions: 'Review patch',
        taskType: 'read',
        workspaceMode: 'shared',
        status: 'succeeded',
        workspacePath: projectRoot,
        blackboardVersion: 1,
        acpxSessionName: 'task-parent-1',
        tmuxSession: 'cco-test',
        tmuxWindow: 'task-parent-1',
        tmuxPane: '%1',
        resultSummary: null,
        resultPayloadPath: null,
        errorCode: null,
        errorMessage: null,
        createdAt: '2026-03-18T00:00:00.000Z',
        updatedAt: '2026-03-18T00:01:00.000Z',
        startedAt: '2026-03-18T00:00:10.000Z',
        finishedAt: '2026-03-18T00:01:00.000Z',
      },
      handoff: {
        schemaVersion: 1,
        kind: 'cco-task-handoff',
        generatedAt: '2026-03-18T00:01:00.000Z',
        task: {
          taskId: 'task-parent-1',
          title: 'Review patch',
          taskType: 'read',
          workspaceMode: 'shared',
          workspacePath: projectRoot,
          blackboardVersion: 1,
        },
        outcome: {
          status: 'succeeded',
          summary: 'Patch review completed without new findings.',
          errorCode: null,
          errorMessage: null,
        },
        changes: {
          changedFiles: [],
          patchPath: null,
        },
        verification: [],
        openQuestions: [],
        followUpSuggestions: [],
        continuation: {
          summary: 'No new regressions found.',
          recommendedNextPrompt: 'Continue only if needed.',
          contextPaths: [],
        },
        collaboration: {
          sourceKind: 'subagent',
          contextBudget: 'minimal',
          parentAgentId: 'agent-parent',
          rootAgentId: 'agent-root',
          depth: 1,
          parentNotification: {
            recipientAgentId: 'agent-parent',
            taskId: 'task-parent-1',
            handoffPath: path.join(projectRoot, '.cco/tasks/task-parent-1/handoff.json'),
            status: 'succeeded',
            summary: 'review succeeded: Patch review completed without new findings.',
            changedFiles: [],
            openQuestions: [],
            followUpSuggestions: [],
            continuationSummary: 'No new regressions found.',
            recommendedNextPrompt: 'Continue only if needed.',
            resumeHint: {
              resumable: false,
              nextAction: 'Inspect the compact handoff and continue orchestration from the parent agent.',
            },
          },
          resumeHint: {
            resumable: false,
            nextAction: 'Inspect the compact handoff and continue orchestration from the parent agent.',
          },
        },
        context: {
          sharedContextManifestPath: null,
          resultPath: path.join(projectRoot, '.cco/tasks/task-parent-1/result.json'),
          summaryPath: path.join(projectRoot, '.cco/tasks/task-parent-1/summary.md'),
          progressPath: path.join(projectRoot, '.cco/tasks/task-parent-1/progress.ndjson'),
          agentEventsPath: path.join(projectRoot, '.cco/tasks/task-parent-1/agent-events.ndjson'),
          paneLogPath: path.join(projectRoot, '.cco/tasks/task-parent-1/pane.log'),
          statusPath: path.join(projectRoot, '.cco/tasks/task-parent-1/status.json'),
          handoffPath: path.join(projectRoot, '.cco/tasks/task-parent-1/handoff.json'),
        },
      },
      summary: 'Patch review completed without new findings.',
      status: 'succeeded',
    })

    const mailbox = readTeamMailboxEvents(projectRoot, 'checkout', {
      agentName: 'agent-parent',
    })
    const digest = buildTeamMailboxDigest(projectRoot, 'checkout', {
      agentName: 'agent-parent',
    })

    assert.equal(mailbox.length, 1)
    assert.equal(mailbox[0].to, 'agent-parent')
    assert.equal(mailbox[0].summary, 'review succeeded: Patch review completed without new findings.')
    assert.deepEqual(digest.parentNotifications, [
      {
        eventId: mailbox[0].eventId,
        from: 'checkout-reviewer',
        to: 'agent-parent',
        taskId: 'task-parent-1',
        status: 'succeeded',
        summary: 'review succeeded: Patch review completed without new findings.',
        handoffPath: path.join(projectRoot, '.cco/tasks/task-parent-1/handoff.json'),
        changedFiles: [],
        openQuestions: [],
        followUpSuggestions: [],
        continuationSummary: 'No new regressions found.',
        recommendedNextPrompt: 'Continue only if needed.',
        resumeHint: {
          resumable: false,
          nextAction: 'Inspect the compact handoff and continue orchestration from the parent agent.',
        },
        createdAt: mailbox[0].createdAt,
      },
    ])
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})

test('mailbox digest suppresses resolved shutdown noise after a response arrives', () => {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'cco-team-runtime-shutdown-noise-'))

  try {
    appendTeamMailboxEvent(projectRoot, 'checkout', {
      type: 'shutdown_request',
      from: 'team-lead',
      to: 'checkout-reviewer',
      summary: 'Stop after current review',
      requestId: 'shutdown-1',
      createdAt: '2026-03-18T00:00:00.000Z',
    })
    appendTeamMailboxEvent(projectRoot, 'checkout', {
      type: 'shutdown_response',
      from: 'checkout-reviewer',
      to: 'team-lead',
      summary: 'Stopping after the current review',
      requestId: 'shutdown-1',
      approve: true,
      createdAt: '2026-03-18T00:01:00.000Z',
    })
    appendTeamMailboxEvent(projectRoot, 'checkout', {
      type: 'message',
      from: 'implementer',
      to: 'checkout-reviewer',
      summary: 'Need review on retry patch',
      createdAt: '2026-03-18T00:02:00.000Z',
    })

    const digest = buildTeamMailboxDigest(projectRoot, 'checkout', {
      agentName: 'checkout-reviewer',
    })

    assert.equal(digest.pendingShutdown, false)
    assert.deepEqual(digest.decisionsNeeded, [])
    assert.deepEqual(digest.pendingShutdownSummaries, [])
    assert.deepEqual(digest.directSummaries, ['Need review on retry patch'])
    assert.deepEqual(digest.latestSummaries, ['Need review on retry patch'])
  } finally {
    rmSync(projectRoot, { recursive: true, force: true })
  }
})
