import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { parseFinalAnswer } from './final-answer.js'

const ACTIVE = new Set(['queued', 'starting', 'running'])
const MAX_PER_CONV = 2

function now() { return new Date().toISOString() }
function homeDir() { return process.env.DSH_HOME || path.join(os.homedir(), '.dsh') }
function directDir() { return path.join(homeDir(), 'im-bot', 'direct') }
function ensureDir() { fs.mkdirSync(directDir(), { recursive: true, mode: 0o700 }) }
function taskPath(id) { return path.join(directDir(), `${id}.json`) }

function readTask(id) {
  try { return JSON.parse(fs.readFileSync(taskPath(id), 'utf8')) } catch { return null }
}
function writeTask(task) {
  ensureDir()
  const file = taskPath(task.id)
  const tmp = `${file}.tmp${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(task, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
}
function allTasks() {
  ensureDir()
  return fs.readdirSync(directDir()).filter(name => name.endsWith('.json')).map(name => {
    try { return JSON.parse(fs.readFileSync(path.join(directDir(), name), 'utf8')) } catch { return null }
  }).filter(Boolean)
}
function pidAlive(pid) {
  try { process.kill(Number(pid), 0); return true } catch { return false }
}

export class DirectManager {
  constructor(hub, { intervalMs = 5000, runnerPath = null, logger = console } = {}) {
    this.hub = hub
    this.intervalMs = Math.max(1000, Number(intervalMs) || 5000)
    this.runnerPath = runnerPath || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'bin', 'direct_runner.js')
    this.logger = logger
    this.timer = null
    this.busy = new Set()
  }

  start() {
    if (this.timer) return
    this.recover()
    this.timer = setInterval(() => { this.tick().catch(error => this.logger.warn?.('[direct] tick failed', error)) }, this.intervalMs)
    this.timer.unref?.()
    this.tick().catch(() => {})
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  submit({ conversation, text, alias = '' }) {
    const command = String(text || '').trim()
    if (!command) throw new Error('任务指令为空')
    const key = conversation.key || `${conversation.channelId}:${conversation.conversationId}`
    const active = allTasks().filter(task => task.conversationKey === key && ACTIVE.has(task.status))
    if (active.length >= MAX_PER_CONV) throw new Error('当前已有 2 个长任务在执行，请稍后再试')
    if (alias && active.some(task => task.alias === alias)) throw new Error('当前会话已有同名后台任务')
    const id = `dt_${Date.now()}_${randomUUID().slice(0, 6)}`
    const task = {
      id, conversationKey: key, conversation, workspace: conversation.workspace,
      channelId: conversation.channelId, conversationId: conversation.conversationId,
      principal: conversation.principal, kind: conversation.kind,
      alias: String(alias || ''), command: command.slice(0, 500),
      status: 'queued', createdAt: now(), startedAt: '', finishedAt: '',
      heartbeatAt: '', heartbeatTs: 0, missedHeartbeats: 0, pid: 0,
      error: '', sessionId: '', lastNotifyAt: '', delivered: false,
    }
    writeTask(task)
    this._syncStore(task)
    this._spawn(task)
    this._notify(task, task.alias
      ? `长任务已开始：${task.alias}（Job ID: ${task.id}）`
      : `长任务已开始（Job ID: ${task.id}）`)
    return task
  }

  cancel(id) {
    const task = readTask(String(id || ''))
    if (!task) throw new Error(`任务不存在：${id}`)
    if (!ACTIVE.has(task.status)) return task
    task.cancelRequested = true
    task.status = 'canceled'
    task.finishedAt = now()
    writeTask(task)
    this._syncStore(task)
    if (task.pid) {
      try { process.kill(Number(task.pid), 'SIGTERM') } catch {}
    }
    this._notify(task, `后台任务已终止（Job ID: ${task.id}）。`)
    return task
  }

  list(conversationKey = '') {
    const tasks = allTasks()
      .filter(task => !conversationKey || task.conversationKey === conversationKey)
    return tasks.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  }

  get(id) { return readTask(String(id || '')) }

  recover() {
    for (const task of allTasks()) {
      if (!ACTIVE.has(task.status)) {
        if (task.status === 'done' && !task.delivered) this._deliver(task)
        continue
      }
      if (task.pid && !pidAlive(task.pid)) {
        task.status = 'failed'
        task.error = 'runner 进程不存在'
        task.finishedAt = now()
        writeTask(task)
        this._syncStore(task)
        this._notify(task, `后台任务失败（ID: ${task.id}）：runner 进程不存在`)
      }
    }
    this._pump()
  }

  _pump() {
    for (const task of allTasks().filter(item => item.status === 'queued')) this._spawn(task)
  }

  _spawn(task) {
    try {
      const child = spawn(process.execPath, [this.runnerPath, '--id', task.id], {
        cwd: task.workspace,
        env: { ...process.env, DSH_HOME: homeDir(), DSH_BIN: process.env.DSH_BIN || process.argv[1] || 'dsh' },
        detached: true, stdio: 'ignore', windowsHide: true,
      })
      child.unref()
      task.pid = child.pid || 0
      task.status = 'running'
      task.startedAt = now()
      task.heartbeatAt = task.startedAt
      task.heartbeatTs = Date.now()
      writeTask(task)
      this._syncStore(task)
    } catch (error) {
      task.status = 'failed'
      task.error = `启动 runner 失败：${error.message}`
      task.finishedAt = now()
      writeTask(task)
      this._syncStore(task)
      this._notify(task, `后台任务失败（ID: ${task.id}）：${task.error}`)
    }
  }

  async tick() {
    for (const task of allTasks()) {
      if (task.status === 'done' && !task.delivered) {
        await this._deliver(task)
        continue
      }
      if (task.status === 'failed' && !task.failureNotified) {
        task.failureNotified = true
        writeTask(task)
        this._notify(task, `后台任务失败（ID: ${task.id}）：${task.error || 'unknown'}`)
        continue
      }
      if (!ACTIVE.has(task.status)) continue
      const last = Number(task.heartbeatTs || 0)
      const stale = Date.now() - last
      if (task.pid && !pidAlive(task.pid)) {
        task.status = 'failed'
        task.error = 'runner 进程不存在'
        task.finishedAt = now()
        writeTask(task)
        this._syncStore(task)
        this._notify(task, `后台任务失败（ID: ${task.id}）：runner 进程不存在`)
        continue
      }
      if (stale > 3 * 60 * 1000 && (task.missedHeartbeats || 0) >= 3) {
        task.status = 'failed'
        task.error = `runner 失联 ${Math.round(stale / 60000)} 分钟`
        task.finishedAt = now()
        writeTask(task)
        this._syncStore(task)
        this._notify(task, `后台任务失败（ID: ${task.id}）：${task.error}`)
        continue
      }
      if (stale > 60 * 1000) {
        task.missedHeartbeats = Number(task.missedHeartbeats || 0) + 1
        writeTask(task)
      } else if (task.missedHeartbeats) {
        task.missedHeartbeats = 0
        writeTask(task)
      }
      const lastNotify = Date.parse(task.lastNotifyAt || '') || 0
      if (Date.now() - lastNotify >= 30 * 60 * 1000) {
        task.lastNotifyAt = now()
        writeTask(task)
        this._notify(task, `后台任务「${task.alias || task.id}」仍在运行（Job ID: ${task.id}）。`)
      }
    }
  }

  async _deliver(task) {
    if (task.delivered) return
    task.delivered = true
    writeTask(task)
    this._syncStore(task)
    const channel = this.hub.channels.get(task.channelId)
    channel?.durationStats?.record?.(this.hub.store.getTask(task.id))
    if (!channel) return
    const parsed = parseFinalAnswer(task.result || '')
    if (parsed.ok && parsed.answer.action) {
      await channel.channel?.send?.(task.conversation, {
        text: parsed.answer.reply_text,
        files: parsed.answer.files,
        images: parsed.answer.images,
        card: parsed.answer.card,
      })
    }
  }

  _notify(task, text) {
    const channel = this.hub.channels.get(task.channelId)
    Promise.resolve(channel?.channel?.send?.(task.conversation, { text })).catch(() => {})
  }

  _syncStore(task) {
    if (!this.hub?.store || !task?.id) return
    const record = {
      id: task.id, runtimeType: 'direct', conversationKey: task.conversationKey,
      conversation: task.conversation, workspace: task.workspace,
      alias: task.alias, messageId: '', command: task.command,
      sessionId: task.sessionId, status: task.status,
      createdAt: task.createdAt, startedAt: task.startedAt,
      finishedAt: task.finishedAt, error: task.error,
    }
    this.hub.store.setTask(task.id, record)
  }
}
