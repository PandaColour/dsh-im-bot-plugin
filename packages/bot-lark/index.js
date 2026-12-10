import { LarkChannel } from './src/channel.js'

export const name = 'dsh-bot-lark'
export const inject = ['tasks']

export function apply(ctx, config = {}) {
  const channel = new LarkChannel({
    id: 'lark',
    larkCli: config.larkCli || 'lark-cli',
    profile: config.profile || '',
    owners: config.owners || [],
    group: config.group || {},
    env: process.env,
  })
  const orchestrator = ctx.tasks.forChannel(channel)
  channel.on('message', message => {
    orchestrator.handleIncoming(message).catch(error => {
      console.error('[dsh-bot-lark] handle message failed:', error)
    })
  })
  channel.on('error', error => console.error('[dsh-bot-lark] channel error:', error))
  channel.start().catch(error => console.error('[dsh-bot-lark] start failed:', error))
  ctx.effect(() => () => channel.stop())
}

export { LarkChannel } from './src/channel.js'
