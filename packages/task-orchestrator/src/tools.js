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
    name: 'branch_fork',
    description: 'Fork the current IM task and continue working immediately. On success the bot automatically notifies this chat with the task name and job ID. Do not repeat the notice.',
    parameters: {
      type: 'object',
      properties: {
        alias: { type: 'string', description: 'Short task name shown in this chat. Use the user’s language and omit sensitive details.' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      return hub.forkForSession(exec.agent?.id, { alias: String(args.alias || ''), trigger: 'agent' })
    },
  }))

  disposers.push(tools.register({
    name: 'branch_status',
    description: 'List branch tasks for the current IM conversation.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output,
    async execute(_args, exec) {
      const conversation = hub.conversationForSession(exec.agent?.id)
      if (!conversation) return { tasks: [] }
      const tasks = hub.branchTasks(conversation.key)
        .map(task => ({
          id: task.id, status: task.status, alias: task.alias, experts: Object.entries(task.experts || {}).map(([id, e]) => ({ id, status: e.status })),
          forkedSessionId: task.forkedSessionId || '', trigger: task.forkTrigger || '',
        }))
      return { tasks }
    },
  }))

  disposers.push(tools.register({
    name: 'branch_cancel',
    description: 'Cancel a branch task by job id. The forked session is not killed.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Branch job id.' } },
      required: ['id'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const conversation = hub.conversationForSession(exec.agent?.id)
      if (!conversation) throw new Error('no IM conversation is bound to this session')
      const channel = hub.channels.get(conversation.channelId)
      if (!channel) throw new Error('IM channel is not loaded')
      const target = channel.status(String(args.id || ''))
      if (target?.conversationKey !== conversation.key || target.runtimeType !== 'branch') throw new Error('当前会话中没有这个分支')
      const task = await channel.cancel(String(args.id || ''))
      return { id: task.id, status: task.status }
    },
  }))

  return () => { for (const dispose of disposers) { try { dispose() } catch {} } }
}
