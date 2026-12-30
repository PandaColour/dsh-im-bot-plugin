import test from 'node:test'
import assert from 'node:assert/strict'
import { createBranchManager } from '../src/branch.js'
import { copySession } from '../src/handoff.js'

function nativeCtx() {
  return {
    agents: { createFromData() {} },
    get(name) { return name === 'sessionQuery' ? { observeSession() {} } : undefined },
    get sessionQuery() { throw new Error('cannot get property "sessionQuery" without inject') },
  }
}

test('native Host fork uses the session id and the requested workspace', async () => {
  const calls = []
  const runtime = { async forkSession(input) { calls.push(input); return 'child-session' } }
  const ctx = nativeCtx()
  const branch = createBranchManager(ctx, runtime)
  assert.equal(branch.available, true)
  const child = await branch.fork({ sourceSessionId: 'source', cwd: '/tmp' })
  assert.equal(child, 'child-session')
  assert.deepEqual(calls, [{ sourceSessionId: 'source', workspace: '/tmp' }])
})

test('missing session query or agent creation allows a new foreground session without a copy', async () => {
  const runtime = { forkSession() { assert.fail('must not fork') } }
  for (const ctx of [{ agents: nativeCtx().agents, get() {} }, { agents: {}, get: nativeCtx().get }]) {
    const branch = createBranchManager(ctx, runtime)
    assert.equal(branch.available, false)
    assert.equal(await copySession(branch, runtime, 'source', '/tmp'), '')
  }
})

test('native fork failures propagate once', async () => {
  const error = new Error('data creation failed')
  const ctx = nativeCtx()
  let attempts = 0
  const runtime = { async forkSession() { attempts++; throw error } }
  const branch = createBranchManager(ctx, runtime)
  await assert.rejects(branch.fork({ sourceSessionId: 'source', cwd: '/tmp' }), failure => failure === error)
  assert.equal(attempts, 1)
})
