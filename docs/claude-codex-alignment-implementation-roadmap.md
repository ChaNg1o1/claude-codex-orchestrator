# Claude/Codex 深度对齐实现现状与路线图

**日期：** 2026-03-18

## 目标

本文聚焦实现层，不重复解释 Codex 的内部发现，而是直接回答三个问题：

1. 当前已经完成了哪些 Claude/Codex 对齐点
2. 现在还差什么
3. 后续应该按什么路线继续推进

相关背景分析见：

- `docs/codex-findings-and-alignment.md`

---

## 一、当前已完成的对齐点

### 1. Agent 元数据已经从“任务信息”升级为“协作协议”

已完成的关键结构升级位于：

- `src/types.ts`
- `src/agent-facade.ts`

当前已新增/引入的核心概念：

- `AgentSourceKind`
  - `direct`
  - `subagent`
  - `team_member`
  - `job_worker`
- `ContextBudgetPolicy`
  - `minimal`
  - `balanced`
  - `expanded`
- `AgentLineage`
  - `agentId`
  - `parentAgentId`
  - `rootAgentId`
  - `depth`
  - `sourceKind`
  - `roleName`
- `CollaborationContract`
  - `sourceKind`
  - `contextBudget`
  - `summaryPreference`
  - `defaultEscalationPath`

这意味着当前系统已经不再只是“把 Codex 任务包装成 Claude Agent”，而是开始显式建模：

- 这个 agent 是谁
- 它从哪里来
- 它和谁有父子关系
- 它默认该消耗多少上下文预算
- Claude 与 Codex 之间应该交换什么级别的信息

这一步是最关键的对齐基础。

---

### 2. Lifecycle 事件已经具备更接近原生协作系统的语义

已完成修改位于：

- `src/agent-facade.ts`

目前 synthetic lifecycle events 已新增以下字段：

- `source_kind`
- `parent_agent_id`
- `root_agent_id`
- `depth`
- `context_budget`

这带来的好处是：

- 外部调用方不需要只靠 `taskId` 和日志推断 agent 身份
- `AgentStatus` / `AgentEvents` 的消费者可以直接理解 subagent 层级
- 后续实现 resume / close / parent notification 时，协议面已经有足够信息

这一步本质上是在把当前事件流从“任务状态流”往“协作状态流”推进。

---

### 3. Prompt 已经明显向 token-efficient delegation 收敛

已完成修改位于：

- `src/prompt-builder.ts`

当前 prompt 的主要变化：

#### 从旧的“展开上下文”转向新的“协作合同”

现在 prompt 会显式告诉 worker：

- Team
- Agent
- Canonical role
- Executor
- Source kind
- Agent depth
- Context budget
- Parent agent

这比旧式堆大量 team runtime 路径和背景信息更接近真正的协作协议。

#### 强化 capsule-first 读取纪律

现在 prompt 明确强调：

- 默认使用 capsule summary 和 handoff summary
- 只有不足时才升级到 raw artifact
- 优先窄读取和定向搜索
- 不主动读长日志和原始 blackboard

这直接服务于 token 效率目标。

#### 强化 compact continuation 约束

现在 prompt 已明确要求：

- 输出单行紧凑 JSON
- 只保留 Claude 下一步真正需要的字段
- verification 不粘贴长日志
- 中间状态保持简洁

这一步已经把 worker 输出从“尽量详细”改成了“足够继续即可”。

---

### 4. Handoff / continuation 已经收紧

已完成修改位于：

- `src/result-handoff.ts`

当前已经做到：

- `continuation.summary` 会收紧长度
- `recommendedNextPrompt` 更短、更面向续跑
- `contextPaths` 数量被压缩
- continuation 不再默认啰嗦解释整个任务历史

这意味着 Claude 在后续接手时：

- 更容易把 handoff 视为 continuation contract
- 不需要重新吞一遍整段上下文
- 更适合做多轮委派与接力

这是当前系统里最直接的 token 收益点之一。

---

### 5. Team runtime 已经开始从“台账”向“摘要投影”演进

已完成修改位于：

- `src/team-runtime.ts`
- `src/server.ts`

当前已经具备：

#### team member 侧的结构化协作字段

`TeamRuntimeMember` 已加入：

- `sourceKind`
- `parentAgentId`
- `rootAgentId`
- `depth`
- `contextBudget`

这让 team runtime 不再只是：

- 谁在跑
- tmux pane 在哪

而是开始能表达：

- 这个成员在协作层级中的位置
- 它应该如何读取上下文

#### mailbox digest 能力

已实现：

- `buildTeamMailboxDigest()`

并且已经接入：

- `TeamContext`
- `TeammateMailbox`

这意味着现在调用方可以优先消费：

- 近期摘要
- 需要决策的事件
- unread-like 事件数量

而不是默认读完整 mailbox event history。

这一步是非常重要的 token 优化入口。

---

### 6. 服务端工具层已经开始输出更适合协作的摘要信息

