# Claude/Codex 紧密适配协作实施计划

**更新日期：** 2026-03-19

**状态：** 替代早期“从零搭建 orchestrator”的 bootstrap 实现清单。本文现在聚焦于一个更现实也更高价值的目标：

> **让 Claude 继续作为唯一编排者，让 Codex 成为可持久、可观测、可恢复的执行子系统，并在协议、生命周期与协作体验上尽量贴近原生多 agent 运行时。**

相关背景文档：

- `docs/codex-findings-and-alignment.md`
- `docs/claude-codex-alignment-implementation-roadmap.md`

---

## 1. 文档目的

本文回答五个问题：

1. 我们说的“Claude/Codex 紧密适配”到底指什么
2. 当前仓库已经实现了哪些关键协作能力
3. 还差哪些环节，导致它仍然是“高质量 facade”而非“更接近原生 runtime”
4. 接下来应该按什么顺序推进
5. 每一阶段完成后，如何判断它真的达到了预期

本文不是一次性功能清单，也不是历史脚手架回放。它是后续迭代此项目时的主实施文档。

---

## 2. 顶层目标

### 2.1 我们真正要做的事

构建一个独立的 MCP stdio server，使 Claude Code 能够：

- 用 Claude 风格的 `Agent` 协作表面发起委派
- 用 Codex 作为真正执行任务的 worker substrate
- 在 `.cco/` 下持久化状态、handoff、日志与团队运行时数据
- 在 `tmux` 中提供可观测的运行面
- 在 mixed-team 场景中同时支持 `claude` / `codex` / `human` executor
- 通过 digest-first、capsule-first、compact handoff 维持 token discipline

### 2.2 成功标准

当该项目达到目标状态时，调用方应感受到的是：

- “我在和一个类原生 agent collaboration runtime 交互”
- 而不是“我在轮询一个被包装过的 task runner”

### 2.3 明确不做的事

我们不追求：

- 逐字复刻 Anthropic 或 OpenAI 私有内部实现
- 克隆私有 transcript/session/epoch 基础设施
- 让 raw tmux 日志或 raw mailbox 成为默认交互面
- 让 Codex 反过来承担顶层编排职责
- 让每个子任务都在 prompt 中重放整段历史上下文

我们的目标是：

- **行为边界尽量对齐**
- **内部实现保持外部项目可维护**

---

## 3. 设计边界与核心原则

### 3.1 Claude-facing，Codex-backed

最重要的边界是：

- Claude-facing API 与 orchestration semantics 是第一优先级
- Codex 提供执行、并发 worker、批处理与 durable result substrate

换句话说：

- Claude 决定“派给谁、什么时候继续、什么时候升级上下文、什么时候再拆任务”
- Codex 负责“执行、产出结果、返回 compact handoff、保留足够恢复证据”

### 3.2 Protocol and lifecycle compatibility 优先于内部同构

这个项目的高价值不是“看起来像 Codex 的源码结构”，而是：

- 工具面像
- 生命周期语义像
- 协作元数据像
- 恢复/继续/父子关系像

因此外部可见行为应尽量稳定：

- `Agent`
- `AgentStatus`
- `AgentWait`
- `AgentResult`
- `AgentEvents`
- `TeamContext`
- `TeammateMailbox`
- `MailboxDigest`
- `SendMessage`

### 3.3 Durable artifacts 是事实来源

持久化文件，而不是 tmux pane 文本，应始终是事实来源。tmux 的职责是：

- 提供观察面
- 提供操作时的人类可见性

真正应被上层消费的，是：

- request metadata
- status snapshot
- lifecycle events
- normalized result
- handoff artifact
- summary artifact
- patch artifact

### 3.4 Lineage-first 协作模型

Agent hierarchy 不应只存在于 UI 里，而应存在于协议里。

因此所有关键协作流都应围绕以下字段构建：

- `agentId`
- `parentAgentId`
- `rootAgentId`
- `depth`
- `sourceKind`
- `roleKey`
- `contextBudget`

### 3.5 Token discipline 不是提示词技巧，而是系统策略

这个项目不应把 token 控制寄托在“worker 自觉少说点”。

应通过系统默认行为控制上下文体积：

- capsule-first
- digest-first
- compact continuation
- role-aware / source-aware budget policy
- 默认窄读取
- 默认不展开 raw blackboard / raw mailbox / raw logs

---

## 4. 当前实现基线

截至当前代码，项目已经从“task wrapper”演进到“协作语义明确的 facade”。

### 4.1 已经落地的能力

