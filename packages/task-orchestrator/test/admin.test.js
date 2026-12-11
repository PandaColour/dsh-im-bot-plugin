import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { AdminServer } from '../src/admin.js'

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