已完成修改位于：

- `src/server.ts`

当前体现为：

- `TeamContext` 返回 `mailbox_digest`
- `TeammateMailbox` 返回 `digest`

也就是说，MCP 层现在已经不仅能返回原始数据，还能返回压缩视图。

这是后续把上层 agent 使用习惯从“读原始事件流”迁移到“读摘要”的关键过渡点。

---

## 二、当前还差什么

虽然核心方向已经站稳，但离“深度对齐且无缝协作”还差几层。

---

### 1. 还有一部分测试没有完全同步到新 prompt 契约

当前最直接的遗留问题是：

- `tests/prompt-builder.test.ts` 还残留旧 prompt 文案断言

这些失败并不说明实现有问题，而是说明测试还在匹配旧式文案，例如：

- `Teammate context:`
- `Team config:`
- `Task list:`
- `Mailbox:`
- `Plan mode required: yes`

而现在的 prompt 已经切换成更精简的新合同表达。

**这是短期最容易收尾的问题。**

---

### 2. Team runtime 仍然更偏“投影”，还不是完整 control plane

当前 team runtime 已经有：

- member registry
- task list
- mailbox
- digest

但它仍然主要是：

- 状态投影
- 协作记录
- 查询接口

它还不是类似 Codex 那种更强的控制面。

目前仍然缺少的能力包括：

- 明确的 parent completion notification 机制
- 更接近原生的 close / resume 语义闭环
- agent-native state transitions，而不是主要依赖 task terminal state
- 更细的 child depth / source-kind 驱动行为

换句话说：

- 现在我们已经把“协作语义”放进来了
- 但 runtime 调度核心还没有完全围绕这些语义重构

---

### 3. `AgentStatus` / `AgentWait` / `AgentResult` 还可以更 agent-native

当前这些接口已经比以前更好了，但还可以继续增强：

#### 还缺的方向

- 直接返回 lineage 视图
- 明确区分 `closed`、`resumable`、`terminal`、`timed_out`
- 对 parent/child relationship 提供更明确的摘要字段
- 在结果中给出更稳定的 continuation digest，而不是主要依赖 handoff 原文

目前这些接口仍然带明显的 “task-backed facade” 痕迹。

这没错，但离“足够像原生 agent system”还差一步。

---

### 4. mailbox digest 目前只是生成了，还没有成为默认消费路径

现在已经能生成 digest，也已经能从工具返回 digest。

但还差两件事：

#### 其一：prompt 层和调用习惯默认走 digest-first

虽然 prompt 已经强调 `TeammateMailbox`，但还没有明确做到：

- 默认优先读 digest
- 只有必要时再请求完整消息列表

#### 其二：digest 规则还不够强

当前 digest 主要是：

- totalEvents
- unreadLikeCount
- decisionsNeeded
- latestSummaries

未来还应补：

- role-aware filtering
- task-aware filtering
- direct-vs-broadcast distinction
- shutdown/request pending indicator
- stale/noise suppression

也就是说，digest 现在是可用版本，但不是最终版本。

---

### 5. 还没有完全把 prompt/context budget 变成 role-aware runtime policy

当前已经有：

- `ContextBudgetPolicy`
- role 默认 budget 推断

但这还只是元数据和 prompt 文本层。

真正的下一步应该是：

- `review` / `verify` 默认严格 minimal
- `investigate` / `synthesize` 默认 balanced
- `implement` 可按任务类型分层
- `job_worker` 默认 minimal

并且这些预算不仅体现在 prompt，还体现在：

- 返回哪些 team context 字段
- 默认读哪些 shared context capsule
- continuation 中保留多少上下文路径

现在做了一半，离完整执行策略还差一层。

---

### 6. 还没有把“交互式 subagent”和“批处理 worker”完全分层

当前已经引入了：

- `AgentSourceKind`

这是正确方向。

但 runtime 层还没有全面按 source kind 分叉行为。

未来应该更明确地区分：

#### interactive subagent

- 更强调 parent lineage
- 更强调 mailbox / coordination
- 更强调 wait / resume / close

#### job worker

- 更强调 compact prompt
- 更强调 strict result contract
- 更强调 minimal context
- 更强调 durable result reporting

如果不继续分层，后面会出现：

- 一套模型承载两种完全不同的 delegation 场景
- 导致 prompt 和 lifecycle 语义越来越混

---

## 三、后续 roadmap

下面给出建议的推进顺序。

---

### Phase 1：测试与协议收口

**目标：** 先把当前已落地的协作协议稳定下来。

#### 任务

1. 全量同步 `tests/prompt-builder.test.ts` 到新 prompt 契约
2. 检查 `tests/server.test.ts` 中 team/mailbox 返回结构是否需要补 digest 断言
3. 检查 `tests/service.test.ts` 中 team member 新字段是否需要补断言
4. 为 `mailbox_digest` 新增单测

#### 产出

