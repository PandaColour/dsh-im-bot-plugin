export const TASK_TYPES = Object.freeze({
  DEFAULT: 'default',
  BRANCH: 'branch',
})

export const TASK_STATUS = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  BACKGROUND: 'background',
  DONE: 'done',
  FAILED: 'failed',
  CANCELED: 'canceled',
  INTERRUPTED: 'interrupted',
})

export function conversationKey(input) {
  const channelId = cleanId(input.channelId, 'channel')
  const conversationId = cleanId(input.conversationId, 'conversation')
  return `${channelId}:${conversationId}`
}

export function cleanId(value, label) {
  const text = String(value ?? '').trim()
  if (!text) throw new Error(`${label} id is required`)
  if (!/^[A-Za-z0-9._:@/-]+$/.test(text)) {
    throw new Error(`${label} id contains unsupported characters`)
  }
  return text.replaceAll('/', '_').replaceAll(':', '_')
}

export function messageText(message) {
  if (typeof message?.text === 'string') return message.text
  const content = Array.isArray(message?.content) ? message.content : []
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

export function errorText(error) {
  return error instanceof Error ? error.message : String(error || 'unknown error')
}

export function nowIso(clock = () => Date.now()) {
  return new Date(clock()).toISOString()
}
