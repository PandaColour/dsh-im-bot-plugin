import fs from 'node:fs'
import path from 'node:path'

// A configured account can be managed even when the bot is stopped.
export function boundRegistry(hub, id) {
  const item = hub?.channels.get(id)
  const c = item?.channel
  if (!c || c.id !== id) return
  const key = { lark:c.profile, qq:c.appId, wecom:c.corpId && c.agentId, dingtalk:c.clientId }[id]
  if (key) return item.registry
}

export function loadSettings(file, defaults) {
  let saved
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return { ...defaults } }
  const settings = { ...defaults }
  for (const key of Object.keys(defaults)) {
    if (!saved || !Object.hasOwn(saved, key)) continue
    if (Array.isArray(defaults[key]) && !Array.isArray(saved[key])) continue
    settings[key] = saved[key]
  }
  return settings
}

function nameList(value) {
  return (Array.isArray(value) ? value : String(value ?? '').split(','))
    .map(item => String(item).trim()).filter(Boolean)
}

function sameList(left, right) {
  return left.length === right.length && left.every((item, index) => item === right[index])
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
  try { fs.chmodSync(tmp, 0o600) } catch {}
  fs.renameSync(tmp, file)
}

export class AdminServer {
  constructor({ file, defaults, fields = [], onSave, resolveOwner = null, basePath, lifecycle = null }) {
    this.file = file
    this.fields = fields
    this.onSave = onSave
    this.resolveOwner = resolveOwner
    this.lifecycle = lifecycle
    this.basePath = basePath
    this.settings = loadSettings(file, defaults)
  }

  get config() {
    const config = {}
    for (const { key, type, secret } of this.fields) {
      if (type !== 'password' && !secret) config[key] = this.settings[key]
    }
    return config
  }

  /** The channel's persisted switch plus its live running state, never throwing. */
  get state() {
    let running = false
    try { running = Boolean(this.lifecycle?.status?.()?.running) } catch { running = false }
    return { enabled: this.settings.enabled === true, running }
  }

  // Every outcome becomes one JSON body: a thrown handler used to leave the
  // browser with an empty 500 and an opaque "Unexpected end of JSON input".
  async _handle(req, res) {
    try {
      await this._dispatch(req, res)
    } catch (error) {
      if (res.headersSent) {
        try { res.end() } catch {}
        return
      }
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    }
  }

  async _dispatch(req, res) {
    res.setHeader('cache-control', 'no-store')
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname === `${this.basePath}/state` && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, ...this.state }))
      return
    }
    if ((url.pathname === `${this.basePath}/stop` || url.pathname === `${this.basePath}/start`) && req.method === 'POST') {
      const action = url.pathname.endsWith('/start') ? 'start' : 'stop'
      const toggle = action === 'start' ? this.lifecycle?.start : this.lifecycle?.stop
      if (typeof toggle !== 'function') throw new Error(`channel ${action} is unavailable`)
      await toggle()
      this.settings = { ...this.settings, enabled: action === 'start' }
      writeJson(this.file, this.settings)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, ...this.state }))
      return
    }
    if (url.pathname === `${this.basePath}/config` && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, config: this.config, fields: this.fields }))
      return
    }
    if (url.pathname === `${this.basePath}/config` && req.method === 'POST') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const incoming = JSON.parse(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString('utf8') || '{}')
      const next = { ...this.settings }
      for (const { key, type } of this.fields) {
        if (key === 'enabled' || !Object.hasOwn(incoming, key)) continue
        if (type === 'password' && !incoming[key]) continue
        next[key] = ['owners', 'ownerNames', 'privateGroups'].includes(key) ? nameList(incoming[key]) : incoming[key]
      }
      // Resolve only edits. Saving unrelated settings must work offline.
      if (this.resolveOwner && !sameList(next.ownerNames, this.settings.ownerNames)) {
        const resolved = []
        for (const name of next.ownerNames) {
          try {
            resolved.push((await this.resolveOwner(name, next)).openId)
          } catch (error) {
            throw new Error(`无法解析 owner ${JSON.stringify(name)}：${error instanceof Error ? error.message : String(error)}`)
          }
        }
        next.owners = resolved
      }
      const persisted = { ...next }
      for (const { key, secret } of this.fields) if (secret) delete persisted[key]
      if (this.onSave) await this.onSave(next)
      writeJson(this.file, persisted)
      this.settings = persisted
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, config: this.config }))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, error: 'not found' }))
  }
}

export function registerAdminRoutes(webServer, admin) {
  const disposers = []
  for (const suffix of ['/config', '/state', '/stop', '/start']) {
    disposers.push(webServer.register({
      kind: 'exact', auth: 'required',
      path: `${admin.basePath}${suffix}`,
      handler: (req, res) => admin._handle(req, res),
    }))
  }
  return () => { for (const dispose of disposers) { try { dispose() } catch {} } }
}
