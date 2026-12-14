import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { AdminServer, registerAdminRoutes } from '../src/admin.js'

function request(method, url, body = '') {
  const req = Readable.from(body ? [body] : [])
  req.method = method
  req.url = url
  req.headers = { host: 'localhost' }
  return req
}

function response() {
  return {
    status: 0, headers: {}, body: '',
    setHeader(key, value) { this.headers[key] = value },
    writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers) },
    end(value = '') { this.body = String(value) },
  }
}

test('settings handler reads and saves configuration without a local port', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-admin-'))
  const file = path.join(dir, 'settings.json')
  let saved = null
  const admin = new AdminServer({
    file, defaults: { appId: 'old' },
    fields: [{ key: 'appId', label: 'App' }],
    onSave: async value => { saved = value },
  })
  const get = response()
  await admin._handle(request('GET', '/api/config'), get)
  assert.equal(JSON.parse(get.body).config.appId, 'old')

  const post = response()
  await admin._handle(request('POST', '/api/config', JSON.stringify({ appId: 'new' })), post)
  assert.equal(JSON.parse(post.body).config.appId, 'new')
  assert.equal(saved.appId, 'new')
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).appId, 'new')
})

test('start and stop routes drive the lifecycle and persist the switch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-admin-'))
  const file = path.join(dir, 'settings.json')
  let running = true
  const calls = []
  const admin = new AdminServer({
    file, defaults: { appId: 'x', enabled: true }, fields: [],
    lifecycle: {
      status: () => ({ running }),
      start: async () => { calls.push('start'); running = true },
      stop: async () => { calls.push('stop'); running = false },
    },
  })

  const state = response()
  await admin._handle(request('GET', '/api/state'), state)
  assert.deepEqual(JSON.parse(state.body), { ok: true, enabled: true, running: true })

  const stopped = response()
  await admin._handle(request('POST', '/api/stop'), stopped)
  assert.deepEqual(JSON.parse(stopped.body), { ok: true, enabled: false, running: false })
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).enabled, false)

  const started = response()
  await admin._handle(request('POST', '/api/start'), started)
  assert.deepEqual(JSON.parse(started.body), { ok: true, enabled: true, running: true })
  assert.deepEqual(calls, ['stop', 'start'])
})

test('saving configuration never flips the switch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-admin-'))
  const file = path.join(dir, 'settings.json')
  const admin = new AdminServer({
    file, defaults: { appId: 'old', enabled: true }, fields: [{ key: 'appId', label: 'App' }],
    lifecycle: { status: () => ({ running: false }), start: async () => {}, stop: async () => {} },
  })
  await admin._handle(request('POST', '/api/stop'), response())

  const post = response()
  await admin._handle(request('POST', '/api/config', JSON.stringify({ appId: 'new', enabled: true })), post)
  assert.equal(JSON.parse(post.body).config.appId, 'new')
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).enabled, false)
})

test('start and stop report an unavailable lifecycle', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-admin-'))
  const admin = new AdminServer({ file: path.join(dir, 'settings.json'), defaults: {} })
  await assert.rejects(admin._handle(request('POST', '/api/stop'), response()), /channel stop is unavailable/)
  await assert.rejects(admin._handle(request('POST', '/api/start'), response()), /channel start is unavailable/)
})

test('registers the state and switch routes beside config', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-admin-'))
  const admin = new AdminServer({
    file: path.join(dir, 'settings.json'), defaults: { enabled: true },
    lifecycle: { status: () => ({ running: false }), start: async () => {}, stop: async () => {} },
  })
  const routes = []
  const dispose = registerAdminRoutes({ register(route) { routes.push(route); return () => {} } }, admin)
  assert.deepEqual(routes.map(route => route.path).sort(), [
    '/api/config', '/api/resolve-owner', '/api/start', '/api/state', '/api/stop',
  ])
  dispose()
})
