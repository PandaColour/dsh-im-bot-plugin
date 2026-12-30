import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function safeSegment(value) {
  const segment = String(value ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120)
  if (!segment || segment === '.' || segment === '..') throw new Error('Invalid IM workspace identity')
  return segment
}

export class WorkspaceManager {
  constructor({ root } = {}) {
    if (!root) throw new Error('workspace.root is required')
    this.root = path.resolve(root)
  }

  async ensure(conversation, durationStats) {
    const target = this.resolve(conversation)
    const existed = await exists(target)
    await fs.mkdir(target, { recursive: true })
    await copyScheduleCli(target)
    await fs.mkdir(path.join(this.root, 'base-env'), { recursive: true }).catch(() => {})
    await fs.writeFile(path.join(target, '.im-bot-root'), this.root, { flag: 'w' }).catch(() => {})
    if (!existed && !conversation.principal?.isOwner) await copyBaseEnv(this.root, target)
    durationStats?.refresh({ conversation, conversationKey: conversation.key, workspace: target })
    return target
  }

  resolve(conversation) {
    return path.join(
      this.root,
      safeSegment(conversation.channelId),
      safeSegment(conversation.conversationId),
    )
  }

  // Group removal never deletes a private workspace, even with a root marker.
  async remove(conversation) {
    if (conversation.kind !== 'group') return { removed: false, reason: 'not_group' }
    const target = this.resolve(conversation)
    if (!isInside(this.root, target)) return { removed: false, reason: 'outside_root', path: target }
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

async function copyScheduleCli(target) {
  try {
    const source = fileURLToPath(new URL('../bin/schedule_cli.js', import.meta.url))
    await fs.copyFile(source, path.join(target, '.im_schedule_cli.js'))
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
