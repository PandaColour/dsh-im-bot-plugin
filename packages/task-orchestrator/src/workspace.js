import fs from 'node:fs/promises'
import path from 'node:path'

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
    await fs.mkdir(target, { recursive: true })
    if (target !== this.root) {
      await fs.writeFile(path.join(target, '.im-bot-root'), this.root, { flag: 'w' }).catch(() => {})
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
