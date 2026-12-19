#!/usr/bin/env node
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { text } from 'node:stream/consumers'
import path from 'node:path'

const FILE = 'scheduled.json'
const LOCK = '.scheduled.lock'

function fail(message) { throw new Error(message) }
function readArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) { args._.push(token); continue }
    const key = token.slice(2)
    if (key === 'yes') { args.yes = true; continue }
    if (key === 'command=-') { args.command = '-'; continue }
    const value = argv[i + 1]
    if (value == null || value.startsWith('--')) fail(`缺少 --${key} 的值`)
    args[key] = value
    i += 1
  }
  return args
}
export function load(dir) {
  const file = path.join(dir, FILE)
  if (!fs.existsSync(file)) return { version: 1, tasks: [] }
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!data || !Array.isArray(data.tasks)) throw new Error('tasks 必须是数组')
    return data
  } catch (error) { fail(`读取 ${FILE} 失败：${error.message}`) }
}
export function save(dir, data) {
  const file = path.join(dir, FILE)
  const tmp = `${file}.tmp${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
}
// The CLI is copied into each workspace. Import this same implementation in
// the host so both processes lock the entire read/modify/rename sequence.
// SQLite releases the OS lock even if a writer exits unexpectedly.
export function withLock(dir, fn) {
  const db = new DatabaseSync(path.join(dir, LOCK), { timeout: import.meta.main ? 3000 : 150 })
  try {
    db.exec('BEGIN IMMEDIATE')
    return fn()
  } finally {
    db.close()
  }
}
function newId() {
  const d = new Date()
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`
  return `st_${stamp}_${Math.random().toString(16).slice(2, 8)}`
}
function positive(value, name) {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) fail(`--${name} 必须是正整数`)
  return n
}

async function main() {
  const args = readArgs(process.argv.slice(2))
  const cmd = args._.shift()
  const dir = path.resolve(args.cwd || process.cwd())
  fs.mkdirSync(dir, { recursive: true })
  if (!cmd) fail('用法：schedule_cli.js add|list|remove|clear ...')

  if (cmd === 'add') {
    const type = String(args.type || '')
    if (!['once', 'cycle'].includes(type)) fail('--type 必须是 once 或 cycle')
    const count = positive(args.count, 'count')
    if (args.command !== '-' || process.stdin.isTTY) fail('请用 --command - 从标准输入传入 UTF-8 任务正文')
    const command = (await text(process.stdin)).trim()
    if (!command) fail('--command 不能为空')
    const interval = args.interval == null ? count : positive(args.interval, 'interval')
    const tool = String(args.tool || '').trim()
    withLock(dir, () => {
      const data = load(dir)
      const existing = data.tasks.find(task => task.type === type && String(task.command || '').trim() === command && (task.tool || '') === tool)
      if (existing) {
        console.log(`已存在相同定时任务 ${existing.id}，未重复创建。`)
        return
      }
      const task = {
        id: newId(), type, hit_count: count, interval,
        intervals: [], interval_index: 0, command, tool,
        enabled: true, created_at: new Date().toISOString(),
        last_fired_at: '', fire_count: 0,
      }
      data.tasks.push(task)
      save(dir, data)
      console.log(`已添加定时任务 ${task.id}：${type === 'once' ? `${count} 分钟后执行一次` : `每 ${interval} 分钟执行一次（首次 ${count} 分钟后）`}`)
    })
  } else if (cmd === 'list') {
    const data = load(dir)
    if (!data.tasks.length) console.log('暂无定时任务。')
    for (const task of data.tasks) {
      console.log(`${task.id}｜${task.type}｜hit=${task.hit_count}｜interval=${task.interval}｜${String(task.command || '').slice(0, 80)}${task.tool ? `｜tool=${task.tool}` : ''}`)
    }
  } else if (cmd === 'remove') {
    const id = String(args.id || '')
    if (!id) fail('用法：remove --id <task-id>')
    withLock(dir, () => {
      const data = load(dir)
      const before = data.tasks.length
      data.tasks = data.tasks.filter(task => task.id !== id)
      if (data.tasks.length === before) fail(`没有找到任务：${id}`)
      save(dir, data)
      console.log(`已删除定时任务 ${id}。`)
    })
  } else if (cmd === 'clear') {
    if (!args.yes) fail('clear 需要 --yes 确认')
    withLock(dir, () => {
      const data = load(dir)
      const n = data.tasks.length
      data.tasks = []
      save(dir, data)
      console.log(`已清空 ${n} 个定时任务。`)
    })
  } else {
    fail(`未知命令：${cmd}`)
  }
}

if (import.meta.main) {
  try { await main() } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
