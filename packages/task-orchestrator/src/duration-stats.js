import fs from 'node:fs'
import path from 'node:path'
import { runHeadless } from './dsh-runner.js'

const WINDOW = 50
const DONE = new Set(['done'])

function parseTime(value) {
  const t = Date.parse(String(value || ''))
  return Number.isFinite(t) ? t : null
}

function minutes(seconds) {
  const m = seconds / 60
  return m >= 1 ? `${Math.round(m)} 分钟` : `${Math.round(seconds)} 秒`
}

function percentile(values, q) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]
}

function categoryOf(command) {
  const s = String(command || '')
  if (/日报|周报|月报|报告|分析|统计|报表/.test(s)) return '分析报告'
  if (/采集|抓取|爬取|同步|导入|导出|下载/.test(s)) return '数据采集'
  if (/部署|构建|编译|测试|发布|上线/.test(s)) return '工程执行'
  if (/整理|归档|清理|迁移|重构/.test(s)) return '整理迁移'
  if (/图片|视频|音频|图表|可视化/.test(s)) return '媒体处理'
  return '其他'
}

function conversationName(conversation) {
  if (conversation?.kind === 'group') return `群 ${conversation.conversationId || conversation.key || ''}`
  if (conversation?.principal?.isOwner) return 'owner 私聊'
  return `私聊 ${conversation?.principal?.id || conversation?.conversationId || ''}`
}

export class DurationStats {
  constructor({ store, window = WINDOW, classifier = runHeadless } = {}) {
    this.store = store
    this.window = window
    this.classifier = classifier
    this.classifying = new Set()
  }

  samples(task) {
    const key = task?.conversationKey || ''
    const all = this.store.listTasks({ conversationKey: key })
      .filter(item => ['branch', 'direct'].includes(item.runtimeType))
      .filter(item => DONE.has(item.status))
      .map(item => {
        const start = parseTime(item.startedAt)
        const end = parseTime(item.finishedAt)
        if (start == null || end == null || end < start) return null
        return {
          at: item.startedAt, dur: end - start,
          jobId: item.id, command: String(item.command || ''),
          alias: String(item.alias || ''), source: item.runtimeType,
          category: String(item.category || categoryOf(item.command)),
        }
      })
      .filter(Boolean)
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    return all
  }

  record(task) {
    if (!task?.workspace || !['branch', 'direct'].includes(task.runtimeType)) return
    const samples = this.samples(task).slice(0, this.window)
    const state = this._readState(task.workspace)
    this._writeDoc(task, samples, state.conclusion || '')
    this._maybeClassify(task, samples, state)
  }

