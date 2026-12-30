import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { workerPatch } from './model-patch.js'

// The root comes from the bot's WorkspaceManager, never from a workspace marker.
function chatDirectory(responseRoot, conversationId, create) {
  if (!responseRoot || typeof conversationId !== 'string' || !conversationId || conversationId === '.' || conversationId === '..') {
    throw new Error('Headless prompts require a bot root and chat ID')
  }
  let dir = path.resolve(responseRoot)
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const segment of ['state', 'prompts', encodeURIComponent(conversationId)]) {
    dir = path.join(dir, segment)
    if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (!stat && !create) return null
    if (!stat?.isDirectory()) throw new Error('Invalid IM prompt directory')
  }
  return dir
}

// SQLite releases the lock on process exit. Never block Web's event loop
// waiting for another worker to finish reading its startup files.
async function lockStartup(dir) {
  const file = path.join(dir, '.startup.lock')
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Invalid IM startup lock')
  const db = new DatabaseSync(file, { timeout: 0 })
  const deadline = Date.now() + 60000
  const SQLITE_BUSY = 5
  for (;;) {
    try {
      db.exec('BEGIN IMMEDIATE')
      return () => db.close()
    } catch (error) {
      if (error.errcode !== SQLITE_BUSY || Date.now() >= deadline) {
        db.close()
        throw error
      }
      await delay(25)
    }
  }
}

function replace(file, text) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch (error) {
    if (error.code !== 'EEXIST') fs.rmSync(tmp, { force: true })
    throw error
  }
}

export async function prepareWorker({ cwd, responseRoot, conversationId, profile, selection, systemPrompt, monitor }) {
  if (typeof systemPrompt !== 'string' || !systemPrompt.trim()) throw new Error('IM worker requires a system prompt')
  const dir = chatDirectory(responseRoot, conversationId, true)
  const patch = path.join(dir, 'worker.patch.yml')
  const unlock = await lockStartup(dir)
  try {
    // The bot may have left a group while this task waited in the queue.
    if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error('IM workspace removed')
    const rows = selection ? workerPatch(profile, selection) : []
    const file = path.join(dir, 'prompt.md')
    replace(file, systemPrompt)
    rows.push({ insert: [{
      id: 'im-task-prompt', name: new URL('./headless-prompt.js', import.meta.url).href, config: { file, ...(monitor ? {selection} : {}) },
    }] })
    replace(patch, JSON.stringify(rows))
    return {
      patch,
      release() {
        // Provider adapters may contain credentials. Persist only the public
        // model selection and prompt plugin once the child has its copy.
        try {
          const retained = rows.filter(row => row.insert || row.id === 'agent-default-model')
          if (retained.length !== rows.length) replace(patch, JSON.stringify(retained))
        } catch (error) {
          fs.rmSync(patch, { force: true })
          console.warn('[dsh-im] removed worker patch after cleanup error', error.code)
        } finally {
          unlock()
        }
      },
    }
  } catch (error) {
    unlock()
    throw error
  }
}

export async function clearWorkerState(responseRoot, conversationId) {
  const dir = chatDirectory(responseRoot, conversationId, false)
  if (!dir) return
  const unlock = await lockStartup(dir)
  try {
    for (const name of ['prompt.md', 'worker.patch.yml']) fs.rmSync(path.join(dir, name), { force: true })
  } finally {
    unlock()
  }
}
