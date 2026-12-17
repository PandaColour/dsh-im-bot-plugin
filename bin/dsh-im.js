#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { webModelRows } from '../packages/task-orchestrator/src/model-patch.js'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { profile: { type: 'string' }, port: { type: 'string' }, 'no-open': { type: 'boolean' }, help: { type: 'boolean' } },
})
if (values.help) {
  console.log(`dsh-im [install | start] [--profile web|im] [--port PORT] [--no-open]
  dsh-im                       默认安装到现有 Web，不启动服务
  dsh-im install --profile im  仅安装独立模式
  dsh-im start                 启动 Web，默认端口 3080
  dsh-im start --profile im    启动独立模式，默认端口 3090`)
  process.exit(0)
}
const profile = values.profile ?? 'web'
// A bare invocation installs into Web without competing with an existing server.
const launchRequested = profile === 'im' || values.port !== undefined || values['no-open']
const action = positionals[0] ?? (launchRequested ? 'start' : 'install')
if (!['install', 'start'].includes(action) || !['im','web'].includes(profile)) throw new Error('参数有误，请使用 --help')
const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const dir = path.join(home, 'profiles', profile)
const root = fileURLToPath(new URL('../', import.meta.url))
function run(bin, args, options = {}) {
  const result = spawnSync(bin, args, { stdio: 'inherit', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status || 1)
  return result.stdout
}
const cli = process.platform === 'win32' ? 'dsh.cmd' : 'dsh'
if (!fs.existsSync(path.join(dir, 'package.json'))) {
  const template = profile === 'web' ? [] : ['--from-default-profile', 'web']
  run(cli, ['--profile', profile, ...template, '--help'], { stdio: ['ignore','ignore','inherit'] })
  if (profile === 'im') {
    const rows = webModelRows('web')
    if (rows.length) fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), JSON.stringify(rows, null, 2), { mode: 0o600 })
  }
}
const installed = path.join(dir, 'node_modules', 'dsh-im', 'package.json')
if (action === 'install' || !fs.existsSync(installed)) {
  const dest = path.join(home, 'im-packages', profile)
  fs.mkdirSync(dest, { recursive: true })
  const name = run(process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['pack', '--ignore-scripts', '--silent', '--pack-destination', dest],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
  // Give changed local builds distinct URLs even when they share a development version.
  const packed = path.join(dest, name)
  const hash = createHash('sha256').update(fs.readFileSync(packed)).digest('hex').slice(0, 16)
  const file = path.join(dest, `dsh-im-${hash}.tgz`)
  fs.renameSync(packed, file)
  run(cli, ['plugin', '--profile', profile, 'add', 'file:' + file])
  for (const old of fs.readdirSync(dest)) {
    if (/^dsh-im-[0-9a-f]{16}\.tgz$/.test(old) && old !== path.basename(file)) fs.unlinkSync(path.join(dest, old))
  }
}
if (action === 'start') {
  const args = ['--profile', profile, '--port', values.port || (profile === 'im' ? '3090' : '3080')]
  if (values['no-open']) args.push('--no-open')
  run(cli, args)
}