  _statePath(workspace) { return path.join(workspace, '.duration-stats.json') }
  _readState(workspace) {
    try { return JSON.parse(fs.readFileSync(this._statePath(workspace), 'utf8')) } catch { return {} }
  }
  _writeState(workspace, state) {
    try {
      const tmp = `${this._statePath(workspace)}.tmp${process.pid}`
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2))
      fs.renameSync(tmp, this._statePath(workspace))
    } catch {}
  }

  _writeDoc(task, samples, conclusion = '') {
    const durs = samples.map(item => item.dur)
    const branch = samples.filter(item => item.source === 'branch').length
    const direct = samples.length - branch
    const groups = new Map()
    for (const item of samples) {
      const name = item.category || '其他'
      if (!groups.has(name)) groups.set(name, [])
      groups.get(name).push(item.dur)
    }
    const rows = [...groups.entries()].map(([name, values]) => ({
      name, n: values.length, p50: percentile(values, 0.5), p90: percentile(values, 0.9),
    })).sort((a, b) => b.p50 - a.p50)
    const p50 = percentile(durs, 0.5)
    const p90 = percentile(durs, 0.9)
    const lines = [
      `# 任务耗时参考｜${conversationName(task.conversation)}`,
      '',
      `> 更新：${new Date().toISOString()}｜样本：${samples.length} 次（branch ${branch} + direct ${direct}）｜口径：任务开始→完成（branch 含前 5 分钟前台）｜预计超过 5 分钟直接 direct。`,
      '',
      '## 结论',
    ]
    if (!samples.length) {
      lines.push('- 暂无完成样本。正常跑；超过 5 分钟会自动转 branch。')
    } else {
      lines.push(`- 中位：${minutes(p50)}｜p90：${minutes(p90)}｜最长：${minutes(Math.max(...durs))}`)
      if (conclusion) lines.push(`- ${conclusion}`)
      else if (p50 > 300) lines.push('- 本会话典型任务已超过 5 分钟：同量级任务开跑前直接 direct。')
      else if (p90 > 300) lines.push(`- 多数任务 5 分钟内完成；接近或超过 p90（${minutes(p90)}）的任务建议 direct。`)
      else lines.push('- 长任务基本都在 5 分钟内：正常跑即可；预计超过 5 分钟直接 direct。')
      if (samples.length < 10) lines.push('- 样本少于 10 次，仅作参考，不要机械套用。')
    }
    lines.push('', '## 分类耗时', '| 类型 | 样本 | p50 | p90 |', '|---|---:|---:|---:|')
    for (const row of rows) lines.push(`| ${row.name} | ${row.n} | ${minutes(row.p50)} | ${minutes(row.p90)} |`)
    lines.push('', '## 最近任务', '| 开始 | 来源 | 类型 | 耗时 | 任务 |', '|---|---|---|---:|---|')
    for (const item of samples) {
      const command = String(item.command || item.alias || '').replace(/\s+/g, ' ').slice(0, 120).replace(/\|/g, '\\|')
      lines.push(`| ${item.at} | ${item.source} | ${item.category} | ${minutes(item.dur)} | ${command || '—'} |`)
    }
    const file = path.join(task.workspace, '任务耗时参考.md')
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, `${lines.join('\n')}\n`)
    } catch {}
  }

  async _maybeClassify(task, samples, state) {
    const branchCount = samples.filter(item => item.source === 'branch').length
    if (branchCount < 10) return
    const last = Number(state.lastClassified || 0)
    const target = last < 10 ? 10 : (Math.floor(last / 50) + 1) * 50
    if (branchCount < target) return
    if (state.lastAttempt && Date.now() - Number(state.lastAttempt) < 60 * 60 * 1000) return
    if (this.classifying.has(task.workspace)) return
    this.classifying.add(task.workspace)
    this._writeState(task.workspace, { ...state, lastAttempt: Date.now() })
    try {
      const records = samples.map((item, index) =>
        `${index + 1}. job_id=${item.jobId}｜source=${item.source}｜耗时=${minutes(item.dur)}｜任务=${String(item.command || '').slice(0, 200)}`
      ).join('\n')
      const prompt = [
        '请根据任务命令和耗时，对本会话的后台任务做粗略归类。',
        '只输出一个 JSON 对象，不要代码块，不要解释：',
        '{"categories":{"<job_id>":"<类型>"},"conclusion":"<200 字以内结论>"}',
        '',
        '分类可用：分析报告、数据采集、工程执行、整理迁移、媒体处理、其他。',
        `规则：来源 branch 是前台跑满 5 分钟转后台；来源 direct 是预判超时后投递；两者时长口径一致。`,
        '',
        records,
      ].join('\n')
      const result = await this.classifier({
        cwd: task.workspace,
        prompt,
        systemPrompt: '你是任务耗时归类器。只输出要求的 JSON。',
        permissionMode: 'workspace-write',
        timeoutMs: 5 * 60 * 1000,
      })
      if (!result?.ok) return
      const parsed = parseJson(result.text)
      if (!parsed) return
      const categories = parsed.categories && typeof parsed.categories === 'object' ? parsed.categories : {}
      for (const item of samples) {
        const category = categories[item.jobId]
        if (!category) continue
        const stored = this.store.getTask(item.jobId)
        if (stored) this.store.setTask(item.jobId, { ...stored, category: String(category).slice(0, 24) })
      }
      const latest = this.samples(task).slice(0, this.window)
      const conclusion = String(parsed.conclusion || '').slice(0, 500)
      this._writeState(task.workspace, { ...this._readState(task.workspace), lastClassified: branchCount, conclusion })
      this._writeDoc(task, latest, conclusion)
    } catch {} finally {
      this.classifying.delete(task.workspace)
    }
  }

}

function parseJson(text) {
  const raw = String(text || '').trim()
  const candidates = [raw]
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) candidates.push(fence[1].trim())
  const first = raw.indexOf('{')
  const last = raw.lastIndexOf('}')
  if (first >= 0 && last > first) candidates.push(raw.slice(first, last + 1))
  for (const value of candidates) {
    try { return JSON.parse(value) } catch {}
  }
  return null
}

export const DIRECT_SECTION = `## 后台长任务
- 开跑前先看工作目录下的 \`任务耗时参考.md\`（若存在，滚动最近 50 次 branch + direct）。
- 预计任务超过 5 分钟，或明显超过文件里的 p90：用 \`direct_submit\` 投后台。
- 5 分钟是统一阈值：预计 5 分钟内正常跑；前台跑满 5 分钟会自动转 branch。

- direct 是后台长任务，不是快速执行；投递后回复用户任务已开始。
- 用户要求停止时使用 \`direct_cancel\`。`
