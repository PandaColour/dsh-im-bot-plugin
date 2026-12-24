import test from 'node:test'
import assert from 'node:assert/strict'
import { createBranchManager, BranchUnavailableError } from '../src/branch.js'

function nativeCtx() {
  return {
    agents: { createFromData() {} },
    get(name) { return name === 'sessionQuery' ? { observeSession() {} } : undefined },
    get sessionQuery() { throw new Error('cannot get property "sessionQuery" without inject') },
  }
}

test('native Host fork is selected without dsh-cmd-starter', async () => {
  const calls = []
  const runtime = { async forkSession(input) { calls.push(input); return 'child-session' } }
  const ctx = nativeCtx()
  const branch = createBranchManager(ctx, { strategy: 'native', required: true }, { runtime })
  assert.equal(branch.kind, 'native')
  const child = await branch.fork({ sourceSessionId: 'source', sourceSession: {}, cwd: '/tmp' })
  assert.equal(child, 'child-session')
  assert.equal(calls[0].sourceSessionId, 'source')
})

test('legacy seeded creation alone does not advertise native fork', () => {
  const ctx = { agents: { create() {} }, sessions: { fork() {} } }
  const branch = createBranchManager(ctx, { strategy: 'native', required: false }, { runtime: { forkSession() {} } })
  assert.equal(branch.available, false)
})

test('native fork failures propagate without retrying another strategy', async () => {
  const error = new Error('data creation failed')
  const ctx = nativeCtx()
  let attempts = 0
  const runtime = { async forkSession() { attempts++; throw error } }
  const branch = createBranchManager(ctx, { strategy: 'native' }, { runtime })
  await assert.rejects(branch.fork({ sourceSessionId: 'source', cwd: '/tmp' }), failure => failure === error)
  assert.equal(attempts, 1)
})

test('off disables fork even when native services are available', () => {
  const branch = createBranchManager(nativeCtx(), { strategy: 'off', required: false }, { runtime: { forkSession() {} } })
  assert.equal(branch.kind, 'unavailable')
  assert.equal(branch.available, false)
})

test('missing fork capability fails fast when required', () => {
  assert.throws(
    () => createBranchManager({}, { strategy: 'off', required: true }, { runtime: {} }),
    BranchUnavailableError,
  )
})
