import { createHash } from 'node:crypto'

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const modelKey = m => digest([m.provider, m.model]).slice(0, 16)
export const sameModel = (a,b) => !!a && !!b && a.provider === b.provider && a.model === b.model
export const describeModel = m => ({model:m?.provider ? modelKey(m) : 'inherit', reasoningEffort:m?.reasoningEffort || ''})
export const publicModel = m => ({
  key:modelKey(m), name:m.name || m.model, source:m.source, model:m.model,
  defaultEffort:m.defaultEffort, efforts:m.efforts || [],
})

export function parseRoute(row, models, inherited) {
  if (!row || typeof row !== 'object' || Object.keys(row).some(k => !['model','reasoningEffort'].includes(k))
    || typeof row.model !== 'string' || typeof (row.reasoningEffort ?? '') !== 'string') throw new Error('模型设置无效')
  const inherit = row.model === 'inherit'
  const key = inherit && inherited ? modelKey(inherited) : row.model
  const entry = models.find(m => modelKey(m) === key)
  if (!entry && (!inherit || row.reasoningEffort)) throw new Error('请从 Web 目录选择可用模型')
  if (row.reasoningEffort && !entry.efforts?.some(e => e.id === row.reasoningEffort)) {
    throw new Error('该模型不支持所选思考强度')
  }
  const result = inherit ? {} : { provider:entry.provider, model:entry.model }
  if (row.reasoningEffort) result.reasoningEffort = row.reasoningEffort
  return result
}

export function parseBackups(list, models) {
  if (!Array.isArray(list)) throw new Error('备用模型必须是有序列表')
  const seen = new Set()
  return list.map(row => {
    if (row?.model === 'inherit') throw new Error('备用模型必须指定具体模型')
    const route = parseRoute(row, models)
    if (seen.has(row.model)) throw new Error('备用模型不能重复')
    seen.add(row.model)
    return route
  })
}

// Keep the first occurrence, even if a later entry has a different effort.
export function candidates(primary, backups = []) {
  const seen = new Set()
  return [primary, ...backups].filter(row => {
    if (!row?.provider || !row.model) return false
    const key = modelKey(row)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const reasons = {
  transient: '服务暂时不可用', auth: '凭证不可用', quota: '可用额度不足',
  adapter: '提供商不可用', model: '模型不可用', effort: '不支持当前思考强度',
}
const seconds = { transient:30, auth:300, quota:60, adapter:60, model:300, effort:300 }
export const continuation = '上一模型在执行工具前请求失败。请在原会话中继续回答上一条消息，遵循原有要求。'
export function notice(choice, subject = '主模型') {
  return subject + (reasons[choice.reason] || '暂时不可用') + '，已切换至 ' + choice.selection.model + '。'
}

// Let DSH's own retry listeners decide first. Never change the waterfall result.
export function onModelFailure(ctx, report) {
  return ctx.on('agent/request-finish', async ({ agent, step, config, reason, signal }, next) => {
    const action = await next()
    if (!action && reason.kind === 'error' && !signal?.aborted) {
      report({ agent, step, provider: config.provider, failure: reason.failure })
    }
    return action
  })
}

// Classify only model failures. Never use tool output or arbitrary user text to initiate retries.
export function failureKind(error) {
  const failure = error?.failure ?? error
  const code = String(failure?.code || '').toUpperCase()
  const status = Number(failure?.status ?? failure?.statusCode ?? code.replace(/^HTTP_/, ''))
  if (/CANCEL|ABORT/.test(code)) return
  if (['NO_ADAPTER','INVALID_ADAPTER','INVALID_CATALOG','INVALID_CONFIG'].includes(code)) return 'adapter'
  if (['MODEL_UNAVAILABLE','MODEL_NOT_FOUND','UNKNOWN_MODEL','MODEL_UNSUPPORTED','UNSUPPORTED_MODEL','MODEL_ACCESS_DENIED'].includes(code)) return 'model'
  if (code === 'UNSUPPORTED_REASONING_EFFORT') return 'effort'
  if (['QUOTA','ACCOUNT_QUOTA','INSUFFICIENT_QUOTA'].includes(code) || status === 402) return 'quota'
  if (['AUTH','INVALID_CREDENTIAL','MISSING_CREDENTIAL'].includes(code) || status === 401) return 'auth'
  if (status === 429 || (status >= 500 && status < 600) ||
      ['RATE_LIMIT','SERVER','TIMEOUT','TRANSPORT','STREAM_CLOSED'].includes(code)) return 'transient'
}

// One circuit table per IM profile. A failed model never disables its siblings.
// Never store an upstream error, credential or session transcript in the circuit.
export class ModelRoutes {
  constructor(ctx, now = Date.now) {
    this.ctx = ctx
    this.now = now
    this.blocks = new Map()
  }

  keys(route) {
    return [digest(route.provider), modelKey(route), digest([modelKey(route),route.reasoningEffort])]
  }

  fail(route, error) {
    const reason = failureKind(error)
    if (reason && route?.provider) {
      const failure = error?.failure ?? error
      const limited = /^(RATE_LIMIT|HTTP_429|429)$/i.test(failure.code) || Number(failure.status ?? failure.statusCode) === 429
      const modelOnly = reason === 'model' || (reason === 'transient' && !limited)
      const key = this.keys(route)[reason === 'effort' ? 2 : modelOnly ? 1 : 0]
      this.blocks.set(key, { reason, until:this.now() + seconds[reason] * 1000 })
    }
    return reason
  }

  async pick(routes, start = 0, reason, permitted) {
    for (let i = start; i < routes.length; i++) {
      const selection = routes[i]
      if (permitted && !permitted(selection, i)) {
        if (i === 0) return null // A revoked primary is not a model outage.
        continue
      }
      // A parent with no explicit selection delegates to DSH defaults.
      if (!selection?.provider) return { selection, index:i, reason }
      const blocked = this.keys(selection).map(k=>this.blocks.get(k)).find(b=>b?.until > this.now())
      if (blocked) {
        reason ||= blocked.reason
        continue
      }
      try {
        await this.ctx?.get?.('llm')?.resolveCallConfig?.(selection)
        if (permitted && !permitted(selection, i)) return null
        return {selection, index:i, reason}
      } catch (error) {
        if (permitted && !permitted(selection, i)) return null
        const kind = this.fail(selection,error)
        if (!kind) return null // Stop on an unclassified error without exposing upstream details.
        reason ||= kind
      }
    }
    return null
  }
}
