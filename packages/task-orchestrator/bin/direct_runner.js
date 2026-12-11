#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runScheduledDsh } from '../src/dsh-runner.js'

const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const dir = path.join(home, 'im-bot', 'direct')
const idArg = process.argv.indexOf('--id')
const id = idArg >= 0 ? process.argv[idArg + 1] : ''
if (!id) { console.error('missing --id'); process.exit(2) }
const file = path.join(dir, `${id}.json`)

function read() { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
function write(task) {
  const tmp = `${file}.tmp${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(task, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
}
function now() { return new Date().toISOString() }

let task = read()
if (!task) process.exit(1)
if (task.status === 'canceled') process.exit(0)

let child = null
let stopped = false
function killChild() {
  if (!child?.pid) return
  try { process.kill(-child.pid, 'SIGTERM') } catch {
    try { process.kill(child.pid, 'SIGTERM') } catch {}
  }
}

const heartbeat = setInterval(() => {
  const current = read()
  if (!current || current.status !== 'running') return
  current.heartbeatAt = now()
  current.heartbeatTs = Date.now()
  current.missedHeartbeats = 0
  write(current)
}, 30000)
heartbeat.unref?.()

const cancelPoll = setInterval(() => {
  const current = read()
  if (current?.cancelRequested) { stopped = true; killChild() }
}, 2000)
cancelPoll.unref?.()

process.on('SIGTERM', () => { stopped = true; killChild(); process.exit(0) })
process.on('SIGINT', () => { stopped = true; killChild(); process.exit(0) })

task.status = 'running'
task.startedAt = task.startedAt || now()
task.heartbeatAt = now()
task.heartbeatTs = Date.now()
write(task)

const prompt = [
  '【后台任务触发】',
  `任务 id：${task.id}`,
  `任务别名：${task.alias || '-'}`,
  `工作目录：${task.workspace}`,
  '',
  '请立即在当前工作目录完成这个任务。',
  '任务指令：',
  task.command,
  '',
  '本次只执行当前后台任务；完成后按系统提示的 IM final_answer 格式输出结果。',
].join('\n')

try {
  const result = await runScheduledDsh({
    cwd: task.workspace,
    prompt,
    permissionMode: task.principal?.isOwner ? 'danger-full-access' : 'workspace-write',
    timeoutMs: 24 * 60 * 60 * 1000,
    onChild: value => { child = value; task.pid = value.pid || task.pid; write(task) },
  })
  clearInterval(heartbeat)
  clearInterval(cancelPoll)
  task = read() || task
  if (stopped || task.cancelRequested) {
    task.status = 'canceled'; task.finishedAt = now(); task.heartbeatAt = now(); write(task); process.exit(0)
  }
  if (result.ok) {
    task.status = 'done'; task.result = result.text; task.sessionId = result.sessionId || ''
  } else {
    task.status = 'failed'; task.error = result.error || 'direct task failed'
  }
  task.finishedAt = now(); task.heartbeatAt = now(); write(task)
  process.exit(result.ok ? 0 : 1)
} catch (error) {
  clearInterval(heartbeat); clearInterval(cancelPoll)
  task = read() || task
  task.status = 'failed'; task.error = error.message; task.finishedAt = now(); write(task)
  process.exit(1)
}