1. Claude 风格工具面已经存在并可用
2. `AgentSourceKind`、`AgentLineage`、`CollaborationContract` 已进入元数据层
3. lifecycle event 已包含 `source_kind`、`parent_agent_id`、`root_agent_id`、`depth`、`context_budget`
4. prompt 已采用 collaboration contract + capsule-first + digest-first 纪律
5. handoff 已包含 compact continuation、parent notification、resume hint
6. team runtime 已有 member registry、task list、mailbox、digest
7. role routing 已支持 `claude` / `codex` / `human`
8. mixed-team 流程已有实际测试覆盖

### 4.2 当前实现的关键特征

当前状态最准确的描述是：

- **task-backed core**
- **agent-native facade**
- **digest-aware team runtime**
- **Codex-backed worker substrate**

### 4.3 当前仍存在的核心缺口

当前还没有完全闭环的地方主要有四类：

1. **close 语义不完整**
   - 现在有 `closed` / `closed_reason` 映射
   - 但没有独立的 close control surface
2. **budget 仍偏元数据层**
   - 已影响 prompt 和部分 handoff
   - 但还没有成为贯穿 server/service/runtime 的系统级裁剪策略
3. **sourceKind 分叉仍偏浅**
   - `job_worker` 已有 prompt/handoff 压缩
   - 但 interactive subagent 与 batch worker 的 runtime 行为还没有深分流
4. **control plane 仍偏投影**
   - 现在更像“状态投影 + 协作记录”
   - 还不像“更接近原生的 agent control plane”

---

## 5. 目标协作模型

下面定义本项目未来应稳定呈现给 Claude 的协作模型。

### 5.1 角色分工

#### Claude

Claude 始终负责：

- 决定是否委派
- 决定派给哪个 role / executor
- 决定是否发布 shared context
- 决定何时读取 digest、何时深挖 raw artifact
- 决定何时 resume、re-dispatch、escalate 或结束

#### Codex

Codex 负责：

- 执行边界明确的任务
- 在隔离或共享 workspace 中工作
- 输出 compact 结果
- 形成 handoff、summary、patch、events 等可恢复工件
- 在 team runtime 中作为可观测 worker 存在

### 5.2 AgentSourceKind 语义

本项目中 `AgentSourceKind` 不是注释字段，而是行为分叉依据。

#### `direct`

- 顶层直接委派的 agent
- 通常没有父 agent
- 可以视为 Claude 当前主流程的直接执行扩展

#### `subagent`

- 交互式子 agent
- 必须保留 parent/child lineage
- 必须支持 resume、parent notification、digest-aware coordination

#### `team_member`

- 团队中存在但并非由本 orchestrator 启动的成员
- 主要用于 team runtime 可见性与 mixed-team 路由表达

#### `job_worker`

- 批处理或窄任务 worker
- 目标是极小 prompt、极小 handoff、极少 team coordination
- 默认不暴露交互式团队元数据

### 5.3 Team runtime 模型

Team runtime 目标上应包含四个持久化视图：

1. `config.json`
   - 团队目标
   - lead
   - member registry
   - 成员协作元数据
2. `task-list.json`
   - 任务分配
   - 执行状态
   - handoff 路径
3. `mailbox.ndjson`
   - 直接消息
   - 广播
   - shutdown 请求与响应
   - task completion 摘要
4. `digest`
   - 面向调用方的压缩投影
   - 不是额外真相源，而是 mailbox 的摘要读法

### 5.4 Handoff 模型

每个 delegated agent 完成后，至少应形成以下层级：

1. `result.json`
   - 原始结构化结果
2. `handoff.json`
   - 标准化 continuation + collaboration contract
3. `summary.md`
   - 供人类快速阅读
4. `patch.diff`
   - 仅写任务且确有修改时存在

其中 `handoff.json` 是最重要的接力接口，必须足够紧凑，使 Claude 不需要重读整段历史即可继续编排。

### 5.5 Observability 模型

运行时应同时满足两类观察需求：

#### 人类观察

- tmux session/window/pane 可见
- pane header 体现 task / team / role / executor / artifact 路径

#### 程序观察

- status snapshot
- agent events
- handoff/result/summary
- team mailbox digest

原则是：

- **程序默认读 artifact**
- **人类按需看 tmux**

---

## 6. 目标工具协作面

### 6.1 `Agent`

职责：

- 统一 spawn / resume / route 三种入口
- 接收 `name`、`team_name`、`role_key`、`executor`、`mode`、`task_type` 等 Claude 风格输入
- 返回 agent identity、collaboration summary、tmux 元数据与后续查询句柄

