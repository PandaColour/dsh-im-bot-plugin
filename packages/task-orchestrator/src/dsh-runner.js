import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { workerPatch } from './model-patch.js'
import { FINAL_ANSWER_SECTION } from './final-answer.js'
import { SCHEDULE_CLI_SECTION } from './scheduled.js'

export function readSystemPrompt(cwd) {
  try {
    const root = fs.readFileSync(path.join(cwd, '.im-bot-root'), 'utf8').trim()
    const file = path.join(root || cwd, 'system_prompt.md')
    return `${fs.readFileSync(file, 'utf8')}\n\n${FINAL_ANSWER_SECTION}\n\n${SCHEDULE_CLI_SECTION}`
  } catch {
    return `${FINAL_ANSWER_SECTION}\n\n${SCHEDULE_CLI_SECTION}`
  }
}

function parseNdjson(text) {
  let final = null
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const event = JSON.parse(line)
      if (event.type === 'final') final = event.final ?? event
      else if (event.final) final = event.final
    } catch {}
  }
  return final
}

export async function runHeadless({
  cwd,
  prompt,
  systemPrompt = '',
  permissionMode = 'workspace-write',
  timeoutMs = 30 * 60 * 1000,
  onChild = null, selection, profile,
} = {}) {
  const cli = process.env.DSH_BIN || process.argv[1] || 'dsh'
  const args = [
    '--profile', 'headless', '--json',
    '--permission-mode', permissionMode,
    '--approval-policy', 'never',
  ]
  // DSH 0.3 headless accepts task text, but has no --append-prompt flag.
  args.push('--', [systemPrompt, prompt].filter(Boolean).join('\n\n'))
  if (!selection) return spawnHeadless()
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-im-worker-'))
  try {
    const file = path.join(folder, 'model.patch.yml')
    fs.writeFileSync(file, JSON.stringify(workerPatch(profile, selection)), { mode: 0o600 })
    args.splice(2, 0, '--patch', file)
    return await spawnHeadless()
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }

  function spawnHeadless() {
    return new Promise(resolve => {
      let stdout = ''
      let stderr = ''
      let done = false
      const child = spawn(process.execPath, [cli, ...args], {
        cwd,
        env: (() => {
          const env = { ...process.env, DSH_PROFILE: 'headless' }
          delete env.DSH_PROFILE_DIR
          return env
        })(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      try { onChild?.(child) } catch {}
      const finish = result => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(result)
      }
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        finish({ ok: false, error: 'headless task timed out' })
      }, timeoutMs)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => { stdout += chunk })
      child.stderr.on('data', chunk => { stderr += chunk })
      child.on('error', error => finish({ ok: false, error: error.message }))
      child.on('close', code => {
        const final = parseNdjson(stdout)
        if (code !== 0) return finish({ ok: false, error: (stderr || `dsh exited ${code}`).slice(-1000) })
        if (!final || final.reason?.kind === 'error') {
          return finish({ ok: false, error: final?.reason?.error?.message || 'headless task produced no final output' })
        }
        finish({ ok: true, text: String(final.text || ''), sessionId: String(final.sessionId || '') })
      })
    })
  }
}

export async function runScheduledDsh(options = {}) {
  return runHeadless({
    ...options,
    systemPrompt: options.systemPrompt || readSystemPrompt(options.cwd),
  })
}
