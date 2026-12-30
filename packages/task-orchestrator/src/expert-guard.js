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

// DSH restrict() only masks inherited tools. Plugins can also register tools
// directly on a child after agent/created. Filter the live declarations in
// this child's scope and keep the execution guard as the authority.
function restrictChildTools(agent, names) {
  const { tools } = agent.ctx
  tools.restrict({ allow: [...names] })
  if (!tools.setRoot) return
  let source
  tools.setRoot({
    include(registry) {
      source = registry
      return () => { source = undefined }
    },
    register() { throw new Error('不能向受托子智能体直接添加工具') },
    get(name, scope) { return names.has(name) ? source?.get(name, scope) : undefined },
    getAll(scope) { return source?.getAll(scope).filter(tool => names.has(tool.name)) ?? [] },
  })
  agent.ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const result = await next()
    if (context.agent !== agent) return result
    return { ...result, sections:result.sections.filter(s => s.name !== 'computer-use:dsh-cua') }
  })
}

export function protectExpert(agent, run) {
  const { task, parent, allowed } = run
  const tools = agent.ctx.tools
  const live = agent.session.header.parentSession === parent.id && agent.session.header.origin === 'subagent'
  const allow = new Set(tools.getAll(agent).map(t => t.name).filter(n => allowed.has(n)))
  tools.guard(exec => {
    if (!live || run.signal.aborted || !allow.has(exec.name) || !run.authorized()) return '专家没有该工具的使用权限。'
    if (run.dynamic && (exec.host || !parent.ctx.tools.getAll(parent).some(t => t.name === exec.name))) {
      return '通用子智能体只能使用当前主会话可用的本地文件工具。'
    }
    if (exec.arguments?.sandbox_permissions) return '专家不可申请扩大权限。'
    if (fileTools.includes(exec.name)) {
      try {
        const cwd = agent.ctx.get?.('workingDirectory')?.get(agent.session)
        if (cwd && fs.realpathSync(cwd) !== fs.realpathSync(task.workspace)) return '子智能体工作目录已变更。'
        const files = paths(exec.name, exec.arguments || {})
        if (!files.length || !files.every(file => inside(task.workspace, file))) return '只能操作当前会话工作区内的文件。'
      } catch { return '无法核实文件归属。' }
    }
    if (!readTools.includes(exec.name)) run.dirty = true
  })
  restrictChildTools(agent, allow)
}