未来增强点：

- 增加独立 close 语义对接
- 更明确区分 resumed-completed、resumed-running、routed

### 6.2 `AgentStatus`

职责：

- 返回当前 agent 的运行状态
- 必须直接暴露 lineage、context budget、terminal/resumable/closed 语义

未来增强点：

- 补充更明确的 terminal classification
- 增加 close-specific state

### 6.3 `AgentWait`

职责：

- 等待 terminal state
- 若完成，返回 agent-native completion payload
- 若超时，返回保留 orchestration 所需的状态视图

未来增强点：

- 更细分 timeout reason
- 更明确区分“超时但仍运行”和“真正 terminal”

### 6.4 `AgentResult`

职责：

- 返回 normalized handoff/result payload
- 提供 compact continuation digest
- 提供 collaboration summary 和 parent notification

### 6.5 `AgentEvents`

职责：

- 提供稳定生命周期事件流
- 不要求上层解析 pane log

### 6.6 `TeamContext`

职责：

- 返回 team member registry、task list、mailbox path、digest

未来增强点：

- 按 role/source/budget 提供更细粒度的默认裁剪

### 6.7 `TeammateMailbox`

职责：

- 支持 `full` 与 `digest` 两种模式
- 允许 agent/task/role 范围过滤

原则：

- `digest` 应成为默认消费路径
- `full` 只在 digest 说明有必要时才读

### 6.8 `MailboxDigest`

职责：

- 返回 compact、决策导向的 mailbox 摘要
- 提供 pending shutdown、direct summaries、broadcast summaries、task summaries、noise suppression

### 6.9 `SendMessage`

职责：

- 支持 direct message、broadcast、shutdown_response
- 提供协作中必要但紧凑的沟通入口

原则：

- 只允许 concise、high-signal coordination
- 不允许它变成“把整段思考过程倒进 mailbox”

---

## 7. 关键协作流程

### 7.1 交互式 subagent 流程

适用场景：

- review
- verify
- investigate
- synthesize
- 需要与父 agent 形成明确接力关系的 implement 子任务

流程：

1. Claude 调用 `Agent`
2. orchestrator 归一化 metadata、lineage、context budget
3. service 选择 workspace 与 shared context version
4. worker-runner 生成 prompt，强调 digest-first/capsule-first
5. Codex 执行任务并返回 compact `CCO_RESULT_JSON`
6. orchestrator 写入 result/handoff/summary/events
7. team runtime 写入 member completion 与 parent-facing mailbox event
8. Claude 通过 `AgentWait` 或 `AgentResult` 接手

关键要求：

- 必须保留 `parentAgentId`
- 必须产出 parent notification
- 必须保留 resumability 判断

### 7.2 窄任务 job worker 流程

适用场景：

- 大任务拆成多个极小子任务
- 批处理检查
- 单点改动
- CSV/job fan-out

流程：

1. Claude 以 `job_worker` 语义发起委派
2. prompt suppress team metadata
3. worker 只读必要 capsule / handoff
4. handoff 压缩为最小 continuation
5. Claude 消费结果后决定是否继续派下一批

关键要求：

- 默认不读 roster
- 默认不读 mailbox history
- 默认不做无必要协调

### 7.3 Mixed-team 路由流程

适用场景：

- 某些 role 由 Claude 原生承担
- 某些 role 交给 Codex
- 某些步骤必须让人类执行

流程：

1. role routing 决定 executor
2. 若 executor=`codex`，启动外部 worker
3. 若 executor=`claude`，返回 routed payload，提示 Claude 本地承接
4. 若 executor=`human`，返回 routed payload，提示用户介入
5. team runtime 仍保留成员与任务投影

关键要求：

- 不强迫 orchestrator 持有 Claude-native execution
- 仍要把团队语义表达出来

### 7.4 失败与恢复流程

失败时不应只返回“failed”。

必须同时给出：

- `closed` / `closed_reason`
- `resumable`
- compact `resume_hint`
- enough handoff context for parent continuation

恢复路径应至少支持：

1. 读取 compact handoff
2. 决定 resume 还是 re-dispatch
3. 若为 job worker，则更偏向 narrow redispatch
4. 若为 subagent，则更偏向 parent-led resume / redispatch decision

### 7.5 父子 completion notification 流程

当 subagent 完成时：

- handoff 内应产出 `parentNotification`
- team mailbox completion event 应优先投递给 parent agent
- 若无 parent，则回退到 `team-lead`

