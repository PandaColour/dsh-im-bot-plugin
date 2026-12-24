# IM 引用回复与专家委派 Implementation Plan

目标是让 IM 后台任务可追溯，并让 Owner 用私聊管理专家。使用 Node 24、DSH 的本地子会话、YAML、node:test。按 executing-plans 在当前工作区执行。

## 作用域

仅机器人当前配置中列出的 Owner 私聊可管理。other、group（含群中的 Owner）只能使用获授权的专家，在自己的会话工作区内操作。专家只继承本次任务准许的工具和目录。配置在 DSH_HOME/im-bot/<profile>/extensions/<channel>/，状态按账号、会话、身份、发起人和角色隔离。工具和提示挂在 IM Agent 上。原生 Web 和定时任务不挂载。默认空配置，不采集模型用量。

## 一、引用

- [x] 在 packages/task-orchestrator/test/branch-orchestrator.test.js 和 packages/bot-lark/test/send-events.test.js 先验证通知与最终文本的 replyTo、撤回和超时。
- [x] 在 packages/task-orchestrator/src/orchestrator.js 传递 task.messageId，在 packages/bot-lark/src/channel.js 用 +messages-reply，保留 stdin 和 Markdown。仅对确知失败的引用回退，启动后将上次未完成的后台任务标记为中断。
- [x] 运行 node --test packages/task-orchestrator/test/branch-orchestrator.test.js packages/bot-lark/test/send-events.test.js，核对只发一次。

## 二、通用专家

- [x] packages/task-orchestrator/test/experts.test.js 先覆盖读写配置、越权拒绝、热更新、委派与取消。
- [x] packages/task-orchestrator/src/experts.js 管理角色配置及授权。绑定当前机器人、会话和发起人，按请求去重，按角色保存续接摘要。
- [x] 在 packages/task-orchestrator/src/dsh-runtime.js 挂载 delegate 和 Owner 管理工具，按可信子会话 ID 限制工具和目录，复用 DSH 的 spawn、sendMessage、interrupt。父任务统一收集回执。
- [x] 在 packages/task-orchestrator/src/orchestrator.js 关联取消、转后台、状态和失败结果。验证续轮、并行、角色隔离以及原生 Web 无影响。

## 三、交付

- [x] 更新 docs/im-web.md，运行 npm test。以隔离 DSH_HOME、本地模型和模拟 Lark 复核打包后的 Owner 配置、委派、引用。核对 DSH 0.3 和 0.4。
- [x] 比对安装包后更新 web profile，重启原 3080，复核模型、四通道和配置校验值。
