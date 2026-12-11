import test from 'node:test'
import assert from 'node:assert/strict'
import { createBranchManager, BranchUnavailableError } from '../src/branch.js'

test('native Host fork is selected without dsh-cmd-starter', async () => {
  const calls = []
  const runtime = { async forkSession(input) { calls.push(input); return 'child-session' } }
  const ctx = { sessions: { fork() {} } }
  const branch = createBranchManager(ctx, { required: true }, { runtime })
  assert.equal(branch.kind, 'native')
  const child = await branch.fork({ sourceSessionId: 'source', sourceSession: {}, cwd: '/tmp' })
  assert.equal(child, 'child-session')
  assert.equal(calls[0].sourceSessionId, 'source')
})

test('missing fork capability fails fast when required', () => {
  assert.throws(
    () => createBranchManager({}, { strategy: 'off', required: true }, { runtime: {} }),
    BranchUnavailableError,
  )
})
