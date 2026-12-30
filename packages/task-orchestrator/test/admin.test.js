import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { AdminServer, registerAdminRoutes } from '../src/admin.js'

const basePath = '/api/im-bot/lark'

function settingsFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-admin-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'settings.json')
}

function request(method, url, body = '') {
  const req = Readable.from(body ? [body] : [])
  req.method = method
  req.url = basePath + url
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

test('settings handler reads and saves configuration without a local port', async t => {
  const file = settingsFile(t)
  let saved = null
  const admin = new AdminServer({
    basePath,
    file, defaults: { appId: 'old' },
    fields: [{ key: 'appId', label: 'App' }],
    onSave: async value => { saved = value },
  })
  const get = response()
  await admin._handle(request('GET', '/config'), get)
  assert.equal(JSON.parse(get.body).config.appId, 'old')

  const post = response()
  await admin._handle(request('POST', '/config', JSON.stringify({ appId: 'new' })), post)
  assert.deepEqual(JSON.parse(post.body), { ok: true, config: { appId: 'new' } })
  assert.equal(saved.appId, 'new')
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).appId, 'new')
})

test('start and stop routes drive the lifecycle and persist the switch', async t => {
  const file = settingsFile(t)
  let running = true
  const calls = []
  const admin = new AdminServer({
    basePath,
    file, defaults: { appId: 'x', enabled: true }, fields: [],
    lifecycle: {
      status: () => ({ running }),
      start: async () => { calls.push('start'); running = true },
      stop: async () => { calls.push('stop'); running = false },
    },
  })

  const state = response()
  await admin._handle(request('GET', '/state'), state)
  assert.deepEqual(JSON.parse(state.body), { ok: true, enabled: true, running: true })

  const stopped = response()
  await admin._handle(request('POST', '/stop'), stopped)
  assert.deepEqual(JSON.parse(stopped.body), { ok: true, enabled: false, running: false })
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).enabled, false)

  const started = response()
  await admin._handle(request('POST', '/start'), started)
  assert.deepEqual(JSON.parse(started.body), { ok: true, enabled: true, running: true })
  assert.deepEqual(calls, ['stop', 'start'])
})

test('saving configuration never flips the switch', async t => {
  const file = settingsFile(t)
  const admin = new AdminServer({
    basePath,
    file, defaults: { appId: 'old', enabled: true }, fields: [{ key: 'appId', label: 'App' }],
    lifecycle: { status: () => ({ running: false }), start: async () => {}, stop: async () => {} },
  })
  await admin._handle(request('POST', '/stop'), response())

  const post = response()
  await admin._handle(request('POST', '/config', JSON.stringify({ appId: 'new', enabled: true })), post)
  assert.equal(JSON.parse(post.body).config.appId, 'new')
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).enabled, false)
})

test('start and stop report an unavailable lifecycle', async t => {
  const file = settingsFile(t)
  const admin = new AdminServer({ basePath, file, defaults: {} })
  const stop = response()
  await admin._handle(request('POST', '/stop'), stop)
  assert.equal(stop.status, 500)
  assert.match(JSON.parse(stop.body).error, /channel stop is unavailable/)
  const start = response()
  await admin._handle(request('POST', '/start'), start)
  assert.match(JSON.parse(start.body).error, /channel start is unavailable/)
})

test('registers only the Web settings and switch routes with authentication', async t => {
  const file = settingsFile(t)
  const admin = new AdminServer({
    basePath,
    file, defaults: { enabled: true },
    lifecycle: { status: () => ({ running: false }), start: async () => {}, stop: async () => {} },
  })
  const routes = []
  const dispose = registerAdminRoutes({ register(route) { routes.push(route); return () => {} } }, admin)
  assert.deepEqual(routes.map(route => route.path).sort(), [
    '/api/im-bot/lark/config', '/api/im-bot/lark/start', '/api/im-bot/lark/state', '/api/im-bot/lark/stop',
  ])
  assert.ok(routes.every(route => route.auth === 'required'))
  dispose()
})

test('unchanged owner names never touch the platform', async t => {
  const file = settingsFile(t)
  let lookups = 0
  const admin = new AdminServer({
    basePath,
    file,
    defaults: { appId: 'x', ownerNames: ['Alice'], owners: ['ou_1'] },
    fields: [{key: 'ownerNames'}, {key: 'appId'}],
    resolveOwner: async () => { lookups += 1; throw new Error('need_user_authorization') },
  })
  const post = response()
  await admin._handle(request('POST', '/config', JSON.stringify({ appId: 'y', ownerNames: ['Alice'], owners: [] })), post)
  const body = JSON.parse(post.body)
  assert.equal(post.status, 200)
  assert.equal(body.ok, true)
  assert.equal(lookups, 0)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).owners, ['ou_1'])
})

