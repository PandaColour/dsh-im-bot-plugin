import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const PATH_TOOLS = new Set(['read', 'read_image', 'write', 'edit', 'str_replace_editor'])
const TEXT_TOOLS = new Set(['run_code', 'terminal_send'])

function expand(raw, base) {
  let value = String(raw ?? '').trim()
  if (!value) return ''
  value = value.replace(/^~(?=$|[\\/])/, os.homedir())
  value = value.replace(/\$(\w+)|\$\{([^}]+)\}/g, (_m, a, b) => process.env[a || b] ?? '')
  if (!path.isAbsolute(value)) value = path.join(base, value)
  return path.normalize(value)
}

function fold(value) {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

function under(child, parent) {
  const c = fold(path.resolve(child))
  const p = fold(path.resolve(parent))
  return c === p || c.startsWith(`${p}${path.sep}`)
}

function realish(value) {
  try {
    if (fs.existsSync(value)) return fs.realpathSync(value)
    return path.join(fs.realpathSync(path.dirname(value)), path.basename(value))
  } catch { return path.resolve(value) }
}

function looksPath(value) {
  if (!value || typeof value !== 'string') return false
  if (value.startsWith('~/') || value.startsWith('./') || value.startsWith('../')) return true
  return value.includes('/') || value.includes('\\')
}

function makePolicy(hub, exec) {
  const session = exec?.agent?.session
  const cwd = session?.header?.cwd || session?.meta?.cwd || session?.cwd
  if (!cwd) return null
  let root = ''
  try { root = fs.readFileSync(path.join(cwd, '.im-bot-root'), 'utf8').trim() } catch { return null }
  if (!root) return null
  const conversation = hub.conversationForSession(exec?.agent?.id)
  if (!conversation) return null
  if (conversation.kind !== 'group' && conversation.principal?.isOwner) return null
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return {
    cwd: realish(cwd),
    root: realish(root),
    dshHome: realish(dshHome),
    chatId: conversation?.conversationId || '',
  }
}

function protectedRoots(policy) {
  return [
    policy.root,
    path.join(policy.dshHome, 'im-bot'),
    path.join(policy.dshHome, 'profiles'),
    path.join(policy.dshHome, 'state'),
    path.join(policy.dshHome, 'logs'),
    path.join(policy.dshHome, 'locks'),
    path.join(os.homedir(), '.lark-cli'),
  ].map(realish)
}

function deny(what, reason = '属于其他会话或受保护目录') {
  return { kind: 'deny', reason: `读取被拒绝：${what || '该路径'} ${reason}。只能访问本会话工作目录。` }
}

function checkPath(raw, policy) {
  if (!raw || typeof raw !== 'string') return null
  const target = realish(expand(raw, policy.cwd))
  if (under(target, policy.cwd)) return null
  for (const root of protectedRoots(policy)) {
    if (under(target, root)) return deny(raw)
  }
  // project-level sensitive files by basename
  const base = path.basename(target)
  if (base === 'bot.yaml') return deny(raw)
  if (target.includes(`${path.sep}lark-im-resources${path.sep}`)) return deny(raw)
  if (target.includes(`${path.sep}base-source${path.sep}`)) return deny(raw)
  if (target.includes(`${path.sep}tmp${path.sep}`) && under(target, policy.root)) return deny(raw)
  return null
}

function checkText(text, policy) {
  const value = String(text || '').slice(0, 20000)
  const tokens = value.match(/(?:[^\s"'`;|&()]+)+/g) || []
  for (let token of tokens) {
    if (token.startsWith('--') && token.includes('=')) token = token.slice(token.indexOf('=') + 1)
    else if (token.includes('=') && !token.startsWith('/')) token = token.slice(token.indexOf('=') + 1)
    if (!looksPath(token)) continue
    const hit = checkPath(token, policy)
    if (hit) return hit
  }
  return null
}

function checkLarkCli(command, policy) {
  if (!command || !/lark-cli|\blark\b/.test(command)) return null
  const match = command.match(/--chat[-_]id(?:=|\s+)([^\s"']+)/)
  if (match && policy.chatId && match[1] !== policy.chatId) {
    return deny(`chat-id=${match[1]}`, '不是本会话')
  }
  if (/\+\s*chat-list|\+\s*chat-members|\bim\s+chats\b/.test(command)) {
    return deny('跨会话列群/列成员')
  }
  return null
}

export function judgeTool(exec, hub) {
  try {
    const policy = makePolicy(hub, exec)
    if (!policy) return null
    const name = String(exec?.name || '')
    const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
    if (PATH_TOOLS.has(name)) return checkPath(args.file_path || args.path, policy)
    if (name === 'glob' || name === 'grep') {
      const hit = checkPath(args.path, policy)
      if (hit) return hit
      return looksPath(String(args.pattern || '')) ? checkPath(String(args.pattern), policy) : null
    }
    if (name === 'bash') {
      const wd = args.workdir ? checkPath(args.workdir, policy) : null
      if (wd) return wd
      const hit = checkText(args.command, policy)
      return hit || checkLarkCli(String(args.command || ''), policy)
    }
    if (name === 'apply_patch') {
      return checkText(args.input || args.patch || '', policy)
    }
    if (TEXT_TOOLS.has(name)) return checkText(args.code || args.source || args.text || '', policy)
    if (name === 'terminal_open') return checkPath(args.cwd, policy)
    return null
  } catch { return null }
}

export function installReadGuard(ctx, hub) {
  ctx.on('tools/pre-execute', async (exec, next) => {
    const verdict = judgeTool(exec, hub)
    if (verdict) return verdict
    return next()
  })
}
