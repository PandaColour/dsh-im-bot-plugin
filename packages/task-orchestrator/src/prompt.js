import fs from 'node:fs'
import path from 'node:path'
import { FINAL_ANSWER_SECTION } from './final-answer.js'

export function readResponseTemplate(context) {
  const cwd = context?.agent?.session?.meta?.cwd || context?.agent?.session?.cwd || ''
  if (!cwd) return ''
  try {
    const root = fs.readFileSync(path.join(cwd, '.im-bot-root'), 'utf8').trim()
    const template = path.join(root || cwd, 'system_prompt.md')
    return fs.readFileSync(template, 'utf8')
  } catch {
    try { return fs.readFileSync(path.join(cwd, 'system_prompt.md'), 'utf8') } catch { return '' }
  }
}

export function installImPrompt(agentCtx) {
  if (!agentCtx?.systemPrompt?.section) return
  agentCtx.systemPrompt.section({
    name: 'im-bot:response-template',
    order: 1200,
    interpolate: false,
    text: context => readResponseTemplate(context),
  })
  agentCtx.systemPrompt.section({
    name: 'im-bot:final-answer-format',
    order: 1500,
    interpolate: false,
    text: FINAL_ANSWER_SECTION,
  })
}
