# dsh-im-bot-plugin

[English](README.md) | 中文 · [安装与模型设置](docs/im-web.md)

`dsh-im` 将 Lark / 飞书、企业微信、QQ、钉钉接入 DeepSeek Harness 0.4。一个安装包包含四个通道、任务调度器、Owner 配置 Skill 和 Web 左侧的「IM机器人」入口。

## 安装和启动

准备 Node.js 24.9 或更高版本、npm 和可直接运行的 `dsh`。先在 DSH Web 的「设置 → 模型」确认可以正常对话。在项目根目录运行以下命令。

```bash
npm ci
node bin/dsh-im.js install
```

默认安装到 `web` profile。安装后重启当前 Web。如果 Web 尚未运行，可以执行 `node bin/dsh-im.js start`，默认端口 3080。

如需单独运行一套 Web，使用以下命令。首次创建 `im` profile 时会从 Web 初始化模型和提供商设置，默认端口 3090。

```bash
node bin/dsh-im.js install --profile im
node bin/dsh-im.js start --profile im
```

两种方式都有完整的 Web 和「IM机器人」管理页。各 profile 有独立的 IM 配置、任务绑定和默认工作目录。使用同一 `DSH_HOME` 时仍共享 DSH 账号等资源。请避免两个 profile 同时启动同一个机器人。其他安装方式见 [本地 npx 安装与启动](docs/im-web.md#安装和启动)。

## 首次配置

1. 在 Web 左侧打开「IM机器人」，点击目标平台的「管理」。
2. 保存平台凭据，明确指定 Owner，并检查该机器人的响应根目录 `responseRoot`。每个通道使用不同的目录。
3. 手动启动该通道。用普通私聊和群聊分别发一条测试消息，在「聊天记录」中检查对应会话。
4. 用 Owner 私聊询问「现在群聊和私聊分别用什么模型」「哪些专家处于启用状态」。主 Agent 会按需加载 `dsh-im-config`，用当前机器人的脱敏配置摘要回答。

四个通道初始均关闭。关闭一个通道会断开它的连接并保存 `enabled: false`，重启后保持关闭。会话绑定、工作区和任务记录保留，正在执行的任务不会因此取消，通道关闭期间无法发回回复。管理接口与 DSH Web 共用端口。

## 身份和权限

> **身份决定权限和目录，能力按会话挂载。**

| 身份 | 会话与目录 | 能力范围 |
| --- | --- | --- |
| Owner 私聊 | 本次私聊的独立工作区和 Session | 按显式授权管理当前机器人、会话和项目 |
| 普通私聊 | 每个私聊独立工作区和 Session | 本人的会话目录与已授权工具 |
| 群聊 | 每群独立工作区和 Session | 群成员共享群内上下文，Owner 在群内也使用群身份 |
| DSH 原生 Web | 使用原生 Web 的工作区和会话 | 沿用原生提示词和工具 |

IM 的提示词、访问检查、任务工具和专家授权只在相应的会话中生效。Owner 私聊管理工具和 `dsh-im-config` 不向普通私聊、群聊、子智能体、定时任务或原生 Web 对话开放。

普通私聊和群聊的读取闸门根据 DSH 会话绑定和工作区内的 `.im-bot-root` 生效。它检查文件工具、命令路径和 `lark-cli` 的聊天目标，限制访问其他会话及 DSH 受保护目录。Owner 私聊可以跨会话维护。实际进程权限还取决于 DSH 的沙箱和权限策略。

## 通道与群回复

| 平台 | 接入方式 | 消息能力 |
| --- | --- | --- |
| Lark / 飞书 | `lark-cli` 事件订阅 | 文本、Markdown、图片、文件、卡片、引用回复、群事件 |
| 企业微信 | 自建应用回调，校验签名并解密 | 文本、Markdown、图片和文件 |
| QQ | 官方 WebSocket 网关，自动刷新令牌和重连 | 私聊和群聊，携带消息 ID 被动回复，支持文本和 Markdown |
| 钉钉 | AppKey / AppSecret 接入 Stream | 私聊和群聊，支持会话 Webhook 和 API 的文本、Markdown 回复 |

群聊默认在 @ 机器人时响应，选择 `all` 可响应平台推送的所有群消息。飞书、QQ 和钉钉还可将指定群加入 `privateGroups`，免 @ 后仍使用群权限和群目录。QQ 需要能收到 `GROUP_MESSAGE_CREATE`，钉钉需要接收群内所有消息的权限。企业微信自建应用回调只推送 @ 机器人的群消息。QQ 和钉钉暂不支持富媒体上传。

### Lark / 飞书

- 先安装 `lark-cli`，管理页选择品牌并保存 App ID 和 App Secret。建议使用该应用的 `open_id` 指定管理员。插件为应用单独维护 `$DSH_HOME/im-bot/<profile>/bots/<appId>/lark-cli-home/`。
- 默认在开始处理消息时添加 `Get` 表情，需要表情回复权限。`tasks.ackEmoji` 可修改表情，设为空字符串可关闭。引用回复默认开启，在对应聊天中使用 `/quote` 查询，`/quote on` 或 `/quote off` 切换。
- 普通群中只 @ 机器人且没有引用时，默认补充前 3 条上文。可通过 Web 或 Owner 私聊修改默认值，也可以单独指定某个群。详见[飞书群聊上下文](docs/im-web.md#飞书群聊上下文)。
- 收到群解散或机器人被移出事件后，会取消该群的活动任务并清理对应群工作区。启动时通过群列表核对离线期间错过的事件，需要 `im:chat:readonly`。其他平台暂未接入此类清理。
- 事件消费日志位于 `$DSH_HOME/im-bot/<profile>/bot-lark-consumer.log`。需要处理首次对话或飞书群成员变动时，参见 [Owner 私聊维护事件脚本](docs/im-web.md#owner-私聊维护事件脚本)。

## 模型与专家

默认跟随当前 Web 的模型和思考强度。可以设置 IM 默认、单个机器人默认，再按 Owner 私聊、普通私聊、群聊选择主模型和思考强度。提供商和密钥由 DSH 管理。新 Agent 使用 DSH 默认预设，已记录的会话沿用其预设。

也可在[「主 Agent」](docs/im-web.md#主-agent-和备用模型)或 Owner 私聊中为单个用户或群指定主模型，优先于所属类型的默认设置。用户设置只用于私聊。群聊只按群 ID 选模，包括 Owner 在群里发言。删除单项后恢复跟随类型默认。

在「主 Agent」设置有序备用模型。模型请求出现可识别的故障时，插件会在允许安全重试的情况下按序尝试备用模型。跨提供商切换可能把会话上下文交给另一个提供商。

「专家管理」与 Owner 私聊共用配置。初始没有预置专家。可配置职责、工具、模型、思考强度和用户或群授权。授权给某个群只在该群生效。

- 有匹配的授权专家时优先使用该专家。没有匹配时，可用临时通用子智能体 `@general` 只读分析当前工作区内指定的普通文件。它只使用主模型备用列表中 DSH 允许的备选模型。
- 专家配置的模型和思考强度优先生效。两项都没指定时，按 DSH 子智能体设置选模。
- 专家备用模型可以跟随主 Agent、使用自定义有序列表或禁用。可恢复的错误在同一子会话切换模型，切换时通知发起聊天。详见[专家管理与会话授权](docs/im-web.md#管理专家和会话授权)。

## 工作区与动态提示词

每个会话的目录为 `<responseRoot>/<通道>/<会话 ID>/`。假设飞书的 `responseRoot` 是 `/srv/lark-bot`，可以按需准备下面的内容。

| 相对路径 | 生效范围 |
| --- | --- |
| `user/system_prompt.md` | Owner 私聊和普通私聊的公共模板 |
| `group/system_prompt.md` | 群聊公共模板，包括私聊式群 |
| `lark/oc_example/personal_prompt.md` | 仅追加到这个会话的提示词 |
| `base-env/` | 首次创建普通私聊和群聊工作区时复制，Owner 私聊跳过 |

缺少对应分类模板时使用内置默认提示词。模板可写「当前群是 {{group_name}}，今天是 {{date}}，文件放在 {{工作目录}}」。修改生效中的模板后，下一条新消息会开启新 Session，聊天记录和工作区文件保留。仅时间、群名和发言人变化时，更新提示词并继续使用当前 Session。

空闲换会话默认关闭。启用后，每个聊天独立计时，到达设定时长后在下一条新消息到来时切换。参见[主会话空闲时长](docs/im-web.md#主会话空闲时长)。

定时任务和耗时归类使用该机器人的 `state/prompts/<Chat ID>/` 下的 `prompt.md` 和 `worker.patch.yml`。同一聊天的进程在各自读取完启动配置后可并发执行。普通 IM 消息直接使用当前 Agent 的提示词。

## 长任务与后台分支

主 Agent 预计任务超过 5 分钟时可以调用 `branch_fork`。前台单轮满 5 分钟也会自动尝试转后台。普通群首轮可先转后台，再回复计划并续轮，从第二轮起委派专家。每个会话最多同时运行 5 个后台任务，默认每 30 分钟报告进度。

转后台后立即释放前台队列，原任务继续在 A 中执行。主动和超时切换成功都会在原对话发送一次通知，任务名优先使用别名，也可以取用户消息首行。

```text
「汇总上周销售数据」任务转后台执行，branch jobID = task_…
```

- 没有新请求接管时，A 成功完成后恢复为当前 Session，后续追问可以沿用结果。
- A 运行期间有新请求接管时，才通过 DSH 原生能力复制已完成的历史给 B。缺少完整轮次、无法复制或会话已不适合复用时，直接新建 B。A 完成后不会覆盖 B。
- 失败、取消或重启中断的任务不恢复。详见[延迟 Fork 规则](docs/im-web.md#后台完成后沿用哪个-session)。

会话工作区的 `任务耗时参考.md` 统计按开始时间倒序的最近 50 个成功分支，耗时包括前台执行时间。报告包含样本数、中位数、p90、最长和最短耗时，以及任务类型表和建议。累计满 10 条后首次归类，之后在 50、100、150 等节点更新。模型接收上一版结论和新增记录及其触发前上下文。

## 常用命令和定时任务

```text
/status                                      查看本会话任务
/stop <job-id>                               终止本会话任务
/expert <id> <任务>                          指定已授权专家
/schedule <秒数> [--tool 辅助脚本] <内容>    创建周期任务，至少 60 秒
/schedule 60 --tool monitor.mjs 检查服务状态，发现异常再通知
```

每个工作区有 `.im_schedule_cli.js`。创建任务前先查重。以下示例从 UTF-8 文件 `task.txt` 读取任务正文，`--count` 指定首次执行前的等待分钟数，`--interval` 指定后续周期分钟数。任务保存在 `scheduled.json`，每个周期任务使用一个 `interval`。

```bash
node .im_schedule_cli.js list
node .im_schedule_cli.js add --type once --count 10 --command - < task.txt
node .im_schedule_cli.js add --type cycle --count 5 --interval 5 --command - < task.txt
node .im_schedule_cli.js add --type cycle --count 1 --interval 1 --command - --tool monitor.mjs < task.txt
node .im_schedule_cli.js remove --id st_xxx
```

如需清空本会话的全部定时任务，确认范围后单独执行 `node .im_schedule_cli.js clear --yes`。

PowerShell 中可用 `cmd.exe /d /c "node .im_schedule_cli.js add --type once --count 10 --command - < task.txt"`。程序调用时可以直接向子进程的标准输入写入正文并关闭输入流。

默认每分钟扫描一次，在会话工作目录启动独立的 `dsh --profile headless`。任务到期时，调度器通过标准输入把指令和可选的 `tool` 路径交给 DSH。Agent 根据需要调用辅助脚本。

每个调度器默认最多并发运行 4 个任务，可用 `tasks.schedulerConcurrency` 调整。等待中的任务按投递顺序执行。同一工作区的相同任务在排队或运行时不会重复投递，跳过的轮次不增加执行计数。停用机器人后暂停调度。

一次性任务成功后移除。允许重试的失败会在下一轮重新投递，最多尝试 3 次。标记为不可重放的失败会直接停用并保留记录。已执行成功但通知发送失败时不会自动重新执行。对外产生副作用的任务应自行防止重复操作。

## 模型回复

IM Agent 使用 `final_answer` 传回结构化结果。

```json
{"action": true, "reply_text": "...", "files": [], "images": [], "continue": false}
```

支持整段 JSON、Markdown 代码块及带少量前后文字的 JSON。无效输出默认在同一 Session 内最多纠正 2 次。纠正轮禁用所有工具，纠正失败不重放任务。前台和后台达到续轮上限仍需继续时都会报告未完成。符合重试条件的首轮运行错误可以新建 Session 重试一次，已进入后台等场景会限制自动重放。

## 开发和本地打包

```bash
npm ci
npm test
npm run release:prepare
```

生成单个 `dist/dsh-im-*.tgz` 安装包。四个平台的实际收发验证需要对应的机器人凭据。参见[安装与初始化](docs/install.md)、[架构](docs/architecture.md)和[本地打包](docs/release.md)。
