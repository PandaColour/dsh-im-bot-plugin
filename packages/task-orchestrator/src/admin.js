import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'

function esc(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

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
  constructor({ title, file, defaults, fields = [], onSave, resolveOwner = null, host = '127.0.0.1', port = 0, basePath = '/api' }) {
    this.title = title
    this.file = file
    this.defaults = defaults
    this.fields = fields
    this.onSave = onSave
    this.resolveOwner = resolveOwner
    this.host = host
    this.port = Number(port) || 0
    this.basePath = String(basePath || '/api').replace(/\/$/, '')
    this.server = null
    this.settings = readJson(file, defaults)
  }

  get config() { return { ...this.settings } }

  async start() {
    if (!this.port || this.server) return null
    this.server = http.createServer((req, res) => {
      this._handle(req, res).catch(error => {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: error.message }))
      })
    })
    await new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(this.port, this.host, resolve)
    })
    const address = this.server.address()
    console.log(`[admin] ${this.title}: http://${this.host}:${address.port}/`)
    return address
  }

  async stop() {
    if (!this.server) return
    await new Promise(resolve => this.server.close(resolve))
    this.server = null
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
    if (url.pathname === `${this.basePath}/config` && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, config: this.settings }))
      return
    }
    if (url.pathname === `${this.basePath}/config` && req.method === 'POST') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const incoming = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      const secretKeys = new Set(this.fields.filter(field => field.secret).map(field => field.key))
      const next = { ...this.settings, ...incoming }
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
    if (url.pathname !== '/') {
      res.writeHead(404)
      res.end('not found')
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(this._html())
  }

  _html() {
    const fields = this.fields.map(field => {
      const value = this.settings[field.key] ?? ''
      if (field.type === 'boolean') {
        return `<label>${esc(field.label)} <input type="checkbox" data-key="${esc(field.key)}" ${value ? 'checked' : ''}></label>`
      }
      if (field.type === 'textarea') {
        return `<label>${esc(field.label)}<textarea data-key="${esc(field.key)}" rows="3">${esc(Array.isArray(value) ? value.join(', ') : value)}</textarea></label>`
      }
      if (field.type === 'select') {
        const current = String(value ?? '')
        const options = (field.options || []).map(item => {
          const value = typeof item === 'string' ? item : item.value
          const label = typeof item === 'string' ? item : item.label
          return `<option value="${esc(value)}" ${current === String(value) ? 'selected' : ''}>${esc(label)}</option>`
        }).join('')
        return `<label>${esc(field.label)}<select data-key="${esc(field.key)}">${options}</select></label>`
      }
      return `<label>${esc(field.label)}<input data-key="${esc(field.key)}" type="${field.type || 'text'}" value="${esc(value)}"></label>`
    }).join('\n')
    return `<!doctype html>
<html><head><meta charset="utf-8"><title>${esc(this.title)}</title>
<style>body{font:14px system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;line-height:1.6}label{display:block;margin:14px 0}input:not([type=checkbox]),textarea{display:block;width:100%;padding:8px;box-sizing:border-box}button{padding:8px 18px}</style>
</head><body><h1>${esc(this.title)}</h1>
<p>This handler is embedded by DSH Web settings routes; it does not open a separate port.</p>
<form id="f">${fields}<button type="submit">Save</button></form>
<pre id="out"></pre>
<script>
const f=document.getElementById('f');
f.addEventListener('submit',async e=>{e.preventDefault();const config={};
for(const el of f.querySelectorAll('[data-key]')) config[el.dataset.key]=el.type==='checkbox'?el.checked:el.value;
const r=await fetch('/api/config',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(config)});
document.getElementById('out').textContent=await r.text();});
</script></body></html>`
  }
}

export function registerAdminRoutes(webServer, admin) {
  if (!webServer?.register) return () => {}
  const disposers = []
  for (const suffix of ['/config', '/resolve-owner']) {
    disposers.push(webServer.register({
      kind: 'exact',
      path: `${admin.basePath}${suffix}`,
      handler: (req, res) => admin._handle(req, res),
    }))
  }
  return () => { for (const dispose of disposers) { try { dispose() } catch {} } }
}
