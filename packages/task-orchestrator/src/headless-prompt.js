import fs from 'node:fs'

// Loaded only by the current headless invocation's --patch.
export const name = 'im-task-prompt'

export function apply(ctx, { file }) {
  const text = fs.readFileSync(file, 'utf8')
  // The patch and prompt are now fully loaded. Keep this handshake off
  // stdout (the headless protocol) and out of child tools' environments.
  if (process.env.DSH_IM_READY_FD === '3') {
    delete process.env.DSH_IM_READY_FD
    fs.writeSync(3, 'ready')
  }
  let applied = false
  ctx.on('agent/created', ({ agent }) => {
    if (applied || agent.session.header.origin === 'subagent') return
    applied = true
    agent.ctx.get('systemPrompt').section({
      name: 'im-task-prompt', order: 900, interpolate: false, text,
    })
  })
}
