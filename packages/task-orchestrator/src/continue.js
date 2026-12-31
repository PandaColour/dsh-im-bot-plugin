const FIRST_ROUND = '【本轮要求】先估算整个任务耗时。预计超过 5 分钟或明显超过同类任务的 p90 时，在回复进度前调用 branch_fork 转后台。请快速回复，用一句话说明收到任务和处理计划。需要执行任务时，回复 JSON 必须显式写出 "continue": true，不能省略。查询、脚本、文件处理和专家委派放到下一轮。闲聊、感谢等无需执行任务的消息可以直接回答并写 "continue": false。'

// Match a commitment only on the first normal group reply. Private-style
// groups keep their group identity and only opt out of this interaction.
const PROMISE = /下一轮(?:我|会|再|先|继续|将|来)|稍后(?:给|回|补|查|发|处理|输出)|马上(?:给|回|查|跑|处理|输出)|待会(?:给|回|查|处理|输出)|(?:还在|仍在|正在)(?:处理|输出|运行|跑|执行)|处理中/u
// Require a clause boundary so “请你马上核实” and “无法马上核实” do not count.
const VERIFY_PROMISE = /(?:^|[，,。！!、：:\s])(?:我(?:会|这边)?|这边)?(?:马上|稍后|待会|正在|这就|立即|立刻)(?:去|帮你)?核实/u

export function roundPolicy(channel, conversation, config) {
  const privateStyle = channel.privateGroups?.has(conversation.conversationId)
  const requested = Number(config.maxContinueRounds)
  const limit = Number.isFinite(requested) ? Math.min(10, Math.max(1, Math.trunc(requested))) : 5
  return { limit, groupHint: limit > 1 && conversation.kind === 'group' && !privateStyle }
}

export function firstTurn(text, policy) {
  return policy.groupHint ? text + '\n\n' + FIRST_ROUND : text
}

export function nextTurn(answer, round, policy) {
  if (round >= policy.limit) return ''
  const promised = policy.groupHint && round === 1 && (PROMISE.test(answer.reply_text) || VERIFY_PROMISE.test(answer.reply_text))
  if (!answer.continue && !promised) return ''
  const end = round + 1 === policy.limit
    ? '这是最后一轮，请给出最终结果并写 "continue": false。'
    : '完成后给出最终结果并写 "continue": false。仍需下一轮时写 "continue": true。'
  return `【本轮要求】现在执行任务，按最初要求完成工作，不要重复已发送的进度或已执行的操作。第 ${round + 1}/${policy.limit} 轮。${end}`
}
