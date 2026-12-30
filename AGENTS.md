# Agent design rules

## 第一设计原则

> **身份决定权限和目录，能力按会话挂载。**

这是本仓库所有实现的最高优先级约束。任何新功能都必须先回答：

1. 当前身份是什么：owner / other / group / DSH 原生 Web？
2. 这个身份对应什么权限和目录？
3. 这个能力是挂到某个会话/Agent，还是错误地挂到了全局 Host？

### 身份

- **owner**：管理员在配置中显式指定的身份，拥有跨会话和项目级控制权。
- **other**：普通私聊用户，只能访问自己的会话目录。
- **group**：群聊身份，只能访问该群的会话目录。
- **web**：DSH 原生 Web Agent，不是 IM 身份，不加载 IM prompt 和 IM guard。

### 权限

- 权限由身份决定，不由消息内容、模型判断或路径字符串决定。
- owner 不受跨会话读取闸门限制。
- other / group 只能读取和写入自己的会话工作目录。
- 禁止把 owner 权限通过全局默认值泄漏给 other / group。

### 目录

- 每个 bot 有独立的 `responseRoot`。
- 每个会话在 `responseRoot` 下有自己的 workspace。
- owner、other、group 的目录策略必须显式配置，不靠猜测。
- `base-env` 只初始化 other / group 的会话目录，不初始化 owner。

### 能力挂载

能力必须挂载到会话或 Agent 作用域，例如：

- system prompt 模板；
- final_answer 格式约束；
- 读取闸门；
- branch / schedule 工具；
- workspace 和 base-env。

禁止把 IM 专属能力注册到全局 Host，导致 DSH 原生 Web Agent 被污染。

### 实现约束

- system prompt 使用 `agentCtx.systemPrompt.section()`，不使用全局 `ctx.systemPrompt`。
- tools 和 guard 注册在 Agent 作用域或通过 `tools/pre-execute` 按会话判定。
- 读取闸门只对存在 `.im-bot-root` 且绑定到 other / group 会话的 Agent 生效。
- owner 放行必须在 guard 中显式判断，不能依赖“没有绑定”。
- 新增能力先写身份、权限、目录、挂载点，再写代码。

### 首版发布前的变更

- 首版尚未发布。配置、接口和存储结构调整时，只维护现行格式，同时更新写入端、读取端、测试、文档和 Owner 指南。删除已替代的入口和字段，不增加历史版本探测、双写、迁移或旧名称别名。
- 区分旧版本兼容与当前功能需要的容错。保留平台投递失败处理、凭据保护、模型故障切换、任务中断恢复和权限检查。

### Owner 配置 Skill 的同步维护

- 新增、修改或删除机器人配置、默认值、授权规则、管理入口或生效时机时，必须在同一改动中同步维护 `packages/task-orchestrator/skills/dsh-im-config/SKILL.md`。说明哪些操作可在 Owner 私聊完成，哪些需要 IM Web、DSH 设置或部署变更。
- 同步检查 `packages/task-orchestrator/src/owner-config.js` 的动态摘要与管理工具描述。摘要只提取当前机器人允许展示的状态、计数和模型信息。不得直接输出原始配置、凭证、用户或群 ID、路径、聊天内容、提示词和专家指令。
- 仅在已验证的 Owner 私聊主 Agent 作用域注册，加载时重新检查当前账号、Owner 身份和任务绑定。Skill 随插件打包，不写入用户工作区、全局技能目录或其他会话。群聊（包括 Owner 发言）、普通私聊、子智能体、定时任务和原生 Web 均不得获得该 Skill。
- 提交前验证技能内容、动态刷新、身份隔离、脱敏和打包文件。配置变更的测试应覆盖对应示例或摘要字段，不能只改 Web 文案。

### 代码审查问题

每个 PR 必须能回答：

```text
身份是什么？
权限从哪里来？
目录在哪里？
能力挂在哪个 scope？
会不会影响 DSH 原生 Web？
```
