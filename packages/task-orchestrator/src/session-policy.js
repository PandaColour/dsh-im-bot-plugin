import path from 'node:path'
import { loadSettings, writeJson } from './admin.js'
import { digest } from './model-routes.js'

const channels = ['lark', 'wecom', 'dingtalk', 'qq']
const hourMs = 3_600_000

function validHours(value) {
  return value === 0 || (Number.isFinite(value) && value >= 0.1 && Number.isFinite(value * hourMs))
}

function initialHours(config) {
  const value = config.sessionGapHours ?? config.session_gap_hours
  return validHours(value) ? value : 0
}

// Only evaluate when starting a new foreground request. An existing ID without
// activity metadata is stale under the opt-in policy, as in the Python bot.
export function sessionGapExpired(config, channel, lastActiveMs, now) {
  const hours = config.sessionPolicy?.hoursFor(channel) ?? initialHours(config)
  if (!hours) return false
  const last = Number(lastActiveMs)
  return !Number.isFinite(last) || last <= 0 || (now - last) / hourMs >= hours
}

function validate({session_gap_hours, overrides}) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)
    || Object.keys(overrides).some(id => !channels.includes(id))) throw new Error('机器人设置无效')
  if (!validHours(session_gap_hours) || !Object.values(overrides).every(validHours)) {
    throw new Error('空闲时长至少为 0.1 小时，关闭时请设为 0')
  }
  return {session_gap_hours, overrides}
}

export class SessionPolicy {
  constructor(root, config = {}) {
    this.file = path.join(root, 'session-policy.json')
    const defaults = {session_gap_hours:initialHours(config), overrides:{}}
    try {
      this.settings = validate(loadSettings(this.file, defaults))
    } catch (error) {
      console.warn('[im-bot] 忽略无效的会话设置', error.message)
      this.settings = defaults
    }
  }

  hoursFor(channel) {
    return this.settings.overrides[channel] ?? this.settings.session_gap_hours
  }

  save(body) {
    const next = validate(body)
    if (body.version !== digest(this.settings)) {
      throw Object.assign(new Error('会话设置已更改，请重新打开后再保存'), {status:409})
    }
    writeJson(this.file, next)
    this.settings = next
  }

  register(server) {
    return server.register({
      kind:'exact', path:'/api/im-bot/session-policy', auth:'required',
      handler: async (req, res) => {
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'private, no-store')
        try {
          if (req.method === 'POST') {
            if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new Error('需要 JSON')
            const chunks = []
            let size = 0
            for await (const chunk of req) {
              if ((size += chunk.length) > 4096) throw new Error('会话设置过长')
              chunks.push(chunk)
            }
            this.save(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } else if (req.method !== 'GET') {
            throw Object.assign(new Error('仅支持 GET 和 POST'), {status:405})
          }
          res.end(JSON.stringify({ok:true, ...this.settings, version:digest(this.settings)}))
        } catch (err) {
          res.statusCode = err.status || 400
          const error = err.code || err instanceof SyntaxError || err instanceof TypeError ? '无法读写会话设置' : err.message
          res.end(JSON.stringify({ok:false, error}))
        }
      },
    })
  }
}
