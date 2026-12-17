import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../bin/dsh-im.js', import.meta.url))

test('CLI defaults to installing into Web and keeps standalone mode opt-in', { skip: process.platform === 'win32' }, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-im-cli-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  for (const profile of ['web', 'im']) {
    const dir = path.join(home, 'profiles', profile)
    fs.mkdirSync(path.join(dir, 'node_modules/dsh-im'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'package.json'), '{}')
    fs.writeFileSync(path.join(dir, 'node_modules/dsh-im/package.json'), '{}')
  }
  fs.writeFileSync(path.join(home, 'dsh'), '#!/bin/sh\necho "$@"\n', { mode: 0o700 })
  fs.writeFileSync(path.join(home, 'npm'), '#!/bin/sh\nfor dest do :; done\ntouch "$dest/build.tgz"\necho build.tgz\n', { mode: 0o700 })
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], {
    encoding: 'utf8', env: { ...process.env, DSH_HOME: home, PATH: home + ':' + process.env.PATH },
  }).trim()
  for (const args of [[], ['install'], ['install','--profile','web']]) {
    assert.match(run(...args), /^plugin --profile web add file:.*\/im-packages\/web\/[^/]+\.tgz$/)
  }
  assert.match(run('install','--profile','im'), /^plugin --profile im add file:.*\/im-packages\/im\/[^/]+\.tgz$/)
  assert.equal(run('start'), '--profile web --port 3080')
  assert.equal(run('start','--profile','im'), '--profile im --port 3090')
  assert.equal(run('--profile','im','--no-open'), '--profile im --port 3090 --no-open')
})
