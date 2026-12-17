import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runHeadless } from '../src/dsh-runner.js'

test('headless reads DSH 0.3 nested final output and removes the temporary model patch', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'im-runner-'))
  const { DSH_BIN, DSH_HOME } = process.env
  t.after(() => {
    for (const [key, value] of Object.entries({ DSH_BIN, DSH_HOME })) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fs.rmSync(cwd, { recursive: true, force: true })
  })
  process.env.DSH_HOME = cwd
  process.env.DSH_BIN = path.join(cwd, 'stub.cjs')
  fs.writeFileSync(process.env.DSH_BIN, `
    const fs = require('node:fs')
    const patch = process.argv[process.argv.indexOf('--patch') + 1]
    fs.writeFileSync('path', patch)
    const selection = JSON.parse(fs.readFileSync(patch)).at(-1).config
    const final = { sessionId: 'task', text: selection.reasoningEffort + process.argv.at(-1) }
    console.log(JSON.stringify({ type: 'final', final }))
  `)
  const result = await runHeadless({
    cwd, prompt: '测试', systemPrompt: 'IM', profile: 'web',
    selection: { provider: 'test', model: 'flash', reasoningEffort: 'high' },
  })
  assert.deepEqual(result, { ok: true, sessionId: 'task', text: 'highIM\n\n测试' })
  assert.equal(fs.existsSync(fs.readFileSync(path.join(cwd, 'path'), 'utf8')), false)
})
