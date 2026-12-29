import fs from 'node:fs'
import path from 'node:path'

const EMPTY = () => ({ conversations: {}, tasks: {}, seen: {} })

function clone(value) {
  if (value == null) return value
  return JSON.parse(JSON.stringify(value, (key, item) => key.startsWith('_') ? undefined : item))
}

function applyCategories(tasks, categories) {
  for (const [id, category] of categories) {
    if (tasks[id]) tasks[id].category = category
  }
}

export class MemoryStore {
  constructor(data = EMPTY()) {
    this.data = clone(data)
  }

  getConversation(key) {
    return clone(this.data.conversations[key] || null)
  }

  setConversation(key, value) {
    this.data.conversations[key] = clone(value)
  }

  removeConversation(key) {
    delete this.data.conversations[key]
  }

  getTask(id) {
    return clone(this.data.tasks[id] || null)
  }

  // Publish a handoff or its completion in the same snapshot as the job.
  setTask(id, value, binding) {
    this.data.tasks[id] = clone(value)
    if (binding) this.data.conversations[binding.key] = clone(binding)
  }

  setTaskCategories(categories) {
    applyCategories(this.data.tasks, categories)
  }

  listTasks(filter = {}) {
    return Object.values(this.data.tasks)
      .filter(task => !filter.conversationKey || task.conversationKey === filter.conversationKey)
      .filter(task => !filter.status || task.status === filter.status)
      .filter(task => !filter.runtimeType || task.runtimeType === filter.runtimeType)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .map(clone)
  }

  markSeen(key, messageId) {
    if (!messageId) return false
    const keyed = `${key}\u0000${messageId}`
    if (this.data.seen[keyed]) return true
    this.data.seen[keyed] = Date.now()
    const ids = Object.keys(this.data.seen)
    for (const id of ids.slice(0, Math.max(0, ids.length - 2000))) {
      delete this.data.seen[id]
    }
    return false
  }
}

export class FileStore {
  constructor(file) {
    this.file = file
    this.data = EMPTY()
    this._load()
  }

  _load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') this.data = { ...EMPTY(), ...parsed }
    } catch {
      this.data = EMPTY()
    }
  }

  _flush() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2))
    try { fs.chmodSync(tmp, 0o600) } catch {}
    fs.renameSync(tmp, this.file)
  }

  getConversation(key) { return clone(this.data.conversations[key] || null) }
  setConversation(key, value) { this.data.conversations[key] = clone(value); this._flush() }
  removeConversation(key) { delete this.data.conversations[key]; this._flush() }
  getTask(id) { return clone(this.data.tasks[id] || null) }
  setTask(id, value, binding) {
    MemoryStore.prototype.setTask.call(this, id, value, binding)
    this._flush()
  }

  setTaskCategories(categories) {
    applyCategories(this.data.tasks, categories)
    this._flush()
  }

  listTasks(filter = {}) {
    return MemoryStore.prototype.listTasks.call({ data: this.data }, filter)
  }

  markSeen(key, messageId) {
    const result = MemoryStore.prototype.markSeen.call({
      data: this.data,
    }, key, messageId)
    if (result !== true) this._flush()
    return result
  }
}
