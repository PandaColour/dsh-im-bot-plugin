/** Parse the IM final-answer JSON envelope with the same fallback ladder as the
 * previous Python bridge: whole document, fenced block, then embedded object.
 */

export const FINAL_ANSWER_CORRECTION = [
  '【格式纠正】上一条回复不是合法的 final_answer JSON。',
  '请只输出一个 JSON 对象，不要解释，不要 Markdown 代码块：',
  '{"action": true, "reply_text": "...", "files": [], "images": [], "continue": false}',
  '重新给出同一个问题的答案。',
].join('\n')

export const FINAL_ANSWER_SECTION = `## IM 回复格式（唯一输出格式）
整轮回复只输出一个 JSON 对象，作为最终回复：
{"action": true, "reply_text": "...", "files": [], "images": [], "continue": false}

- action：布尔值。true = 回复；false = 不发送。
- reply_text：发给用户的普通文字。
- files：当前会话工作目录内的文件路径数组。
- images：图片路径或结构化图表数据数组。
- continue 为 true 时会在同一会话自动执行下一轮，action 为 false 时可静默继续。任务完成后将 continue 设为 false。
- 不要输出 JSON 之外的文字，不要使用 Markdown 代码块。`

function asBool(value, fallback = false) {
  if (value == null) return fallback
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    return !['', 'false', '0', 'no', 'off', 'none'].includes(value.trim().toLowerCase())
  }
  return Boolean(value)
}

function normalizeAnswer(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const rawAction = value.action
  if (rawAction === undefined) return null
  const action = asBool(rawAction)
  const text = value.reply_text == null ? '' : value.reply_text
  if (typeof text !== 'string') return null
  let files = value.files ?? []
  if (typeof files === 'string') files = [files]
  if (!Array.isArray(files)) files = []
  files = files.map(item => String(item).trim()).filter(Boolean)
  let images = value.images ?? []
  if (typeof images === 'string' || (images && !Array.isArray(images) && typeof images === 'object')) images = [images]
  if (!Array.isArray(images)) images = []
  for (const item of images) {
    if (typeof item === 'string') {
      if (!item.trim()) return null
    } else if (item && typeof item === 'object') {
      if (!(item.values || item.series)) return null
    } else {
      return null
    }
  }
  const card = value.card && typeof value.card === 'object' ? value.card : null
  if (action && !text.trim() && !files.length && !images.length && !card) return null
  return {
    action,
    reply_text: text,
    files,
    images,
    card,
    continue: asBool(value.continue),
  }
}

function candidates(text) {
  const raw = String(text || '').trim()
  const out = [raw]
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) out.push(fence[1].trim())
  const first = raw.indexOf('{')
  const last = raw.lastIndexOf('}')
  if (first >= 0 && last > first) out.push(raw.slice(first, last + 1))
  return [...new Set(out)]
}

export function parseFinalAnswer(text) {
  for (const candidate of candidates(text)) {
    try {
      const parsed = JSON.parse(candidate)
      const answer = normalizeAnswer(parsed)
      if (answer) return { ok: true, answer }
    } catch {}
  }
  return { ok: false, answer: null }
}

export function isContextError(error) {
  const code = String(error?.code || '').toUpperCase()
  const message = String(error?.message || error || '')
  return code === 'CONTEXT_WINDOW_EXCEEDED'
    || /context (?:window|length)|maximum context|上下文.*超|token.*limit/i.test(message)
}
