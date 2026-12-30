import { candidates, sameModel, ModelRoutes, notice, onModelFailure } from './model-routes.js'
import { randomUUID } from 'node:crypto'
import { digest, fileTools, nativeDelegation, readTools } from './experts.js'
import { expertPrompt, registerExperts, requestedExperts } from './expert-tools.js'
import { protectExpert } from './expert-guard.js'
import { allowedModels, automatic, dshSelection } from './expert-selection.js'

const blocked = (id, summary) => ({ id, status: 'blocked', summary })
const active = task => ['running', 'background'].includes(task.status)
// '@' cannot occur in a configured ID. The role exists only during delegation,
// never in the expert registry, grants, or cross-request resume history.
const general = {
  id: '@general', name: '通用子智能体', model: 'inherit', fallback: false, tools: fileTools,
  instructions: '只处理主 Agent 交付的本次任务。使用所给资料和本会话工作区文件。需要额外的数据或工具时向主 Agent 说明。',
}
const receipts = reports => '专家已经执行。仅汇总以下回执和阻塞项，不重复委派。\n' + JSON.stringify(reports)
const summaryOf = result => (result.output || []).filter(b => b.type === 'text')
  .map(b => b.text).join('\n').trim().slice(0, 12000)
  .replace(/\bsk-[\w-]{12,}|Bearer\s+\S+/gi, '[redacted]')