这一步是让 Claude 能做增量决策，而非重新扫描团队状态的关键。

### 7.6 关闭与 shutdown 流程

这是当前最明显未完成的流程。

目标状态应为：

1. agent 可以被显式 close
2. close 与 terminal completion 可区分
3. close 后的 resumability 明确
4. mailbox digest 能优先反映 pending shutdown / shutdown response

---

## 8. 分阶段实施计划

下面的阶段顺序，以“先稳协议，再补控制面，再做深分流”为原则。

### Phase 1：协议收口与文档统一

**目标：** 让当前已实现的 facade 成为稳定基线。

**主要工作：**

- 统一 README、skill、examples、implementation docs 的表述
- 移除仍指向 bootstrap 架构的过时文案
- 让 implementation doc 与当前代码现实对齐
- 锁定测试中的 agent-native 返回结构断言

**重点文件：**

- `README.md`
- `skills/claude-codex-orchestrator/SKILL.md`
- `examples/claude-code/codex-worker-agent.md`
- `tests/server.test.ts`
- `tests/prompt-builder.test.ts`
- 本文档

**验收标准：**

- 文档不再把项目描述成“待搭建脚手架”
- 所有对外文档都以当前工具面和协作模型为准

### Phase 2：补齐 close / shutdown control surface

**目标：** 从“terminal state mapping”升级到“显式 close 语义”。

**主要工作：**

- 增加 `AgentClose` 或等价工具入口
- 定义 close 后的状态模型：
  - closed
  - terminal
  - resumable
  - close reason
- 将 shutdown request/response 更完整地接入 team runtime 与 mailbox digest
- 明确 close 对 parent notification 与 resume 行为的影响

**重点文件：**

- `src/server.ts`
- `src/service.ts`
- `src/team-runtime.ts`
- `src/types.ts`
- `tests/server.test.ts`
- `tests/team-runtime.test.ts`

**验收标准：**

- 调用方能显式 close 一个 agent
- close 与 succeeded/failed/cancelled 在协议上明确区分
- digest 能正确反映 pending shutdown

### Phase 3：context budget 策略化下沉

**目标：** 让 `contextBudget` 从标签变成系统执行策略。

**主要工作：**

- 明确 roleKey 默认 budget
- 明确 sourceKind 默认 budget
- server/team tools 根据 budget 返回不同粒度的上下文
- prompt builder 与 handoff builder 按 budget 分层输出
- 将 `minimal` 做成真正默认保守读法，而不只是提示词建议

**重点文件：**

- `src/agent-facade.ts`
- `src/prompt-builder.ts`
- `src/result-handoff.ts`
- `src/server.ts`
- `src/team-runtime.ts`

**验收标准：**

- `review` / `verify` 默认 minimal
- `investigate` / `synthesize` 默认 balanced
- `job_worker` 默认比 interactive subagent 更严格
- budget 不仅体现在 prompt 文本，还体现在返回结构裁剪上

### Phase 4：interactive subagent 与 job worker 深分流

**目标：** 让两类委派路径在 runtime 行为上真正分开。

**主要工作：**

- 在 service/server/runtime 中按 `sourceKind` 分叉策略
- interactive subagent 路径强化：
  - parent lineage
  - mailbox coordination
  - resume / close
- job worker 路径强化：
  - minimal metadata
  - compact result contract
  - no unnecessary coordination
- 区分 completion payload 形状与 continuation 默认值

**重点文件：**

- `src/service.ts`
- `src/server.ts`
- `src/result-handoff.ts`
- `src/team-runtime.ts`
- `src/prompt-builder.ts`

**验收标准：**

- `job_worker` 不再携带不必要的 interactive baggage
- `subagent` completion 更适合父 agent 直接消费

### Phase 5：digest-first 成为默认协作入口

**目标：** 让 mailbox digest 成为团队协作的主入口，而不是辅助信息。

**主要工作：**

- 强化 digest 排序规则
- 优先 direct / shutdown / task-relevant event
- 增强 stale/noise suppression
- 视需要引入更多 digest mode
- 在 prompt 与 examples 中统一“先读 digest，再决定是否扩展”

**重点文件：**

- `src/team-runtime.ts`
- `src/server.ts`
- `src/prompt-builder.ts`
- `tests/team-runtime.test.ts`
- `tests/server.test.ts`

**验收标准：**

- 大多数 team coordination 场景无需读取 full mailbox
- Claude 在常规编排轮次中主要消费 digest

### Phase 6：更强的 parent-child 协作闭环

