import { WecomChannel } from './src/channel.js'

export const name = 'dsh-bot-wecom'
export const inject = ['tasks']

export function apply(ctx, config = {}) {
  if (!config.corpId || !config.corpSecret || !config.agentId || !config.token || !config.encodingAESKey) {
    console.warn('[dsh-bot-wecom] missing WeCom credentials; configure the bot row to activate it')
    return
  }
  const channel = new WecomChannel({
    id: 'wecom',
    corpId: config.corpId,
    corpSecret: config.corpSecret,
    agentId: config.agentId,
    token: config.token,
    encodingAESKey: config.encodingAESKey,
    owners: config.owners || [],
    host: config.host || '0.0.0.0',
    port: config.port || 3001,
    path: config.path || '/wecom',
    apiBase: config.apiBase || 'https://qyapi.weixin.qq.com',
  })
  const orchestrator = ctx.tasks.forChannel(channel)
  channel.on('message', message => {
    orchestrator.handleIncoming(message).catch(error => {
      console.error('[dsh-bot-wecom] handle message failed:', error)
    })
  })
  channel.on('error', error => console.error('[dsh-bot-wecom] channel error:', error))
  channel.start().catch(error => console.error('[dsh-bot-wecom] start failed:', error))
  ctx.effect(() => () => channel.stop())
}

export { WecomChannel } from './src/channel.js'
