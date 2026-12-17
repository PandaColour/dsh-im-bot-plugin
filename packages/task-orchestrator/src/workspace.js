import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function safeSegment(value, fallback = 'unknown') {
  const text = String(value ?? '').trim()
  if (!text) return fallback
  const safe = text.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120)
  return safe || fallback
}

export class WorkspaceManager {
  constructor({ root, mode = 'per_conversation', ownerPaths = {} } = {}) {
    if (!root) throw new Error('workspace.root is required')
    this.root = path.resolve(root)
    this.mode = mode
    this.ownerPaths = { ...ownerPaths }
  }

  async ensure(conversation, durationStats) {
    const target = this.resolve(conversation)
    const existed = await exists(target)
    await fs.mkdir(target, { recursive: true })
    await copyScheduleCli(target)
    await fs.mkdir(path.join(this.root, 'base-env'), { recursive: true }).catch(() => {})
    if (target !== this.root) {
      await fs.writeFile(path.join(target, '.im-bot-root'), this.root, { flag: 'w' }).catch(() => {})
      if (!existed && !conversation?.principal?.isOwner) {
        await copyBaseEnv(this.root, target)
      }
    }
    durationStats?.refresh({ conversation, conversationKey: conversation.key, workspace: target })
    return target
  }

  resolve(conversation) {
    const owner = conversation?.principal?.isOwner
    const principalId = conversation?.principal?.id || 'anonymous'
    if (owner && this.ownerPaths[principalId]) {
      return path.resolve(this.ownerPaths[principalId])
    }
    if (owner && this.ownerPaths.default) {
      return path.resolve(this.ownerPaths.default)
    }
    if (this.mode === 'shared') return this.root
    if (this.mode === 'per_principal') {
      return path.join(this.root, safeSegment(conversation.channelId), 'principal', safeSegment(principalId))
    }
    return path.join(
      this.root,
      safeSegment(conversation.channelId),
      safeSegment(conversation.conversationId),
    )
  }

  /**
   * Remove a conversation workspace after its group is gone. Destructive, so
   * only a real per-conversation directory below this manager's root, recorded
   * as belonging to this root, and outside every owner path is eligible.
   */
  async remove(conversation) {
    if (this.mode !== 'per_conversation') return { removed: false, reason: 'mode' }
    const target = this.resolve(conversation)
    if (!isInside(this.root, target)) return { removed: false, reason: 'outside_root', path: target }
    for (const value of Object.values(this.ownerPaths)) {
      const ownerPath = path.resolve(value)
      if (overlaps(ownerPath, target)) return { removed: false, reason: 'owner_path', path: target }
    }
    try {
      const stat = await fs.lstat(target)
      if (!stat.isDirectory()) return { removed: false, reason: 'not_directory', path: target }
    } catch {
      return { removed: false, reason: 'missing', path: target }
    }
    let recorded = ''
    try {
      recorded = (await fs.readFile(path.join(target, '.im-bot-root'), 'utf8')).trim()
    } catch {
      return { removed: false, reason: 'no_marker', path: target }
    }
    if (path.resolve(recorded) !== this.root) return { removed: false, reason: 'marker_mismatch', path: target }
    await fs.rm(target, { recursive: true, force: true })
    return { removed: true, path: target }
  }
}

async function exists(target) {
  try { await fs.access(target); return true } catch { return false }
}

function isInside(parent, child) {
  const relative = path.relative(parent, child)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

function overlaps(left, right) {
  const relative = path.relative(left, right)
  if (relative === '') return true
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

async function copyScheduleCli(target) {
  try {
    const source = fileURLToPath(new URL('../bin/schedule_cli.js', import.meta.url))
    await fs.copyFile(source, path.join(target, '.lark_schedule_cli.js'))
  } catch {}
}

async function copyBaseEnv(root, target) {
  const source = path.join(root, 'base-env')
  let entries
  try { entries = await fs.readdir(source, { withFileTypes: true }) } catch { return }
  for (const entry of entries) {
    await fs.cp(path.join(source, entry.name), path.join(target, entry.name), {
      recursive: true,
      force: false,
      errorOnExist: false,
      dereference: false,
    }).catch(() => {})
  }
}
