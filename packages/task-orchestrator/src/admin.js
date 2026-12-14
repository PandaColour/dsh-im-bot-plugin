import fs from 'node:fs'
import path from 'node:path'

function readJson(file, fallback) {
  try { return { ...fallback, ...JSON.parse(fs.readFileSync(file, 'utf8')) } } catch { return fallback }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
  try { fs.chmodSync(tmp, 0o600) } catch {}
  fs.renameSync(tmp, file)
}

export function loadSettings(file, defaults) {
  return readJson(file, defaults)
}

export class AdminServer {
  constructor({ file, defaults, fields = [], onSave, resolveOwner = null, basePath = '/api', lifecycle = null }) {
    this.file = file
    this.defaults = defaults
    this.fields = fields
    this.onSave = onSave
    this.resolveOwner = resolveOwner
    this.lifecycle = lifecycle
    this.basePath = String(basePath || '/api').replace(/\/$/, '')
    this.settings = readJson(file, defaults)
  }

  get config() { return { ...this.settings } }

  /** The channel's persisted switch plus its live running state, never throwing. */
  get state() {
    let running = false
    try { running = Boolean(this.lifecycle?.status?.()?.running) } catch { running = false }
    return { enabled: this.settings.enabled !== false, running }
  }

  async _handle(req, res) {
    res.setHeader('access-control-allow-origin', '*')
    res.setHeader('access-control-allow-headers', 'content-type')
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
    if (url.pathname === `${this.basePath}/resolve-owner` && req.method === 'GET') {
      if (!this.resolveOwner) throw new Error('owner resolution is unavailable')
      const name = String(url.searchParams.get('name') || '').trim()
      if (!name) throw new Error('name is required')
      const result = await this.resolveOwner(name)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, ...result }))
      return
    }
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
      res.end(JSON.stringify({ ok: true, config: this.settings }))
      return
    }
    if (url.pathname === `${this.basePath}/config` && req.method === 'POST') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const incoming = JSON.parse(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString('utf8') || '{}')
      const secretKeys = new Set(this.fields.filter(field => field.secret).map(field => field.key))
      // The switch is owned by the start/stop routes; a config save must not flip it.
      const { enabled: _enabled, ...rest } = incoming
      const next = { ...this.settings, ...rest }
      if (this.resolveOwner && next.ownerNames) {
        const names = (Array.isArray(next.ownerNames) ? next.ownerNames : String(next.ownerNames).split(','))
          .map(item => String(item).trim()).filter(Boolean)
        if (names.length) {
          const resolved = []
          for (const name of names) resolved.push((await this.resolveOwner(name)).openId)
          next.owners = resolved
        }
      }
      const persisted = { ...next }
      for (const key of secretKeys) delete persisted[key]
      writeJson(this.file, persisted)
      this.settings = persisted
      if (this.onSave) await this.onSave(next)
      const safe = { ...next }
      for (const key of secretKeys) delete safe[key]
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, config: safe, restartRequired: true }))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, error: 'not found' }))
  }


}

export function registerAdminRoutes(webServer, admin) {
  if (!webServer?.register) return () => {}
  const disposers = []
  for (const suffix of ['/config', '/resolve-owner', '/state', '/stop', '/start']) {
    disposers.push(webServer.register({
      kind: 'exact',
      path: `${admin.basePath}${suffix}`,
      handler: (req, res) => admin._handle(req, res),
    }))
  }
  return () => { for (const dispose of disposers) { try { dispose() } catch {} } }
}