- 新 prompt 合同固定下来
- digest 成为稳定 API 组成部分
- 当前这轮改造形成清晰基线

#### 优先级

**最高**

因为这一步风险最低、收益直接，并且可以把当前变更稳定住。

---

### Phase 2：Agent-native 状态模型增强

**目标：** 让 facade 更接近真正的 agent runtime，而不只是 task 外壳。

#### 任务

1. 扩展 `AgentStatus` 输出：
   - lineage
   - context budget
   - resumable
   - terminal kind
2. 扩展 `AgentResult` 输出：
   - continuation digest
   - compact collaboration summary
3. 扩展 `AgentWait` 输出：
   - timed out reason
   - terminal classification
4. 在 task terminal state 之外，增加更明确的 synthetic agent terminal semantics

#### 产出

- 上层调用方更少依赖 task 细节
- agent 工具使用体验更接近 Claude/Codex 原生协作模式

#### 优先级

**高**

这是从“语义已建模”走向“接口已像原生”的关键一步。

---

### Phase 3：digest-first 团队协作

**目标：** 把 mailbox digest 变成团队协作的默认入口。

#### 任务

1. 优化 `buildTeamMailboxDigest()`：
   - direct message 优先
   - shutdown request 优先
   - task-related event 优先
   - stale/noise suppression
2. 给 `TeammateMailbox` 增加更明确的 digest mode 或 compact mode
3. 在 prompt builder 里进一步强调：
   - 先读 digest，再读消息
4. 视需要增加独立的 `MailboxDigest` tool

#### 产出

- mailbox 从“原始事件流”变成“默认摘要入口”
- 大幅减少协作轮次中的无效 token 消耗

#### 优先级

**高**

这是多 agent/token 效率的直接收益点。

---

### Phase 4：role-aware context budget 策略化

**目标：** 把 context budget 从元数据升级为执行策略。

#### 任务

1. 为不同 `roleKey` 明确默认 budget policy
2. 为不同 `sourceKind` 明确默认 budget policy
3. 让 `buildTaskPrompt()` 按 budget 动态裁剪：
   - roster 展示数量
   - shared context 展示粒度
   - execution guidance 强弱
4. 让 handoff 输出也按 budget 收紧

#### 产出

- minimal / balanced / expanded 不再只是标签
- 真正影响 prompt、context 和 handoff 体积

#### 优先级

**高**

这是 token 效率从“设计意图”变成“系统默认行为”的关键。

---

### Phase 5：interactive subagent 与 job worker 的语义分叉

**目标：** 明确区分两类 delegated execution。

#### 任务

1. 在 runtime 路径上按 `AgentSourceKind` 分叉行为
2. interactive subagent 更强调：
   - parent relationship
   - wait / close / resume
   - mailbox coordination
3. job worker 更强调：
   - strict compact prompt
   - strict result contract
   - minimal context
   - no unnecessary team metadata
4. 让 result/handoff 格式也按 source kind 分层

#### 产出

- 系统不会再用一套行为硬套所有 delegation 模式
- 后续扩展复杂协作和大批量 worker 都更稳

#### 优先级

**中高**

这是架构清晰度提升的重要步骤，但比前几阶段略大。

---

### Phase 6：补齐更接近原生的 resume / close / parent-notify 语义

**目标：** 让当前 facade 更接近真正的 agent collaboration runtime。

#### 任务

1. 明确 close 后的可恢复状态语义
2. 增强 resume 的数据面说明
3. 增加 parent completion notification 的标准化摘要
4. 让 subagent 完成后自动生成更适合父 agent 消费的 compact notification

#### 产出

- 多 agent 接力的体验更像真正的协作系统
- Claude 作为 orchestrator 更容易做增量决策

#### 优先级

**中高**

在前几阶段稳定后，这会是下一层自然演进。

---

## 四、推荐的执行顺序

如果只按投入产出比排序，建议顺序如下：

1. **Phase 1**：测试与协议收口
2. **Phase 3**：digest-first 团队协作
3. **Phase 4**：role-aware context budget 策略化
4. **Phase 2**：Agent-native 状态模型增强
5. **Phase 5**：subagent / job worker 分叉
6. **Phase 6**：resume / close / parent-notify 深化

原因：

- 先把现在的协议和测试收稳
- 再继续拿最大 token 收益
- 最后再深入 runtime 语义细节

---

## 五、结论

当前实现已经完成了最重要的一步：

> **把 Claude/Codex 对齐目标从“任务兼容”提升到了“协作协议兼容”。**

已经落地的关键变化包括：

- lineage
- source kind
- context budget
- collaboration contract
- compact handoff
- mailbox digest
- capsule-first prompt discipline

现在还差的主要不是方向，而是：

- 测试收口
- digest-first 默认化
- budget 策略化
- 更强的 agent-native lifecycle 语义

换句话说：

- **架子已经搭起来了**
- **接下来是把它做厚、做稳、做省 token**
