import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { digest } from './model-routes.js'
import { redactTaskText } from './redact-task-text.js'
import { MemoryStore } from './store.js'

const memory = new WeakMap()
const live = new WeakMap()
const terminal = new Set(['completed', 'blocked', 'failed', 'cancelled'])
const blocked = (id, summary = '无法核实专家任务状态，已停止以免重复操作。') => ({ id, status: 'blocked', summary })

export function expertRunKey(id, prompt) {
  return id === '@general' ? '@general:' + digest(prompt.normalize('NFC').trim().replace(/\s+/gu, ' ')) : id
}

// The IM profile, never the agent's workspace, owns this file. Task JSON is
// a process-local snapshot and cannot arbitrate claims between workers.
function database(store) {
  if (store instanceof MemoryStore) {
    if (!memory.has(store)) memory.set(store, new DatabaseSync(':memory:'))
    return memory.get(store)
  }
  const dir = path.dirname(store.file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('Invalid IM state directory')
  const file = path.join(dir, 'expert-claims.sqlite')
  try {
    fs.closeSync(fs.openSync(file, 'wx', 0o600))
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const stat = fs.lstatSync(file)
  const exposed = process.platform !== 'win32' && (stat.mode & 0o077)
  if (!stat.isFile() || stat.nlink !== 1 || exposed) throw new Error('Invalid IM claim file')
  return new DatabaseSync(file, { timeout: 500 })
}

function transact(store, action) {
  const db = database(store)
  try {
    db.exec('BEGIN IMMEDIATE')
    db.exec(`CREATE TABLE IF NOT EXISTS claims (
      request TEXT NOT NULL, actor TEXT NOT NULL, run TEXT NOT NULL, token TEXT NOT NULL,
      status TEXT NOT NULL, summary TEXT NOT NULL, PRIMARY KEY (request, run)
    ) WITHOUT ROWID`)
    const result = action(db)
    db.exec('COMMIT')
    return result
  } finally {
    if (!(store instanceof MemoryStore)) db.close()
    else if (db.isTransaction) db.exec('ROLLBACK')
  }
}

// Called only after the IM runtime has verified this task's delegation grant.
// A restarted job may have a different DSH root, model, workspace or job ID.
export function claimExpert(store, task, id, prompt) {
  try {
    const { conversationKey, conversation, messageId } = task
    const { account } = task._expert
    const { kind, principal } = conversation
    if (!account || !conversationKey || !principal.id || !(messageId || task.id) ||
        (task.account && task.account !== account)) return { cached: blocked(id) }
    const trigger = messageId ? ['message', messageId] : ['job', task.id]
    const request = digest([account, conversationKey, kind, trigger])
    const actor = digest([principal.id, kind === 'private' && !!principal.isOwner])
    const key = expertRunKey(id, prompt)
    const token = randomUUID()
    const cached = transact(store, db => {
      const prior = db.prepare('SELECT actor, run, token, status, summary FROM claims WHERE request=?')
      let previous
      for (const { actor: sender, run, token, status, summary } of prior.iterate(request)) {
        const running = status === 'running'
        if (sender !== actor || (!running && (!terminal.has(status) || !summary.trim()))) return blocked(id)
        // An orphaned 'running' row never expires into success. Only a live
        // configured run in this same task can have a parallel general peer.
        const parallel = running && live.get(task)?.get(token) === store
        if (id === '@general' && !run.startsWith('@general:') && status !== 'completed' && !parallel) {
          return blocked(id, '本条消息的配置专家未确认完成，请先核实任务状态，不能改派通用子智能体。')
        }
        if (run === key) previous = running ? blocked(id, '此前的任务仍在运行或被中断，已避免重复执行。')
          : { id, status, summary }
      }
      if (previous) return previous
      db.prepare("INSERT INTO claims (request, actor, run, token, status, summary) VALUES (?,?,?,?,'running','')")
        .run(request, actor, key, token)
    })
    if (cached) return { cached }
    if (id !== '@general') {
      if (!live.has(task)) live.set(task, new Map())
      live.get(task).set(token, store)
    }
    return {
      finish(receipt) {
        live.get(task)?.delete(token)
        try {
          const { status } = receipt
          if (receipt.id !== id || !terminal.has(status) || !receipt.summary?.trim()) return blocked(id)
          const summary = redactTaskText(receipt.summary)
          const saved = summary.length > 2048 ? summary.slice(0, 2048) + '…（回执已截断）' : summary
          const updated = transact(store, db => db.prepare(`UPDATE claims SET status=?, summary=?
            WHERE request=? AND run=? AND token=? AND status='running'`).run(status, saved, request, key, token))
          return updated.changes === 1 ? { id, status, summary } : blocked(id)
        } catch {
          return blocked(id)
        }
      },
    }
  } catch {
    return { cached: blocked(id) }
  }
}
