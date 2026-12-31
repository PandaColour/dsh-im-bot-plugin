import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { FINAL_ANSWER_SECTION } from './final-answer.js'
import { BRANCH_SECTION } from './branch-prompt.js'
import { SCHEDULE_CLI_SECTION } from './scheduled.js'

const NOTES = {
  owner: 'Owner 私聊。按明确授权维护本机器人、项目和其他会话，破坏性操作前先向 Owner 确认。',
  other: '普通私聊。仅可访问本人的会话工作目录。',
  group: '群聊。仅可访问本群的会话工作目录。Owner 在群内发言也按群聊权限处理，回复和附件应适合全群查看。',
}
const OWNER_BOUNDARY = '按 Owner 的明确请求查阅本机器人配置、运行状态、日志或其他会话，仅访问本次任务必需的信息。'
const ISOLATED_BOUNDARY = '文件访问仅限本会话工作目录，只使用本会话的配置和凭据。不得访问其他用户、其他群、Owner 的目录及机器人配置、公共模板、运行状态、日志和锁文件。需要其他会话的数据时，请对方将必要资料提供到本会话。'
const PRIVACY = '回复和交付文件只包含必要信息，对密钥、token、密码和其他会话的私人信息做脱敏处理。'
const DEFAULT = '你是 {{bot_name}} 助手。当前会话为 {{kind}} {{group_name}}（{{chat_id}}）。当前时间为 {{now}}。'

function modeNote(mode, permissionMode) {
  const role = NOTES[mode]
  if (permissionMode === 'read-only') return role + '当前为只读模式，涉及写入时仅提供操作建议。'
  if (permissionMode === 'workspace-write') {
    return role + '当前为工作区写入模式。' + (mode === 'owner'
      ? '写入范围以 DSH 授权的工作区为限。' : '仅可写入本会话工作目录。')
  }
  if (permissionMode === 'danger-full-access') {
    return role + (mode === 'owner' ? '只按 Owner 明确授权的范围写入。' : '仅可写入本会话工作目录。')
  }
  return role + '写入须符合当前 DSH 权限，只读时仅提供操作建议。'
}

export function isOwnerChat(channel, conversation) {
  return conversation.kind === 'private' && !!conversation.principal?.isOwner
    && !!channel.owners?.has(conversation.principal.id)
}

// Only the configured root and this binding's directory are trusted. In
// particular, never use a writable .im-bot-root as a pointer to a template.
function readTemplate(root, relative) {
  if (!root) return ''
  const file = path.join(root, relative)
  let fd
  try {
    if (fs.realpathSync(file) !== path.join(fs.realpathSync(root), relative)) return ''
    if (!fs.lstatSync(file).isFile()) return ''
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    if (!fs.fstatSync(fd).isFile()) return ''
    return fs.readFileSync(fd, 'utf8').trim()
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return ''
    throw error
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

function readLocal(root, workspace, name) {
  if (!root || !workspace) return ''
  const relative = path.relative(root, workspace)
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    return ''
  }
  return readTemplate(root, path.join(relative, name))
}

function label(value) {
  return String(value ?? '').replace(/[\r\n\t]/g, ' ').slice(0, 128)
}

export function promptMetadata({ metadata = {} }) {
  return { conversationTitle: label(metadata.conversationTitle), senderName: label(metadata.senderName) }
}

// The source is frozen for one task (including its continuations and fork).
// Never use the rendered timestamp, group title or current speaker as a cache key.
export function preparePrompt({ responseRoot, workspace, conversation, channel, taskOnly = false, permissionMode }) {
  const group = conversation.kind === 'group'
  const mode = group ? 'group' : isOwnerChat(channel, conversation) ? 'owner' : 'other'
  const template = readTemplate(responseRoot, group ? 'group/system_prompt.md' : 'user/system_prompt.md') || DEFAULT
  const personal = readLocal(responseRoot, workspace, 'personal_prompt.md')
  const boundary = (mode === 'owner' ? OWNER_BOUNDARY : ISOLATED_BOUNDARY) + PRIVACY
  const context = [
    '## 当前 IM 会话',
    !/\{\{\s*mode_note\s*\}\}/u.test(template) && '{{mode_note}}',
    '工作目录为 {{cwd}}。本会话的长期规则保存在 personal_prompt.md，修改后下一条新消息生效。',
    !/\{\{\s*data_boundary\s*\}\}/u.test(template) && '## 数据边界\n{{data_boundary}}',
  ].filter(Boolean).join('\n')
  const ownerGuide = mode === 'owner' && !taskOnly && responseRoot
    ? '私聊公共模板位于 ' + path.join(responseRoot, 'user/system_prompt.md')
      + '，群聊公共模板位于 ' + path.join(responseRoot, 'group/system_prompt.md')
      + '。单个会话的规则位于对应会话工作目录内的 personal_prompt.md。'
    : ''
  const source = [template, personal && '## 本会话专属指令（personal_prompt.md）\n' + personal, context, ownerGuide]
    .filter(Boolean).join('\n\n')
  const hash = createHash('sha256').update(JSON.stringify([
    source, mode, NOTES[mode], boundary, responseRoot, workspace, BRANCH_SECTION, SCHEDULE_CLI_SECTION, FINAL_ANSWER_SECTION,
  ])).digest('hex')
  const { conversationTitle, senderName } = promptMetadata(conversation)
  const values = {
    project_root: responseRoot, 项目根目录: responseRoot,
    workspace, 工作区: workspace, cwd: workspace, 工作目录: workspace,
    mode, 模式: mode, data_boundary: boundary, kind: group ? 'group' : 'private',
    open_id: conversation.principal?.id || '', sender_name: senderName,
    chat_id: conversation.conversationId, group_id: group ? conversation.conversationId : '',
    group_name: group ? conversationTitle : '', bot_name: label(channel.botName || channel.id),
    owner_contact: label(channel.ownerContact || 'owner'),
  }
  return {
    hash,
    render(sessionId = '', now = new Date(), livePermission = permissionMode) {
      const date = new Intl.DateTimeFormat('sv-SE').format(now)
      const time = now.toLocaleTimeString('en-GB', {
        hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short', hourCycle: 'h23',
      })
      const vars = { ...values, mode_note: modeNote(mode, livePermission), session_id: sessionId, date, now: date + ' ' + time }
      return source.replace(/\{\{\s*([^{}]+?)\s*\}\}/gu, (match, key) =>
        Object.hasOwn(vars, key) && vars[key] != null ? vars[key] : match)
    },
  }
}
