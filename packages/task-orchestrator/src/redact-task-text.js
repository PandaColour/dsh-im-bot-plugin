const field = /(?:密码|口令|密钥|凭证|password|passwd|token|secret|api[ _-]?key)["']?\s*[:：=]\s*/
const option = /--(?:password|passwd|token|secret|api[_-]?key)\s+/
// Chat excerpts may end in the middle of a quoted value.
const secret = /(?:"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|“[^”]*”?|‘[^’]*’?|[^\s，,；;]+)/
const credential = new RegExp(`(${field.source}|${option.source}|Bearer\\s+)(?:Bearer\\s+)?${secret.source}`, 'gi')

// Only for task metadata and derived reports. Keep the business input and chat history intact.
export function redactTaskText(value) {
  return String(value || '')
    .replace(credential, '$1***')
    .replace(/\bsk-[\w-]{12,}/gi, '***')
}
