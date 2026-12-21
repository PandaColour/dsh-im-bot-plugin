// Match the native read tool's default window. Keep memory bounded even for
// append-only logs with very long lines and invalid bytes near EOF.
const MAX_LINES = 2000
const MAX_CHARS = 2000
const MAX_BYTES = 50 * 1024

async function readWindow(fs, target, signal, { offset = 1, limit = MAX_LINES }) {
  const info = await fs.stat(target, signal)
  if (info?.type !== 'file' || !Number.isSafeInteger(info.size)) return
  const decoder = new TextDecoder('utf-8')
  const lines = []
  let totalLines = 0
  let outputBytes = 0
  let pending = ''
  function finishLine() {
    totalLines++
    let text = pending.replace(/\r$/, '')
    pending = ''
    if (totalLines < offset || lines.length >= Math.min(limit, MAX_LINES) || outputBytes >= MAX_BYTES) return
    if (text.length > MAX_CHARS) {
      text = text.slice(0, MAX_CHARS).toWellFormed() + '... (line truncated to ' + MAX_CHARS + ' chars)'
    }
    outputBytes += Buffer.byteLength(text) + (lines.length ? 1 : 0)
    if (outputBytes <= MAX_BYTES) lines.push({ number: totalLines, text })
  }

  for (let pos = 0; pos < info.size;) {
    const length = Math.min(64 * 1024, info.size - pos)
    const bytes = await fs.readByteRange(target, { offset: pos, length }, signal)
    if (!bytes.length || bytes.includes(0) || signal.aborted) return
    pos += bytes.length
    const parts = decoder.decode(bytes, { stream: pos < info.size }).split('\n')
    for (const [i, part] of parts.entries()) {
      if (i) finishLine()
      pending = (pending + part).slice(0, MAX_CHARS + 2)
    }
  }
  if (pending) finishLine()
  if (offset > totalLines || (await fs.stat(target, signal))?.version !== info.version) return
  return { path: fs.processPath(target), offset, lines, totalLines }
}

export function installMarkdownRead(agentCtx, id, getBinding) {
  agentCtx.on?.('tools/execute', async (exec, next) => {
    const result = await next()
    if (exec.name !== 'read' || exec.agent?.id !== id || exec.host || exec.signal.aborted
      || !result.isError || result.error?.info?.code !== 'FS_NOT_TEXT'
      || !/\.md$/i.test(exec.arguments.file_path)) return result
    const binding = getBinding()
    if (!binding?.workspace) return result
    try {
      // Resolve through the same backend and working directory as native read.
      // A failed read never grants access to a different path or execution host.
      const fs = agentCtx.get('fs')
      const cwd = await agentCtx.get('workingDirectory').ensure(exec.agent, exec.signal)
      const target = await fs.resolve(exec.arguments.file_path, { cwd, signal: exec.signal })
      if (result.error.message !== `cannot read "${target.displayPath}": invalid UTF-8 text`
        || !/\.md$/i.test(fs.processPath(target))) return result
      const root = await fs.resolve(binding.workspace, { signal: exec.signal })
      if (!fs.contains(root, target)) return result
      const value = await readWindow(fs, target, exec.signal, exec.arguments)
      if (!value || exec.signal.aborted || getBinding() !== binding) return result
      // DSH validates and renders the read value. A lossy read should not
      // mark this version as observed for a subsequent edit.
      return { isError: false, value, content: [] }
    } catch {
      return result
    }
  })
}
