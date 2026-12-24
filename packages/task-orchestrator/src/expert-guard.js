import fs from 'node:fs'
import path from 'node:path'
import { fileTools, readTools } from './experts.js'

// Check existing ancestors too, including the first link above a new file.
function inside(base, raw) {
  if (typeof raw !== 'string' || !raw || /[\0$~]/.test(raw)) return false
  const rel = path.relative(base, path.resolve(base, raw))
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return false
  let dir = base
  for (const part of rel.split(path.sep)) {
    if (part === '.im-bot-root') return false
    dir = path.join(dir, part)
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) return false
  }
  return true
}

function paths(name, args) {
  if (name === 'apply_patch') {
    return String(args.input ?? args.patch ?? '').split('\n')
      .map(line => /^\*\*\* (?:Add File|Delete File|Update File|Move to): (.+)$/.exec(line.trim())?.[1])
      .filter(Boolean)
  }
  if (name === 'grep' || name === 'glob') {
    if (name === 'glob' && /(^|[\\/])\.\.([\\/]|$)|^[\\/~]|^\w:/.test(args.pattern || '')) return []
    return [args.path || '.']
  }
  return [args.file_path ?? args.path]
}

export function protectExpert(agent, run) {
  const { task, parent, allowed } = run
  const tools = agent.ctx.tools
  const live = agent.session.header.parentSession === parent.id && agent.session.header.origin === 'subagent'
  const allow = tools.getAll(agent).map(t => t.name).filter(n => allowed.has(n))
  tools.guard(exec => {
    if (!live || run.signal.aborted || !allowed.has(exec.name) || !run.authorized()) return '专家没有该工具的使用权限。'
    if (exec.arguments?.sandbox_permissions) return '专家不可申请扩大权限。'
    if (fileTools.includes(exec.name)) {
      try {
        const files = paths(exec.name, exec.arguments || {})
        if (!files.length || !files.every(file => inside(task.workspace, file))) return '只能操作当前会话工作区内的文件。'
      } catch { return '无法核实文件归属。' }
    }
    if (!readTools.includes(exec.name)) run.dirty = true
  })
  tools.restrict({ allow })
}