**目标：** 让 parent/child coordination 更像真正的协作运行时。

**主要工作：**

- 标准化 parent completion notification 结构
- 在 team runtime completion event 中保留更强 parent-facing 数据
- 强化 `resume_context` 的稳定性
- 让 Claude 能基于 parent notification 做增量决策，而非再扫全局状态

**重点文件：**

- `src/result-handoff.ts`
- `src/team-runtime.ts`
- `src/server.ts`
- `tests/server.test.ts`
- `tests/result-handoff.test.ts`

**验收标准：**

- subagent 完成后，父 agent 能只读 compact handoff + parent notification 就继续决策

### Phase 7：回归验证与操作体验打磨

**目标：** 确保“适配更紧”没有换来系统脆弱性。

**主要工作：**

- 保持 `pnpm test` 与 `pnpm build` 绿灯
- 增加真实 smoke 场景：
  - interactive subagent
  - batch job worker
  - routed claude teammate
  - routed human teammate
  - close / shutdown
  - resume terminal / non-terminal agent
- 校验 `.cco/` 工件布局稳定
- 校验 tmux 观察面与 artifact 事实来源一致

**验收标准：**

- 功能、协议、observability、恢复能力都能通过 smoke check

---

## 9. 文件级职责分工

为了避免后续演进时职责漂移，保持以下边界：

### `src/agent-facade.ts`

职责：

- 归一化 Claude-facing agent metadata
- 建模 lineage、sourceKind、collaboration contract
- 写入 synthetic lifecycle events

不应承担：

- 调度逻辑
- team runtime 决策

### `src/server.ts`

职责：

- 工具注册
- 输入校验
- 构建 Claude-facing 返回 payload
- 维持外部协议稳定

不应承担：

- 业务状态持久化细节
- worker 执行细节

### `src/service.ts`

职责：

- 调度编排
- workspace policy
- dispatch / wait / cancel / reconcile

### `src/team-runtime.ts`

职责：

- 团队控制面投影
- member registry
- task list
- mailbox
- digest

### `src/prompt-builder.ts`

职责：

- 把 collaboration contract 转换成 worker-facing prompt discipline

### `src/result-handoff.ts`

职责：

- 结果标准化
- continuation contract
- collaboration record
- parent notification
- resume hint

---

## 10. 验收标准

### 10.1 协议层

必须满足：

- `Agent` 能稳定返回 name/team/role/executor/lineage/contextBudget
- `AgentStatus` / `AgentWait` / `AgentResult` 能稳定返回 terminal/resumable/closed 语义
- `TeamContext` / `MailboxDigest` / `TeammateMailbox` 的字段在测试中被锁定

### 10.2 协作层

必须满足：

- subagent completion 能形成 parent-facing compact notification
- job worker 与 interactive subagent 的默认行为明显不同
- mixed-team routing 不破坏 team runtime 的一致性

### 10.3 Token 层

必须满足：

- minimal-budget worker 不默认展开 raw reference
- digest-first 成为默认协作路径
- continuation 始终足够短，适合下一轮编排直接消费

### 10.4 可运维层

必须满足：

- `.cco/` 工件结构稳定
- tmux pane 和 artifact 路径一致
- worker 丢失、失败、取消、恢复都有清晰状态

---

## 11. 风险与约束

### 11.1 最大风险

最大的工程风险不是“实现不出来”，而是：

- 外部表面越来越像 agent runtime
- 内部却仍然是松散 task helper
- 最终导致语义看似丰富、行为却不稳定

所以每次增强都应问：

- 这是在增加真实可依赖语义
- 还是只是在增加更多返回字段

### 11.2 需要持续防止的退化

必须持续防止以下退化：

- prompt 重新开始堆原始上下文
- team runtime 变成“越写越多的台账”
- mailbox 变成长文本垃圾桶
- job worker 和 subagent 再次收敛成同一路径
- 上层重新依赖 pane log 而非 normalized artifact

---

## 12. 最终判断标准

当下面这句话成立时，这份计划就算完成了：

> Claude 可以像使用一个近似原生的多 agent 协作系统那样使用这个 orchestrator，而 Codex 在底层承担执行与结果交接；调用方默认消费的是紧凑、可恢复、可决策的协议数据，而不是杂乱的任务日志和运行时副产物。

在那之前，本项目的演进优先级应始终是：

1. 协议稳定
2. 生命周期语义清晰
3. token 成本可控
4. mixed-team 协作可持续
5. close / resume / parent-notify 真正可用

