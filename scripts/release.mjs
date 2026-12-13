import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packages = ['task-orchestrator', 'bot-lark', 'bot-wecom', 'bot-qq', 'bot-dingtalk']
const dist = path.join(root, 'dist')
await fs.rm(dist, { recursive: true, force: true })
await fs.mkdir(dist, { recursive: true })

for (const name of packages) {
  const source = path.join(root, 'packages', name)
  const target = path.join(dist, name)
  await fs.cp(source, target, {
    recursive: true,
    filter: src => !src.includes(`${path.sep}node_modules`) && !src.endsWith('.tgz'),
  })
  const manifestPath = path.join(target, 'package.json')
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
  if (manifest.dependencies?.['dsh-task-orchestrator']) {
    const taskManifest = JSON.parse(await fs.readFile(path.join(dist, 'task-orchestrator', 'package.json'), 'utf8'))
    manifest.dependencies['dsh-task-orchestrator'] = taskManifest.version
  }
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  console.log(`prepared ${name}`)
}
console.log(`release packages: ${dist}`)
