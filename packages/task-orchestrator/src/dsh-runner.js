import { candidates, continuation, notice } from './model-routes.js'
import { spawn } from 'node:child_process'
import { prepareWorker } from './worker-state.js'
import { scheduledSystemPrompt } from './scheduled.js'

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

export async function runHeadless(options = {}) {
  const {router,selection,backups,timeoutMs = 30*60*1000} = options
  if (!router || !selection || !options.systemPrompt) return runOnce(options)
  const routes = candidates(selection,backups)
  const deadline = Date.now() + timeoutMs
  let choice = await router.pick(routes)
  let resume
  while (choice) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return {ok:false,error:'后台任务已超时'}
    const result = await runOnce({...options, selection:choice.selection,timeoutMs:remaining,
      monitor:true,resume,prompt:resume ? continuation : options.prompt})
    if (result.ok) return choice.index ? {...result,routeNotice:notice(choice)} : result
    const failure = result.routeFailure
    if (!failure) return result
    const reason = router.fail(choice.selection,failure)
    if (failure.step !== 1 || !failure.sessionId) {
      return {ok:false,noReplay:true,error:'模型请求中断，任务已开始执行，请核实进度。'}
    }
    if (!reason) return {ok:false,noReplay:true,error:'模型请求失败，已停止。'}
    resume = failure.sessionId
    choice = await router.pick(routes,choice.index+1,reason)
  }
  return {ok:false,error:'主模型和备用模型均不可用。'}
}

async function runOnce({
  cwd, responseRoot, conversationId,
  prompt,
  systemPrompt = '',
  permissionMode = 'workspace-write',
  timeoutMs = 30 * 60 * 1000,
  onChild = null, selection, profile = 'web', monitor = false, resume,
} = {}) {
  const cli = process.env.DSH_BIN || process.argv[1] || 'dsh'
  const env = { ...process.env, DSH_PROFILE: 'headless' }
  delete env.DSH_PROFILE_DIR
  const args = [
    '--profile', 'headless', '--json',
    '--permission-mode', permissionMode,
    '--approval-policy', 'never',
    ...(resume ? ['--session-id',resume] : []),
    '--', '-',
  ]
  if (!systemPrompt && !selection) return spawnHeadless()

  const state = await prepareWorker({ cwd, responseRoot, conversationId, profile, selection, systemPrompt, monitor })
  let result
  try {
    args.splice(2, 0, '--patch', state.patch)
    const loaded = Promise.withResolvers()
    result = spawnHeadless(loaded.resolve)
    // Reuse the paths only after the agent plugin took its in-memory copy.
    // If no plugin acknowledged startup, wait for the process to exit.
    await Promise.race([loaded.promise, result])
  } finally {
    state.release()
  }
  return result

  function spawnHeadless(loaded) {
    return new Promise(resolve => {
      let stdout = ''
      let stderr = ''
      let done = false
      const stdio = ['pipe', 'pipe', 'pipe']
      if (systemPrompt) {
        stdio.push('pipe')
        env.DSH_IM_READY_FD = '3'
      }
      let telemetry = ''
      if (monitor) {
        stdio.push('pipe')
        env.DSH_IM_ROUTE_FD = '4'
      }
      const child = spawn(process.execPath, [cli, ...args], { cwd, env, stdio, windowsHide: true })
      if (systemPrompt) {
        const ready = child.stdio[3]
        ready?.once('data', chunk => { if (chunk.toString() === 'ready') loaded() })
        ready?.on('error', () => {}) // Failed startup falls back to child exit.
      }
      if (monitor) {
        child.stdio[4].on('data', data => { if (telemetry.length < 4096) telemetry += data })
        child.stdio[4].on('error', () => {})
      }
      try { onChild?.(child) } catch {}
      const finish = result => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(result)
      }
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        try { child.kill('SIGKILL') } catch {}
      }, timeoutMs)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => { stdout += chunk })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', chunk => { stderr += chunk })
      // A startup failure can close the pipe mid-write. Prefer the child's
      // exit diagnostics and keep the startup lock until ready or close.
      let inputError
      child.stdin.on('error', error => { inputError = error })
      child.on('error', error => finish({ ok: false, error: error.message }))
      child.on('close', (code,signal) => {
        if (timedOut) return finish({ ok: false, error: 'headless task timed out' })
        if (!signal && telemetry) {
          try {
            const routeFailure = JSON.parse(telemetry)
            if (routeFailure.code) return finish({ok:false,routeFailure})
          } catch {} // Never retry on ambiguous telemetry.
        }
        if (code !== 0) return finish({ ok: false, error: (stderr || `dsh exited ${code}`).slice(-1000) })
        if (inputError) return finish({ ok: false, error: inputError.message })
        const final = parseNdjson(stdout)
        if (!final || final.reason?.kind === 'error') {
          return finish({ ok: false, error: final?.reason?.error?.message || 'headless task produced no final output' })
        }
        finish({ ok: true, text: String(final.text || ''), sessionId: String(final.sessionId || '') })
      })
      child.stdin.end(String(prompt ?? ''), 'utf8')
    })
  }
}

export async function runScheduledDsh(options = {}) {
  return runHeadless({
    ...options,
    systemPrompt: options.systemPrompt || scheduledSystemPrompt(),
  })
}
