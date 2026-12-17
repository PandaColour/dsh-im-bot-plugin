import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { parse } from 'yaml'

// Only copy model adapter settings. Never import Web's tools, channels or UI into a worker.
export function webModelRows(profile = 'web') {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const file = path.join(home, 'profiles', profile, 'cordis.patch.yml')
  if (!fs.existsSync(file)) return []
  const rows = parse(fs.readFileSync(file, 'utf8'), { logLevel: 'error' }) || []
  return rows.filter(row => ['agent-default-model', 'llm-pi-ai', 'llm-deepseek'].includes(row?.id))
    .map(({ id, config }) => ({ id, config }))
}

export function workerPatch(profile, selection) {
  const rows = webModelRows(profile).filter(row => row.id !== 'agent-default-model')
  return [...rows, { id: 'agent-default-model', config: selection }]
}