// Only identities reserved by the IM dispatcher participate in these listeners.
// A web host can have many unrelated root and child agents alive at once.
export class ExpertRuntime {
  constructor(ctx, hub) {
    this.ctx = ctx
    this.routes = new ModelRoutes(ctx)
    this.hub = hub
    this.children = new Map()
    this.parents = new WeakMap()
    ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
      const state = this.parents.get(agent)
      const decision = await next()
      if (!state?.requests.length || decision.kind !== 'enter' || state.started) return decision
      const user = decision.messages.findLast(m => m.source?.kind === 'user')
      if (!user) return decision
      state.started = true
      // Give the main Agent a chance to choose a route even for explicit
      // commands. Fixed experts and disabled selection keep eager dispatch.
      state.awaitingChoice = state.selectable && state.requests.some(request =>
        state.roles.some(role => role.id === request.id && automatic(role)))
      const text = state.awaitingChoice
        ? '本轮必须调用 delegate 委派给以下专家，可为未配置的专家选择 DSH 授权模型。专家 ID：' + JSON.stringify(state.requests.map(r => r.id))
        : receipts(await this.delegate(state.task, agent, state.requests, signal))
      const note = { type: 'text', text }
      return { ...decision, messages: decision.messages.map(m => m === user ? { ...m, content: [...m.content, note] } : m) }
    })
    this.writers = new Set()
    ctx.on('agent/created', ({ agent }) => {
      const run = this.children.get(agent.id)
      if (run) protectExpert(agent, run)
    })
    onModelFailure(ctx, ({agent, failure, provider}) => {
      const run = this.children.get(agent?.id)
      if (run && (!provider || provider === run.provider)) run.failure = failure
    })
    ctx.on('subagent/end', info => {
      const run = this.children.get(info.id)
      if (run) run.end.resolve({ stopReason: info.stopReason, output: info.lastAssistantMessage })
    })
  }

  bind(task, sessionId) {
    task.sessionId = sessionId
    if (task._expert) return
    const registry = this.hub.channels.get(task.conversation.channelId)?.registry
    if (!registry) return
    task._expert = { registry, account: registry.account, runs: new Map(), controller: new AbortController() }
  }

  mount(parent, task) {
    if (!task._expert) return
    const { registry } = task._expert
    const previous = this.parents.get(parent)
    if (previous) previous.dispose()
    else {
      parent.ctx.tools.restrict({ deny: nativeDelegation })
      parent.ctx.tools.guard(exec => {
        if (nativeDelegation.includes(exec.name)) return 'IM 会话仅允许通过 delegate 委派任务。'
      })
      parent.ctx.systemPrompt.section({
        name: 'im-bot:experts', order: 1215, interpolate: false,
        text: () => expertPrompt(this.parents.get(parent)),
      })
    }
    const owner = registry.isOwner(task.conversation)
    const roles = task._ackOnly ? [] : registry.list(task.conversation)
    const requests = task._ackOnly ? [] : task._requests ?? requestedExperts(task.command || '', roles, owner)
    const allowGeneral = !task._ackOnly && !requests.length
    const selectable = (allowGeneral || roles.some(automatic)) && allowedModels(this.ctx).length > 0
    const state = { task, owner, roles, requests, allowGeneral, selectable, models: () => allowedModels(this.ctx) }
    this.parents.set(parent, state)
    state.dispose = registerExperts(this, parent, state)
  }

  // At the DSH turn boundary, dispatch only requested experts the main Agent
  // omitted. An omitted choice uses the native default, never a guessed route.
  async finishRequests(parent, signal) {
    const state = this.parents.get(parent)
    if (!state?.awaitingChoice) return
    state.awaitingChoice = false
    const { task, requests } = state
    if (!active(task) || task._expert.rejected || signal.aborted) return
    const missing = requests.filter(({id}) => !task._expert.runs.has(id))
    if (missing.length) return receipts(await this.delegate(task, parent, missing, signal))
  }

  cancel(task) {
    task._expert?.controller.abort()
  }

  async delegate(task, parent, items, signal) {
    const state = task?._expert
    if (task._ackOnly || !state || !active(task) || task.sessionId !== parent.id || state.registry.account !== state.account) {
      throw new Error('当前任务没有专家委派权限')
    }
    if (!Array.isArray(items) || !items.length || items.length > 8) throw new Error('每次可委派 1 到 8 个任务')
    const mounted = this.parents.get(parent)
    const available = state.registry.list(task.conversation)
    const stop = state.controller.signal
    const abort = signal ? AbortSignal.any([stop, signal]) : stop
    return Promise.all(items.map(item => {
      const dynamic = item?.id === general.id
      if (dynamic && (mounted?.task !== task || !mounted.allowGeneral)) {
        return blocked(item.id, '本轮不允许通用委派，请使用指定的授权专家。')
      }
      const role = dynamic ? general : available.find(s => s.id === item?.id)
      if (!role || typeof item.task !== 'string' || !item.task.trim()) {
        state.rejected = '专家不可用或缺少任务'
        return blocked(item?.id, state.rejected)
      }
      // A configured expert runs once per job. Distinct general analyses can
      // run in parallel, but a repeated tool call returns the same receipt.
      const key = dynamic ? digest(item.task.trim()) : role.id
      if (!state.runs.has(key)) {
        const request = mounted?.requests.find(r => r.id === role.id)
        if (request) item = { ...item, ...request }
        const readOnly = (dynamic ? item.readOnly !== false : item.readOnly) ||
          /只(?:读|分析|看|评估|出方案)|不要(?:改|写|修改)|先(?:给我|出)方案/.test(task.command || '')
        const visible = new Set(parent.ctx.tools.getAll(parent).map(t => t.name))
        const allowed = new Set(role.tools.filter(t => visible.has(t) && (!readOnly || readTools.includes(t))))
        const writes = [...allowed].some(t => !readTools.includes(t))
        const record = dynamic ? general.id + '#' + (state.runs.size + 1) : role.id
        const start = () => this.run(task, parent, role, item, abort, allowed, writes, record)
        const work = writes && state.writeTail ? state.writeTail.then(start) : start()
        if (writes) state.writeTail = work
        state.runs.set(key, work)
      }
      return state.runs.get(key)
    }))
  }

  async run(task, parent, role, item, signal, allowed, writes, record) {
    const { registry, account } = task._expert
    const { id } = role
    const api = this.ctx.get('subagents')
    const dynamic = role === general
    const authorized = () => {
      if (!active(task) || registry.account !== account) return false
      if (!dynamic) return registry.list(task.conversation).some(r => r.id === id && digest(r) === digest(role))
      const state = this.parents.get(parent)
      return state?.task === task && state.allowGeneral && !task._ackOnly &&
        state.owner === registry.isOwner(task.conversation)
    }
    let selection
    if (automatic(role)) {
      try {
        selection = await dshSelection(this.ctx, item, signal)
      } catch {
        task._expert.rejected = '无法使用该专家模型，请核对 DSH 子智能体授权与思考强度。'
        return blocked(id, task._expert.rejected)
      }
    }
    const inherited = role.model === 'inherit' && !selection
    const current = parent.model?.current?.()
    const router = registry.models?.routes ?? this.routes
    const main = task._modelPlan
    const primary = inherited ? { ...current, ...(role.reasoningEffort ? {reasoningEffort:role.reasoningEffort} : {}) }
      : selection?.route ?? role.model
    let backups = role.fallback
    if (backups === 'inherit') {
      const shared = main?.backups ?? registry.models?.main?.fallback(task.conversation.channelId) ?? []
      backups = role.model === 'inherit' && main ? main.routes.slice(main.choice.index+1) : shared
    } else if (typeof backups === 'boolean') {
      // Preserve the original explicit "retry with parent" option, including a strength-only override.
      backups = backups && (!inherited || role.reasoningEffort) ? [current] : []
    }
    const routeList = role.fallback === true ? [primary,...backups] : candidates(primary,backups)
    if (!routeList.length) routeList.push(primary)
    const routes = routeList.map((r, index) => !(index === 0 && selection) && sameModel(r,current) && !r.reasoningEffort && current.reasoningEffort
      ? {...r,reasoningEffort:current.reasoningEffort} : r)
    const route = routes[0]
    const key = digest([account, task.conversationKey, task.conversation.kind, task.conversation.principal.id,
      task.workspace, role, [...allowed], route.provider, route.model, route.reasoningEffort])
    let fallback = false
    const log = (status, summary, childId) => {
      task.experts ??= {}
      task.experts[record] = { key, status, summary, childId, fallback, rootId: parent.id, time: Date.now() }
      this.hub.store.setTask(task.id, task)
      return { id, status, summary }
    }
    if (signal.aborted) return log('cancelled', '已停止。')
    if (!authorized()) return log('blocked', '专家配置或授权已变更。')
    const history = dynamic ? [] : this.hub.store.listTasks({ conversationKey: task.conversationKey }).reverse()
    const old = history.find(t => t.id !== task.id && t.experts?.[id]?.key === key && t.experts[id].childId)?.experts[id]
    if (writes && (this.writers.has(task.workspace) || old?.status === 'running')) {
      return log('blocked', '同一工作区仍有未确认结束的写任务，请先核实进度。')
    }
    if (!api?.startActivation) return log('blocked', '当前 DSH 未启用子 Agent 服务。')
    if (writes) this.writers.add(task.workspace)
    try {
      const previous = item.resume && old?.status === 'completed' && Date.now() - old.time < 10800000 ? old : null
      const prompt = [
        '你是受托专家 ' + role.name + '。只向主 Agent 返回实际结果、验证证据和阻塞项，不发消息，不委派，不代替用户授权。',
        !writes && '仅分析，不得修改文件或产生外部副作用。',
        role.description, role.instructions,
        previous && '之前的结果摘要（仅作参考）\n' + previous.summary,
        '本次任务\n' + item.task,
      ].filter(Boolean).join('\n\n')
      const run = { task, parent, api, allowed, signal, prompt, log, authorized, dynamic, permitted:selection?.permitted, dirty: false }
      // Keep the summary, but retry the configured route instead of resuming a fallback child.
      const resume = previous?.rootId === parent.id && !previous.fallback ? previous.childId : undefined
      let result
      let choice = await router.pick(routes)
      while (choice) {
        run.provider = choice.selection?.provider
        fallback = choice.index > 0
        const model = fallback && role.fallback === true ? undefined : !fallback && inherited
          ? (role.reasoningEffort ? {reasoningEffort:role.reasoningEffort} : undefined) : choice.selection
        const child = !fallback && resume || undefined
        try {
          try {
            result = await this.execute(run, model, child)
          } catch (err) {
            if (err.code !== 'NOT_RESUMABLE' || !child || run.accepted) throw err
            result = await this.execute(run, model)
          }
          if (result.stopReason !== 'error' || !run.failure) break
        } catch (err) {
          if (run.accepted || signal.aborted) throw err
          if (err.code === 'EXPERT_ROUTE_REVOKED') return log('blocked', 'DSH 模型授权已变更。')
          run.failure = err
        }
        const reason = router.fail(choice.selection,run.failure)
        if (!reason || run.dirty || signal.aborted || !authorized()) break
        choice = await router.pick(routes,choice.index+1,reason)
      }
      if (!result || !choice) return log('blocked', '专家模型与备用模型不可用，已停止。', run.childId)
      if (signal.aborted || result.stopReason === 'aborted') return log('cancelled', '已停止。', run.childId)
      if (!authorized()) return log('blocked', '专家配置或授权已变更。')
      const summary = summaryOf(result)
      if (result.stopReason !== 'completed' || !summary) {
        return log('blocked', summary || '未收到有效完成回执，请核对执行情况。', run.childId)
      }
      if (fallback && choice.selection?.model) {
        task._expertRouteNotices ??= new Set()
        task._expertRouteNotices.add(notice(choice, '专家「' + role.name + '」的模型'))
      }
      return log('completed', summary, run.childId)
    } catch {
      return log(signal.aborted ? 'cancelled' : 'failed', signal.aborted ? '已停止。' : '专家执行失败，未自动重放。')
    } finally {
      if (writes) this.writers.delete(task.workspace)
    }
  }

  async execute(run, model, resume) {
    const { api, parent, task, signal } = run
    signal.throwIfAborted()
    if (!run.authorized()) throw new Error('专家不可用')
    // Preflight and cold resume are asynchronous. Both can outlive a grant.
    if (run.permitted && !run.permitted()) {
      throw Object.assign(new Error('DSH 模型授权已变更。'), {code:'EXPERT_ROUTE_REVOKED'})
    }
    run.failure = undefined
    run.accepted = false
    const childId = resume || randomUUID()
    if (this.children.has(childId)) throw new Error('专家仍在运行')
    run.childId = childId
    run.end = Promise.withResolvers()
    this.children.set(childId, run)
    const bindings = run.dynamic ? this.hub.runtime?.bindings : undefined
    bindings?.set(childId, { ...task.conversation, workspace:task.workspace })
    const interrupt = () => {
      try { api.interrupt(childId, { kind: 'ancestor', agent: parent }) } catch {}
    }
    signal.addEventListener('abort', interrupt, { once: true })
    try {
      run.log('running', '', childId)
      const prompt = [{ type: 'text', text: run.prompt }]
      let activation
      if (resume) {
        await api.sendMessage(parent, childId, prompt, { signal })
      } else {
        activation = await api.startActivation({
          parent, childId, provider: 'spawn', label: run.dynamic ? 'IM 通用子智能体' : 'IM 专家', prompt,
          cwd: task.workspace, agentOptions: model, signal,
          maxDepth: api.resolveMaxDepth(), delivery: 'caller',
        })
      }
      run.accepted = true
      if (signal.aborted) interrupt()
      return await (activation?.result ?? run.end.promise)
    } finally {
      signal.removeEventListener('abort', interrupt)
      this.children.delete(childId)
      bindings?.delete(childId)
      // A cold resume may enqueue its own parent notice. The tool returns it directly.
      if (resume && parent.inbox) {
        for (const msg of [...parent.inbox.nextStep, ...parent.inbox.nextTurn]) {
          if (msg.source.kind === 'subagent-settled' && msg.source.senderSessionId === childId) parent.inbox.remove(msg.id)
        }
      }
    }
  }
}
