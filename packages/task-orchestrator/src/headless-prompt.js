import { onModelFailure } from './model-routes.js'
import { nativeDelegation } from './native-delegation.js'
import fs from 'node:fs'

// Loaded only by the current headless invocation's --patch.
export const name = 'im-task-prompt'

export function apply(ctx, { file, selection }) {
  const text = fs.readFileSync(file, 'utf8')
  // The patch and prompt are now fully loaded. Keep this handshake off
  // stdout (the headless protocol) and out of child tools' environments.
  if (process.env.DSH_IM_READY_FD === '3') {
    delete process.env.DSH_IM_READY_FD
    fs.writeSync(3, 'ready')
  }
  // Only a terminal root model failure may authorize a same-session continuation.
  // Use a private pipe so neither model-generated text nor tool stdout can trigger it.
  let root, failure, usedTool = false
  if (selection && process.env.DSH_IM_ROUTE_FD === '4') {
    delete process.env.DSH_IM_ROUTE_FD
    onModelFailure(ctx, info => {
      if (root && info.agent === root && info.provider === selection.provider) {
        failure = {step:info.step, code:info.failure.code, sessionId:root.id}
      }
    })
    ctx.on('session/event',(session,event)=>{
      if (!root || session.id!==root.id) return
      if (event.type==='tool/result' || event.data?.message?.content?.some?.(b=>b.type==='tool-call')) usedTool=true
      if (event.type!=='turn/end' || !failure) return
      const reason=event.data.reason
      if (reason.kind==='error' && reason.error?.code===failure.code) {
        if (usedTool) failure.step=0
        try { fs.writeSync(4,JSON.stringify(failure)) } catch {}
      }
      failure=undefined
    })
  }
  let applied = false
  ctx.on('agent/created', ({ agent }) => {
    if (applied || agent.session.header.origin === 'subagent') return
    applied = true
    root = agent
    agent.ctx.tools.restrict({ deny: nativeDelegation })
    agent.ctx.tools.guard(exec => nativeDelegation.includes(exec.name) ? '本轮不允许委派子会话。' : undefined)
    if (selection) agent.model.select(selection)
    agent.ctx.get('systemPrompt').section({
      name: 'im-task-prompt', order: 900, interpolate: false, text,
    })
  })
}
