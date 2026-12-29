import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export class BranchUnavailableError extends Error {}

function helpHasFork(output) {
  return /(^|\s)--fork(?:\s|$)/m.test(String(output || ''))
}

function versionAtLeast(value, major, minor) {
  const parts = String(value || '').split('.').map(Number)
  return parts[0] > major || (parts[0] === major && parts[1] >= minor)
}

export function createBranchManager(ctx, config = {}, { runtime } = {}) {
  const required = config.required !== false
  const dshBin = config.dshBin || process.env.DSH_BIN || process.argv[1] || 'dsh'
  let kind = ''
  let detail = ''

  if (config.strategy !== 'cli' && config.strategy !== 'off' && typeof ctx?.agents?.createFromData === 'function'
    && typeof ctx?.get?.('sessionQuery')?.observeSession === 'function' && runtime?.forkSession) {
    kind = 'native'
    detail = 'SessionData fork'
  } else if (config.strategy !== 'native' && config.strategy !== 'off') {
    const profile = String(config.profile || 'headless')
    let help = ''
    try {
      help = execFileSync(process.execPath, [dshBin, '--profile', profile, '--help'], { encoding: 'utf8', timeout: 15000 })
    } catch (error) {
      help = String(error?.stdout || '')
    }
    let version = ''
    try {
      const profileDir = config.profileDir || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'profiles', profile)
      version = JSON.parse(fs.readFileSync(path.join(profileDir, 'node_modules', 'dsh-cmd-starter', 'package.json'), 'utf8')).version || ''
    } catch {}
    if (helpHasFork(help) && versionAtLeast(version, 0, 4)) {
      kind = 'cli'
      detail = `profile=${profile} dsh-cmd-starter=${version}`
    }
  }

  if (!kind && required) {
    throw new BranchUnavailableError('branch requires a native Host fork or dsh-cmd-starter >= 0.4.0')
  }

  return {
    kind: kind || 'unavailable',
    available: Boolean(kind),
    disabled: config.strategy === 'off',
    detail,
    async fork({ sourceSessionId, sourceSession, cwd }) {
      if (kind === 'native') {
        return runtime.forkSession({ sourceSessionId, workspace: cwd })
      }
      if (kind === 'cli') {
        const profile = String(config.profile || 'headless')
        return new Promise((resolve, reject) => {
          const args = ['--profile', profile, '--session-id', String(sourceSessionId), '--fork', '--json']
          const child = spawn(process.execPath, [dshBin, ...args], {
            cwd,
            timeout: 60_000,
            env: (() => {
              const env = { ...process.env, DSH_PROFILE: profile }
              delete env.DSH_PROFILE_DIR
              return env
            })(),
            stdio: ['ignore', 'pipe', 'pipe'],
          })
          let out = ''
          let err = ''
          child.stdout.on('data', chunk => { out += chunk })
          child.stderr.on('data', chunk => { err += chunk })
          child.on('error', reject)
          child.on('exit', code => {
            let childId = ''
            for (const line of out.split(/\r?\n/)) {
              try {
                const event = JSON.parse(line)
                if (event.type === 'fork' && event.sessionId) childId = String(event.sessionId)
              } catch {}
            }
            if (code === 0 && childId) resolve(childId)
            else reject(new Error(`fork failed: ${err || out || `exit ${code}`}`))
          })
        })
      }
      throw new BranchUnavailableError('branch is disabled')
    },
  }
}
