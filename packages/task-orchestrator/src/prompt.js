import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { FINAL_ANSWER_SECTION } from './final-answer.js'
import { BRANCH_SECTION } from './branch-prompt.js'
import { SCHEDULE_CLI_SECTION } from './scheduled.js'

const NOTES = {
  owner: 'Owner 私聊。可按管理员要求维护机器人和其他会话，破坏性操作前先确认。',
  other: '普通私聊。仅在本人的会话工作目录内读写文件。',
  group: '群聊。仅在本群的会话工作目录内读写文件，回复内容应适合全群查看。',
}
const CONTEXT = '## 当前 IM 会话\n{{mode_note}}\n工作目录为 {{cwd}}。本会话的长期规则保存在 personal_prompt.md，修改后下一条新消息生效。'
const DEFAULT = '你是 {{bot_name}} 助手。当前会话为 {{kind}} {{group_name}}（{{chat_id}}）。当前时间为 {{now}}。'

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

function readLocal(root, workspace, mode, name) {
  if (!root || !workspace) return ''
  const relative = path.relative(root, workspace)
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    // Only an explicitly assigned Owner workspace may be external.
    return mode === 'owner' ? readTemplate(workspace, name) : ''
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
export function preparePrompt({ responseRoot, workspace, conversation, channel, taskOnly = false }) {
  const group = conversation.kind === 'group'
  const mode = group ? 'group' : isOwnerChat(channel, conversation) ? 'owner' : 'other'
  const template = readTemplate(responseRoot, group ? 'group/system_prompt.md' : 'user/system_prompt.md')
    || readTemplate(responseRoot, 'system_prompt.md')
    || readLocal(responseRoot, workspace, mode, 'system_prompt.md') || DEFAULT
  const personal = readLocal(responseRoot, workspace, mode, 'personal_prompt.md')
  const ownerGuide = mode === 'owner' && !taskOnly && responseRoot
    ? '私聊公共模板位于 ' + path.join(responseRoot, 'user/system_prompt.md')
      + '，群聊公共模板位于 ' + path.join(responseRoot, 'group/system_prompt.md')
      + '。只修改单个会话时，编辑对应会话工作目录内的 personal_prompt.md。'
    : ''
  const source = [template, personal && '## 本会话专属指令（personal_prompt.md）\n' + personal, CONTEXT, ownerGuide]
    .filter(Boolean).join('\n\n')
  const hash = createHash('sha256').update(JSON.stringify([
    source, mode, NOTES[mode], responseRoot, workspace, BRANCH_SECTION, SCHEDULE_CLI_SECTION, FINAL_ANSWER_SECTION,
  ])).digest('hex')
  const { conversationTitle, senderName } = promptMetadata(conversation)
  const values = {
    project_root: responseRoot, 项目根目录: responseRoot,
    workspace, 工作区: workspace, cwd: workspace, 工作目录: workspace,
    mode, 模式: mode, mode_note: NOTES[mode], kind: group ? 'group' : 'private',
    open_id: conversation.principal?.id || '', sender_name: senderName,
    chat_id: conversation.conversationId, group_id: group ? conversation.conversationId : '',
    group_name: group ? conversationTitle : '', bot_name: label(channel.botName || channel.id),
    owner_contact: label(channel.ownerContact || 'owner'),
  }
  return {
    hash,
    render(sessionId = '', now = new Date()) {
      const date = new Intl.DateTimeFormat('sv-SE').format(now)
      const time = now.toLocaleTimeString('en-GB', {
        hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short', hourCycle: 'h23',
      })
      const vars = { ...values, session_id: sessionId, date, now: date + ' ' + time }
      return source.replace(/\{\{\s*([^{}]+?)\s*\}\}/gu, (match, key) =>
        Object.hasOwn(vars, key) && vars[key] != null ? vars[key] : match)
    },
  }
}