test('changed owner names re-resolve and report a readable failure', async t => {
  const file = settingsFile(t)
  const admin = new AdminServer({
    basePath,
    file,
    defaults: { ownerNames: ['Alice'], owners: ['ou_1'] },
    fields: [{key: 'ownerNames'}],
    resolveOwner: async () => { throw new Error('need_user_authorization') },
  })
  const post = response()
  await admin._handle(request('POST', '/config', JSON.stringify({ ownerNames: ['Bob'] })), post)
  const body = JSON.parse(post.body)
  assert.equal(post.status, 500)
  assert.equal(body.ok, false)
  assert.match(body.error, /无法解析 owner "Bob"/)
  assert.match(body.error, /need_user_authorization/)
})

test('a failing save still answers JSON, never an empty body', async t => {
  const file = settingsFile(t)
  const admin = new AdminServer({
    basePath,
    file,
    defaults: {},
    onSave: async () => { throw new Error('restart blew up') },
  })
  const post = response()
  await admin._handle(request('POST', '/config', JSON.stringify({ appId: 'z' })), post)
  assert.equal(post.status, 500)
  assert.deepEqual(JSON.parse(post.body), { ok: false, error: 'restart blew up' })
})

test('password fields stay write-only across saves and a failed save leaves disk untouched', async t => {
  const file = settingsFile(t)
  const admin = new AdminServer({ basePath, file,defaults:{ secret:'initial' },
    fields:[{key:'secret',type:'password'}],
    onSave:async config=>{if(config.secret==='invalid') throw new Error('bad credentials')} })
  for(const [method,body] of [['GET',{}],['POST',{secret:'changed'}],['POST',{secret:''}],['POST',{secret:'invalid'}]]){
    const out=response()
    await admin._handle(request(method,'/config',JSON.stringify(body)),out)
    assert.equal(out.status,body.secret==='invalid'?500:200)
    assert.equal(JSON.parse(out.body).config?.secret,undefined)
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{secret:'changed'})
})

test('saving resolves owners using submitted settings and never exposes credentials or undeclared keys', async t => {
  const file = settingsFile(t)
  fs.writeFileSync(file, JSON.stringify({ profile: 'unused', privateToken: 'unused-token' }))
  const admin = new AdminServer({
    basePath,
    file, defaults: { appId: 'app', ownerNames: [], owners: [] },
    fields: [{ key: 'appId' }, { key:'ownerNames' }, { key:'appSecret',type:'password',secret:true }],
    resolveOwner: async (name, settings) => ({ openId: settings.appId + '-' + name }),
  })
  const lookup = response()
  await admin._handle(request('GET', '/resolve-owner?name=alice'), lookup)
  assert.equal(lookup.status, 404)
  const save = response()
  await admin._handle(request('POST', '/config', JSON.stringify({
    appId:'new', appSecret:'secret', ownerNames:'alice, bob', owners:['forged'], larkCli:'unexpected',
  })), save)
  assert.equal(save.status, 200)
  assert.deepEqual(JSON.parse(save.body), {ok:true,config:{appId:'new',ownerNames:['alice','bob']}})
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {appId:'new',ownerNames:['alice','bob'],owners:['new-alice','new-bob']})
  await admin._handle(request('POST', '/config', JSON.stringify({ownerNames:''})), response())
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).owners, [])
})

test('only a persisted boolean true enables a channel', async t => {
  const file = settingsFile(t)
  for (const enabled of [undefined, null, 'true', true, false]) {
    fs.writeFileSync(file, JSON.stringify({ enabled }))
    const admin = new AdminServer({ basePath, file, defaults: { enabled:false } })
    const state = response()
    await admin._handle(request('GET', '/state'), state)
    assert.deepEqual(JSON.parse(state.body), { ok:true, enabled:enabled === true, running:false })
  }
})

test('the Web form converts comma-separated IDs to arrays before saving', async t => {
  const file = settingsFile(t)
  fs.writeFileSync(file, JSON.stringify({ owners:'oops', privateGroups:'oops' }))
  const admin = new AdminServer({
    basePath, file, defaults: { owners: [], privateGroups: [] },
    fields: [{key:'owners'}, {key:'privateGroups'}],
  })
  assert.deepEqual(admin.config, { owners: [], privateGroups: [] })
  const post = response()
  await admin._handle(request('POST', '/config', JSON.stringify({ owners:'a, b', privateGroups:'room1,room2' })), post)
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { owners:['a','b'], privateGroups:['room1','room2'] })
})
