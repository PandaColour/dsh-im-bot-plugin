import { randomUUID } from 'node:crypto'
import { sameModel } from './model-routes.js'

// DSH settles a caller-delivered activation when its child goes idle. Prepare
// the route while request-finish is awaited and wake that same child inside
// the idle event. After settlement the original task must never be submitted again.
export function installRecovery(ctx, children) {
  ctx.on('agent/request-finish', async ({agent, config, reason, signal}, next) => {
    const action = await next()
    const run = children.get(agent.id)
    if (run?.agent !== agent || !sameModel(run.choice.selection, config)) return action
    // Project just the route DSH actually called. Never persist config, errors or credentials.
    const {provider, model, reasoningEffort} = config
    const previous = run.routeHistory.at(-1)
    if (!sameModel(previous, config) || previous.reasoningEffort !== reasoningEffort) {
      run.routeHistory.push({provider, model, ...(reasoningEffort && {reasoningEffort}),
        fallback:run.choice.index > 0, ...(run.choice.reason && {reason:run.choice.reason}), time:Date.now()})
      run.log('running', '', agent.id)
    }
    if (!action && !signal?.aborted && reason.kind === 'error' && reason.failure) {
      await prepareRecovery(run, reason.failure, signal)
    }
    return action
  })
  async function prepareRecovery(run, failure, signal) {
    run.pending = undefined
    const reason = run.router.fail(run.choice.selection, failure)
    if (!reason || run.uncertain || run.signal.aborted || !run.authorized()) return
    try {
      const choice = await run.router.pick(run.routes, run.choice.index + 1, reason, run.permitted)
      if (choice) run.pending = { choice, signal, failed:false }
    } catch {
      // An indeterminate preflight must not replace DSH's original model error.
    }
  }
  ctx.on('agent/error', ({agent, error}) => {
    const run = children.get(agent.id)
    if (run?.agent === agent && run.pending) run.pending.failed = !!error?.failure
  })
  ctx.on('agent/status', ({agent, status}) => {
    const run = children.get(agent.id)
    if (status !== 'idle' || run?.agent !== agent || !run.pending) return
    const {choice, failed, signal} = run.pending
    run.pending = undefined
    if (!failed || signal?.aborted || run.signal.aborted || run.uncertain || !run.authorized() ||
        !run.permitted(choice.selection, choice.index)) return
    const check = run.mutations.size ? '先核对已修改的文件和工具回执，禁止重复写入。' : '请核对已有工具回执。'
    agent.model.select(choice.selection)
    run.recovering = true
    run.choice = choice
    agent.followup({
      id: randomUUID(), role:'user', source:{kind:'user'},
      content:[{type:'text',text:'上次模型请求失败。' + check + '在当前会话仅接续未完成的工作，禁止重复操作。'}],
    })
    run.notify()
  })
}
