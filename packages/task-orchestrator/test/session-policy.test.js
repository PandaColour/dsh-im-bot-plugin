import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { SessionPolicy, sessionGapExpired } from '../src/session-policy.js'

function fixture(t, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'im-session-policy-'))
  t.after(() => fs.rmSync(root, {recursive:true, force:true}))
  const policy = new SessionPolicy(root, config)
  let route
  policy.register({register(spec) { route = spec }})
  assert.equal(route.auth, 'required')
  assert.equal(route.path, '/api/im-bot/session-policy')
  const request = async (body, method = body ? 'POST' : 'GET', type = 'application/json') => {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
    req.headers = {'content-type':type}
    req.method = method
    const res = {statusCode:200, setHeader() {}, end(text) { this.json = JSON.parse(text) }}
    await route.handler(req, res)
    return {status:res.statusCode, ...res.json}
  }
  return {root, policy, request}
}

test('Web policy applies live, persists per profile and allows a bot to opt out or inherit', async t => {
  const {root, policy, request} = fixture(t)
  const config = {sessionPolicy:policy}
  const initial = await request()
  assert.equal(initial.session_gap_hours, 0)
  assert.deepEqual(initial.overrides, {})
  const expired = (id, hours) => sessionGapExpired(config, id, 1000, 1000 + hours * 3600000)
  assert.equal(expired('lark', 48), false)
  const settings = {version:initial.version, session_gap_hours:3, overrides:{lark:0, wecom:0.5}}
  const saved = await request(settings)
  assert.equal(saved.ok, true)
  assert.equal(expired('lark', 48), false)
  assert.equal(expired('wecom', 0.5), true)
  assert.equal(expired('qq', 2), false)
  assert.equal(expired('dingtalk', 3), true)
  const restarted = new SessionPolicy(root)
  assert.equal(restarted.hoursFor('lark'), 0)
  assert.equal(restarted.hoursFor('wecom'), 0.5)
  assert.equal(restarted.hoursFor('qq'), 3)
  assert.equal((await request({...settings, overrides:{}})).status, 409)
  assert.deepEqual(await request(), saved)
  assert.equal((await request({...settings, version:saved.version, overrides:{}})).ok, true)
  assert.equal(expired('lark', 3), true)
})

test('an invalid local policy cannot prevent IM startup or rotate existing chats', t => {
  const {root} = fixture(t)
  const file = path.join(root, 'session-policy.json')
  const malformed = '{"session_gap_hours":3,"overrides":{"qq":"disabled"}}'
  fs.writeFileSync(file, malformed)
  const policy = new SessionPolicy(root)
  assert.equal(policy.hoursFor('qq'), 0)
  assert.equal(policy.hoursFor('lark'), 0)
  assert.equal(fs.readFileSync(file,'utf8'), malformed)
})

test('invalid policy writes leave the active settings unchanged and an explicit zero overrides startup config', async t => {
  const config = {session_gap_hours:6}
  const {root, request} = fixture(t, config)
  const initial = await request()
  assert.equal(initial.session_gap_hours, 6)
  const body = {version:initial.version, session_gap_hours:0, overrides:{}}
  for (const invalid of [-1, 0.01, '2', null, true, [], 1e308]) {
    assert.equal((await request({...body, session_gap_hours:invalid})).status, 400)
    assert.equal((await request({...body, overrides:{qq:invalid}})).status, 400)
  }
  for (const overrides of [null, [], {web:3}, {lark:{}}]) {
    assert.equal((await request({...body, overrides})).status, 400)
  }
  assert.equal((await request(body, 'PUT')).status, 405)
  assert.equal((await request(body, 'POST', 'text/plain')).status, 400)
  assert.equal((await request({...body, data:'x'.repeat(5000)})).status, 400)
  assert.deepEqual(await request(), initial)
  assert.equal((await request(body)).ok, true)
  assert.equal(new SessionPolicy(root, config).hoursFor('qq'), 0)
})
