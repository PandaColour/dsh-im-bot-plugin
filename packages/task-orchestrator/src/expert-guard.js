import fs from 'node:fs'
import { digest } from './model-routes.js'
import path from 'node:path'
import { fileTools, readTools } from './experts.js'

export const generalTools = Object.freeze(['read', 'read_image'])

const privateNames = new Set([
  'skills', 'skill.md', 'subagents', 'dsh-home', 'lark-home', 'lark-cli-home', 'base-env', 'state',
  'personal_prompt.md', 'system_prompt.md', 'scheduled.json', 'orchestrator.json', 'models.json',
  'main-agents.json', 'session-policy.json',
])
const configFile = /^(?:bot(?:-[\w-]+)?|config|settings|state|subagents|worker\.patch|cordis\.patch)\.(?:ya?ml|json|toml|xml)$/
const secretFile = /^(?:credentials?|secrets?|id_(?:rsa|ecdsa|ed25519|dsa))(?:[._-].*)?$|\.(?:key|pem|p12|pfx|jks|keystore|sqlite3?(?:-journal|-wal|-shm)?)$/

function insideRelative(relative) {
  return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

function ordinaryFile(base, workspace, args) {
  const file = args?.file_path
  if (typeof file !== 'string' || !file || file !== file.trim() || /[\0$~]/.test(file) ||
      file.split(/[\\/]/).includes('..') || (path.sep === '/' && file.includes('\\')) ||
      args.path !== undefined || args.cwd || args.workdir || args.host) return false
  // The bound workspace itself may have a platform alias (/var on macOS).
  // Resolve that alias only, then reject links within the workspace.
  const resolved = path.resolve(workspace, file)
  const local = path.relative(workspace, resolved)
  const target = insideRelative(local) ? path.resolve(base, local) : resolved
  const relative = path.relative(base, target)
  if (!insideRelative(relative)) return false
  let current = base, stat
  for (const part of relative.split(path.sep)) {
    const name = part.toLowerCase()
    if (name.startsWith('.') || name.includes(':') || /[ .]$/.test(name) ||
        privateNames.has(name) || configFile.test(name) || secretFile.test(name)) return false
    current = path.join(current, part)
    stat = fs.lstatSync(current)
    if (stat.isSymbolicLink()) return false
  }
  return stat.isFile() && stat.nlink === 1 && fs.realpathSync(target) === target
}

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
  const allow = new Set(tools.getAll(agent).map(t => t.name)
    .filter(n => allowed.has(n) && (!run.dynamic || generalTools.includes(n))))
  let base
  if (run.dynamic) {
    try {
      if (fs.lstatSync(task.workspace).isDirectory()) base = fs.realpathSync(task.workspace)
    } catch { /* Unverifiable workspace. */ }
    if (!base) allow.clear()
  }
  tools.guard(exec => {
    if (!live || run.signal.aborted || !allow.has(exec.name) || !run.authorized()) return '专家没有该工具的使用权限。'
    if (run.dynamic && (exec.host || !parent.ctx.tools.getAll(parent).some(t => t.name === exec.name))) {
      return '通用子智能体只能使用当前主会话可用的本地文件工具。'
    }
    if (exec.arguments?.sandbox_permissions) return '专家不可申请扩大权限。'
    if (fileTools.includes(exec.name)) {
      try {
        const cwd = agent.ctx.get?.('workingDirectory')?.get(agent.session)
        if (run.dynamic) {
          const current = cwd ?? agent.session.header.cwd ?? task.workspace
          if (!base || fs.realpathSync(current) !== base || fs.realpathSync(task.workspace) !== base ||
              !ordinaryFile(base, task.workspace, exec.arguments)) {
            return '通用子智能体只允许读取当前会话工作区内的非敏感普通文件。'
          }
          return
        }
        if (cwd && fs.realpathSync(cwd) !== fs.realpathSync(task.workspace)) return '子智能体工作目录已变更。'
        const files = paths(exec.name, exec.arguments || {})
        if (!files.length || !files.every(file => inside(task.workspace, file))) return '只能操作当前会话工作区内的文件。'
        if (!readTools.includes(exec.name)) {
          const targets = files.map(file => path.relative(task.workspace, path.resolve(task.workspace, file)))
          const args = Object.entries(exec.arguments).filter(([key]) => !['file_path','path'].includes(key))
            .sort(([a],[b]) => a.localeCompare(b))
          const key = digest([exec.name, targets, args])
          if (run.recovering && run.mutations.has(key)) return '已阻止重复写入，请核对原工具回执和文件现状。'
          run.mutations.add(key)
        }
      } catch { return '无法核实文件归属。' }
    } else if (!readTools.includes(exec.name)) run.uncertain = true
  })
  restrictChildTools(agent, allow)
}
