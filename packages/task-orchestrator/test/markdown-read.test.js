import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { DshAgentRuntime } from '../src/dsh-runtime.js'

const broken = Buffer.from([0xb7, 0xb2])
const file = 'workspace/projects/ads_w_system/state/knowledge_log.md'
const workspace = path.resolve('chat-A')
const absolute = path.resolve(workspace, file)

function fixture(bytes) {
  let reads = 0
  const fs = {
    async resolve(name, { cwd } = {}) {
      const displayPath = path.resolve(cwd || workspace, name)
      return { displayPath, real: displayPath }
    },
    processPath: target => target.real,
    contains: (root, target) => target.real.startsWith(root.real + path.sep),
    async stat() { return { type: 'file', size: bytes.length, version: 'v1' } },
    async readByteRange(_, { offset, length }) {
      reads++
      return bytes.subarray(offset, offset + length)
    },
  }
  const handlers = {}
  const ctx = {
    on(name, handler) { handlers[name] = handler },
    get: name => ({ fs, workingDirectory: { ensure: async () => workspace } })[name],
  }
  const hostEvents = []
  const runtime = new DshAgentRuntime({ agents: {}, on(name) { hostEvents.push(name) } })
  runtime.bindings.set('A', { workspace, kind: 'group', conversationId: 'chat-A' })
  runtime.setupIm(ctx, 'A')
  assert.ok(!hostEvents.includes('tools/execute'))
  const failure = {
    isError: true,
    error: { info: { code: 'FS_NOT_TEXT' }, message: 'cannot read "' + absolute + '": invalid UTF-8 text' },
  }
  async function read(args = {}, patch = {}, native = failure) {
    const exec = {
      name: 'read', arguments: { file_path: file, ...args }, agent: { id: 'A' },
      signal: new AbortController().signal, ...patch,
    }
    let calls = 0
    const next = async () => { calls++; return native }
    const result = await (handlers['tools/execute']?.(exec, next) ?? next())
    assert.equal(calls, 1)
    return result
  }
  return { read, failure, reads: () => reads, fs, runtime }
}

test('IM read recovers the valid parts of a damaged knowledge log and preserves line numbers', async () => {
  const bytes = Buffer.concat([Buffer.from('正常记录📌\r\n'), broken, Buffer.from('完成同步。\n')])
  const original = Buffer.from(bytes)
  const { read } = fixture(bytes)
  const result = await read()
  assert.equal(result.isError, false)
  assert.deepEqual(result.value, {
    path: absolute, offset: 1, totalLines: 2,
    lines: [{ number: 1, text: '正常记录📌' }, { number: 2, text: '��完成同步。' }],
  })
  assert.deepEqual((await read({ offset: 2, limit: 1 })).value.lines, [result.value.lines[1]])
  assert.deepEqual(bytes, original)
})

test('read recovery respects byte boundaries, a truncated tail, pagination and output limits', async () => {
  const bytes = Buffer.concat([Buffer.from('正常\n' + '中'.repeat(2500) + '\n你好📌\n'), Buffer.from([0xe5, 0xb7])])
  const { fs, read } = fixture(bytes)
  const range = fs.readByteRange
  fs.readByteRange = (target, { offset, length }) => range(target, { offset, length: Math.min(length, 101) })
  const window = (await read({ offset: 2, limit: 2 })).value
  assert.equal(window.totalLines, 4)
  assert.equal(window.lines.length, 2)
  assert.ok(window.lines[0].text.startsWith('中'.repeat(2000)))
  assert.ok(window.lines[0].text.length < 2100)
  assert.deepEqual(window.lines[1], { number: 3, text: '你好📌' })
  assert.deepEqual((await read({ offset: 4 })).value.lines, [{ number: 4, text: '�' }])
  assert.ok((await read({ offset: 5 })).isError)
})

test('IM recovery never takes over other tools, other agents, remote hosts or normal errors', async () => {
  const { read, reads, failure, runtime } = fixture(broken)
  for (const result of [
    { isError: false, value: { lines: [] } },
    { isError: true, error: { message: failure.error.message, info: { code: 'FS_PERMISSION_DENIED' } } },
    { isError: true, error: { message: 'binary file', info: { code: 'FS_NOT_TEXT' } } },
  ]) assert.equal(await read({}, {}, result), result)
  for (const patch of [{ name: 'edit' }, { agent: { id: 'web' } }, { host: { id: 'remote' } }, { signal: AbortSignal.abort() }]) {
    assert.equal(await read({}, patch), failure)
  }
  assert.equal(await read({ file_path: 'config.json' }), failure)
  runtime.bindings.delete('A')
  assert.equal(await read(), failure)
  assert.equal(reads(), 0)
})

test('a link out of the bound workspace, a binary payload or a failed retry preserves the native error', async () => {
  const link = fixture(broken)
  const resolve = link.fs.resolve
  link.fs.resolve = async (name, opts) => {
    const target = await resolve(name, opts)
    if (name === file) target.real = path.resolve('chat-B', file)
    return target
  }
  assert.equal(await link.read(), link.failure)
  assert.equal(link.reads(), 0)
  const binary = fixture(Buffer.from([0xb7, 0xb2, 0]))
  assert.equal(await binary.read(), binary.failure)
  const gone = fixture(broken)
  gone.fs.readByteRange = async () => { throw new Error('workspace removed') }
  assert.equal(await gone.read(), gone.failure)
})

test('a long log keeps the byte cap and can resume past it to recover a damaged last line', async () => {
  const { read } = fixture(Buffer.concat([Buffer.from(('文'.repeat(1000) + '\n').repeat(30)), broken, Buffer.from('完成')]))
  const first = (await read()).value
  assert.equal(first.lines.length, 17)
  assert.equal(first.totalLines, 31)
  const last = (await read({ offset: first.lines.at(-1).number + 1 })).value
  assert.equal(last.lines[0].number, 18)
  assert.deepEqual(last.lines.at(-1), { number: 31, text: '��完成' })
})

test('a changed file or detached binding discards the recovered snapshot', async () => {
  const changed = fixture(broken)
  let version = 0
  changed.fs.stat = async () => ({ type: 'file', size: broken.length, version: String(++version) })
  assert.equal(await changed.read(), changed.failure)
  const detached = fixture(broken)
  detached.fs.readByteRange = async () => {
    detached.runtime.bindings.delete('A')
    return broken
  }
  assert.equal(await detached.read(), detached.failure)
})
