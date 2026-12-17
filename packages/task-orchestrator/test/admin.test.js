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
  const stop = response()
  await admin._handle(request('POST', '/api/stop'), stop)
  assert.equal(stop.status, 500)
  assert.match(JSON.parse(stop.body).error, /channel stop is unavailable/)
  const start = response()
  await admin._handle(request('POST', '/api/start'), start)
  assert.match(JSON.parse(start.body).error, /channel start is unavailable/)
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

test('unchanged owner names never touch the platform', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-admin-'))
  const file = path.join(dir, 'settings.json')
  let lookups = 0
  const admin = new AdminServer({
    file,
    defaults: { appId: 'x', ownerNames: ['Alice'], owners: ['ou_1'] },
    fields: [],
    resolveOwner: async () => { lookups += 1; throw new Error('need_user_authorization') },
  })
  const post = response()
  await admin._handle(request('POST', '/api/config', JSON.stringify({ appId: 'y', ownerNames: ['Alice'], owners: [] })), post)
  const body = JSON.parse(post.body)
  assert.equal(post.status, 200)
  assert.equal(body.ok, true)
  assert.equal(lookups, 0)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).owners, ['ou_1'])
})

test('changed owner names re-resolve and report a readable failure', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-admin-'))
  const file = path.join(dir, 'settings.json')
  const admin = new AdminServer({
    file,
    defaults: { ownerNames: ['Alice'], owners: ['ou_1'] },
    fields: [],
    resolveOwner: async () => { throw new Error('need_user_authorization') },
  })
  const post = response()
  await admin._handle(request('POST', '/api/config', JSON.stringify({ ownerNames: ['Bob'] })), post)
  const body = JSON.parse(post.body)
  assert.equal(post.status, 500)
  assert.equal(body.ok, false)
  assert.match(body.error, /无法解析 owner "Bob"/)
  assert.match(body.error, /need_user_authorization/)
})

test('a failing save still answers JSON, never an empty body', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-admin-'))
  const admin = new AdminServer({
    file: path.join(dir, 'settings.json'),
    defaults: {},
    onSave: async () => { throw new Error('restart blew up') },
  })
  const post = response()
  await admin._handle(request('POST', '/api/config', JSON.stringify({ appId: 'z' })), post)
  assert.equal(post.status, 500)
  assert.deepEqual(JSON.parse(post.body), { ok: false, error: 'restart blew up' })
})

test('password fields stay write-only across saves and a failed save leaves disk untouched', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-admin-secret-'))
  const file = path.join(dir,'config.json')
  const admin = new AdminServer({ file,defaults:{ secret:'initial' },
    fields:[{key:'secret',type:'password'}],
    onSave:async config=>{if(config.secret==='invalid') throw new Error('bad credentials')} })
  for(const [method,body] of [['GET',{}],['POST',{secret:'changed'}],['POST',{secret:''}],['POST',{secret:'invalid'}]]){
    const out=response()
    await admin._handle(request(method,'/api/config',JSON.stringify(body)),out)
    assert.equal(out.status,body.secret==='invalid'?500:200)
    assert.equal(JSON.parse(out.body).config?.secret,undefined)
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{secret:'changed'})
})

test('owner lookup receives current settings and config accepts only declared fields', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-admin-fields-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const admin = new AdminServer({
    file: path.join(dir, 'settings.json'), defaults: { appId: 'app' },
    fields: [{ key: 'appId' }],
    resolveOwner: async (name, settings) => ({ openId: settings.appId + '-' + name }),
  })
  const lookup = response()
  await admin._handle(request('GET', '/api/resolve-owner?name=alice'), lookup)
  assert.equal(JSON.parse(lookup.body).openId, 'app-alice')
  const save = response()
  await admin._handle(request('POST', '/api/config', '{"appId":"new","larkCli":"unexpected"}'), save)
  assert.equal(JSON.parse(save.body).config.larkCli, undefined)
})
