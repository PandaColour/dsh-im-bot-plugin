import { FINAL_ANSWER_SECTION } from './final-answer.js'

export function scheduledSystemPrompt(template) {
  return [
    template?.render(),
    '## 定时任务执行规则\n本次仅执行指定任务。不要新建定时任务或分支，完成后输出一次最终结果，continue 必须为 false。',
    FINAL_ANSWER_SECTION,
  ].filter(Boolean).join('\n\n')
}

export const SCHEDULE_CLI_SECTION = `## 定时任务脚本
会话目录内有 Node 脚本 .lark_schedule_cli.js。创建前先 list 去重。
新增任务时用 --command - 从标准输入读取正文。用写文件工具在当前工作区创建临时 UTF-8 文件，每次取唯一文件名，替换下例中的 task.txt。执行后清理本次文件。不要把正文拼进 shell 命令。PowerShell 下用 cmd.exe /d /c "整条命令" 执行输入重定向。

node .lark_schedule_cli.js add --type cycle --count 5 --interval 5 --command - < task.txt
node .lark_schedule_cli.js add --type cycle --count 1 --interval 1 --command - --tool monitor.mjs < task.txt
node .lark_schedule_cli.js list
node .lark_schedule_cli.js remove --id st_xxx

--tool 可选，填写工作区内的辅助脚本，由执行任务的 DSH 按需调用。不要在定时任务会话中再创建定时任务。`

export function buildScheduledPrompt({ title, text, timing, tool }) {
  return [
    '【定时任务触发】',
    `任务名称：${String(title || 'IM scheduled task')}`,
    `任务要求：${String(text || '')}`,
    ...(tool ? [`可选辅助脚本：${JSON.stringify(tool)}。调度器未预先执行。请按需调用，并根据实际结果分析。`] : []),
    `触发规则：${JSON.stringify(timing || {})}`,
    '',
    '这是一个独立的 DSH 会话，不要假设存在聊天历史。',
    '现在执行任务。请根据任务要求选择可用工具，不能假设脚本已运行。',
    '完成后按系统提示的 IM final_answer 格式输出最终结果。',
  ].join('\n')
}
