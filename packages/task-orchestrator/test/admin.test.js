import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AdminServer } from '../src/admin.js'

test('admin form reads and saves settings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-admin-'))
  const file = path.join(dir, 'settings.json')
  let saved = null
  const server = new AdminServer({
    title: 'Test bot', file, defaults: { profile: 'old' },
    host: '127.0.0.1', port: 18082,
    fields: [{ key: 'profile', label: 'Profile' }],
    onSave: async value => { saved = value },
  })
  await server.start()
  try {
    const get = await fetch('http://127.0.0.1:18082/api/config')
    assert.equal((await get.json()).config.profile, 'old')
    const post = await fetch('http://127.0.0.1:18082/api/config', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile: 'new' }),
    })
    assert.equal((await post.json()).config.profile, 'new')
    assert.equal(saved.profile, 'new')
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).profile, 'new')
  } finally {
    await server.stop()
  }
})
