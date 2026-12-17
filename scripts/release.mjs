import fs from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = path.join(root, 'dist')
await fs.rm(dist, { recursive: true, force: true })
await fs.mkdir(dist, { recursive: true })
execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', [
  'pack', '--ignore-scripts', '--pack-destination', dist,
], { cwd: root, stdio: 'inherit' })
