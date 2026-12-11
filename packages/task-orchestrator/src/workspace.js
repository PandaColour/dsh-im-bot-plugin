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

  async ensure(conversation) {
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
}

async function exists(target) {
  try { await fs.access(target); return true } catch { return false }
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
