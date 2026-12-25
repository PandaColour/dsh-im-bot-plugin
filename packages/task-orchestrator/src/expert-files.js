import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export const validId = id => typeof id === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(id)
  && !Object.hasOwn(Object.prototype, id)

export function readFile(file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!info) return
  if (!info.isFile() || info.nlink !== 1 || info.size > 512 * 1024) throw new Error('配置必须是普通文件且不超过 512 KB')
  return fs.readFileSync(file, 'utf8')
}

// Both entry points derive the path locally. Never follow a link or use a path from a request.
function skillPath(dir, id, create) {
  if (!validId(id)) throw new Error('专家 ID 无效')
  const folder = path.join(dir, 'subagents', id)
  for (const part of [dir, path.dirname(folder), folder]) {
    const info = fs.lstatSync(part, { throwIfNoEntry: false })
    if (!info) {
      if (!create) return
      fs.mkdirSync(part, { mode: 0o700 })
    } else if (!info.isDirectory()) throw new Error('专家指令目录无效')
  }
  return path.join(folder, 'SKILL.md')
}

export function readSkill(dir, id) {
  const file = skillPath(dir, id, false)
  const content = file && readFile(file)
  if (content?.length > 32000) throw new Error('SKILL.md 不能超过 32000 个字符')
  return content
}

function stage(file, content) {
  const tmp = file + '.' + randomUUID()
  try {
    fs.writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' })
    return tmp
  } catch (error) {
    if (error.code !== 'EEXIST') fs.rmSync(tmp, { force: true })
    throw error
  }
}

// No await between the final version check and the renames. Revert the skill if YAML publication fails.
export function commitExpertFiles(file, yaml, id, skillText) {
  const tmp = stage(file, yaml)
  let skill, old, draft, backup
  try {
    if (skillText !== undefined) {
      skill = skillPath(path.dirname(file), id, true)
      old = readFile(skill)
      if (old !== undefined) backup = stage(skill, old)
      draft = stage(skill, skillText)
      fs.renameSync(draft, skill)
    }
    try {
      fs.renameSync(tmp, file)
    } catch (error) {
      if (backup) {
        const restore = backup
        backup = undefined
        fs.renameSync(restore, skill)
      } else if (skill) fs.unlinkSync(skill)
      throw error
    }
  } finally {
    for (const name of [tmp, draft, backup]) if (name) fs.rmSync(name, { force: true })
  }
}
