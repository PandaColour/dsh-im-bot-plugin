function textContent(value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
}

const output = {
  schema: { type: 'object', additionalProperties: true },
  render(_args, value) { return textContent(value) },
}

export function registerTaskTools(ctx, hub) {
  const tools = ctx.get?.('tools')
  if (!tools?.register) return () => {}

  const disposers = []
  disposers.push(tools.register({
    name: 'direct_submit',
    description: 'Submit a long-running background task for the current IM conversation.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Complete task instruction.' },
        alias: { type: 'string', description: 'Short label for status and cancellation.' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const sessionId = exec.agent?.id
      const task = await hub.submitDirectForSession(sessionId, {
        text: String(args.text || ''),
        alias: String(args.alias || ''),
      })
      return { id: task.id, status: task.status, runtimeType: 'direct' }
    },
  }))

  disposers.push(tools.register({
    name: 'direct_status',
    description: 'List background tasks for the current IM conversation.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output,
    async execute(_args, exec) {
      const conversation = hub.conversationForSession(exec.agent?.id)
      if (!conversation) return { tasks: [] }
      const tasks = hub.store.listTasks({ conversationKey: conversation.key })
        .filter(task => task.runtimeType === 'direct' || task.runtimeType === 'branch')
        .map(task => ({ id: task.id, status: task.status, alias: task.alias, runtimeType: task.runtimeType }))
      if (hub.direct) {
        for (const task of hub.direct.list(conversation.key)) {
          if (!tasks.some(item => item.id === task.id)) tasks.push({ id: task.id, status: task.status, alias: task.alias, runtimeType: 'direct' })
        }
      }
      return { tasks }
    },
  }))

  disposers.push(tools.register({
    name: 'direct_cancel',
    description: 'Cancel a background task by job id in the current IM conversation.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Job id returned by direct_submit or progress.' } },
      required: ['id'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const conversation = hub.conversationForSession(exec.agent?.id)
      if (!conversation) throw new Error('no IM conversation is bound to this session')
      const channel = hub.channels.get(conversation.channelId)
      if (!channel) throw new Error('IM channel is not loaded')
      const task = hub.direct ? hub.direct.cancel(String(args.id || '')) : await channel.cancel(String(args.id || ''))
      return { id: task.id, status: task.status }
    },
  }))

  return () => { for (const dispose of disposers) { try { dispose() } catch {} } }
}
