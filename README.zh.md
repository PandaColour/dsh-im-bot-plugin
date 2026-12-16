# dsh-im-bot-plugin

把 Lark / 飞书、企业微信、QQ、钉钉接入 **DeepSeek Harness** 的 IM 机器人插件。

English | [中文](README.zh.md)

## 定位

不是一个“自动回复脚本”，而是：

> **DSH 的 IM Channel + Task Orchestrator。**

- Channel 负责消息怎么进出 Lark / 飞书、企业微信、QQ、钉钉；
- Orchestrator 负责会话、任务、后台化和监控；
- 智能由 DSH Agent 提供。

## 第一设计原则

> **身份决定权限和目录，能力按会话挂载。**

这是整个产品的最高设计原则：

- **身份**：owner、other、group、DSH 原生 Web 是不同身份；
- **权限**：owner 受控地拥有全局能力，other/group 只能访问自己的会话；
- **目录**：每个身份对应自己的 responseRoot 和会话 workspace；
- **能力**：prompt、guard、branch、schedule 等能力挂载到具体会话/Agent，不污染全局。

因此：

```text
owner      → 全局控制和运维
other      → 独立私聊目录与上下文
group      → 群级目录与上下文
DSH Web    → 原生 Agent，不加载 IM prompt/guard
```


## 三种会话模式

这是整个产品的核心设计。

### 1. owner 私聊：全局控制面

owner 是运维配置的最高权限用户。

特点：

- 在配置中显式指定 `owner open_id`；
- 响应目录在 bot 的 responseRoot 下；
- 仍然拥有全局控制、配置和运维能力；
- 负责安装、配置、DSH Web 设置和全局运维；
- 不会被其他普通用户“抢走”。

配置示例：

```yaml
owners:
  - ou_owner

workspace:
  mode: per_conversation
  ownerPaths:
    ou_owner: /srv/project
```

owner 私聊不是“偷偷获得最高权限”，而是管理员在配置里明确授予的控制面。

### 2. other 私聊：独立上下文

非 owner 用户私聊机器人时：

- 每个用户一个独立 workspace；
- 每个用户独立 Session；
- 上下文、文件、任务互不共享；
- 适合让不同用户各自使用自己的 Agent 空间。

目录示例：

```text
$DSH_HOME/im-bot/workspaces/
  lark/
    ou_user_a/
    ou_user_b/
```

用户感知：

```text
我问机器人 → 它记得我的上下文
另一个用户问 → 完全独立
```

### 3. 群聊：群级上下文

机器人在群里被 @ 时：

- 以群为边界建立 workspace；
- 以群为边界建立 Session；
- 群成员共享群内上下文；
- 不同群之间互相隔离。

目录示例：

```text
$DSH_HOME/im-bot/workspaces/
  lark/
    oc_group_sales/
    oc_group_support/
```

默认只响应 @：

```yaml
group:
  privateGroups: []
```

`privateGroups` 可以配置“私聊式群”：不要求 @，但仍然是群级上下文。

## 模式对比

| 模式 | 工作目录 | Session | 主要用途 |
|---|---|---|---|
| owner 私聊 | responseRoot 下独立目录 | 每个 owner 独立 | 全局控制、运维、项目级操作 |
| other 私聊 | 每用户独立目录 | 每用户独立 | 普通用户独立使用 |
| 群聊 | 每群独立目录 | 每群独立 | 群内协作、群级上下文 |

设计目标：

```text
灵活：每个用户/群都有自己的上下文和文件空间
可控：owner 和管理员保留全局控制与监控入口
隔离：不同用户、不同群默认不共享工作目录
```

## 监控与配置入口

当前提供：

- DSH Web 的 **设置 → Lark 机器人 / 企业微信机器人 / QQ 机器人 / 钉钉机器人**；
- `/status`：当前会话的任务列表；
- `/stop <job-id>`：终止当前会话的后台任务；
- task JSON 状态文件：可由运维读取；
- channel 日志和 Host 日志。

设置页通过 DSH Web 同端口 API 读写：

```text
http://127.0.0.1:3080/
  → 设置 → Lark 机器人 / 企业微信机器人 / QQ 机器人 / 钉钉机器人
```

设置页只需要平台凭据和 Owner 标识；lark-cli 的凭据 profile 和 HOME 由插件内部管理。

Lark / 企业微信 / QQ / 钉钉四个机器人的设置页都提供「群聊响应方式」：默认 `mention` 只在 @ 机器人时回复，可改为 `all` 回复群内每条消息；也可以把特定群填进 `privateGroups` 当作私聊处理（不要求 @）。该配置按 channel 生效，不影响其他机器人或 DSH Web。各平台对群消息的投递能力不同：QQ 需要机器人权限支持 `GROUP_MESSAGE_CREATE`，钉钉需要机器人具备接收群内所有消息的权限，企业微信自建应用回调只推送 @ 机器人的群消息——平台不投递的消息，插件无法回复。lark-cli 消费者的 stderr 会写到 `$DSH_HOME/im-bot/bot-lark-consumer.log`，机器人身份解析失败、@ 未命中、事件流退出等信息都在里面。

每个机器人设置页顶部有实时状态和 **关闭 / 启动** 按钮：

- **关闭** 只断开这一个通道（Lark 结束事件订阅进程、企业微信关闭回调端口、QQ / 钉钉断开长连接），并把 `enabled: false` 写进该通道的设置文件；DSH 重启后不会自动重连。
- **启动** 用已保存的凭据重新连接；凭据不全时会提示先填写并保存。
- 关闭不影响其他通道，也不改已绑定的会话、workspace 和任务数据；owner 随时可以重新启动。
- 关闭只停止该通道的收发；已经在执行的任务不会被取消，但它们的回复在重新启动前发不出去。

owner 控制全局的方式是：

1. 决定 workspace 根目录和 owner 目录；
2. 决定哪些 open_id 是 owner；
3. 管理 App 凭据和 channel 配置；
4. 查看任务状态和日志；
5. 控制后台任务与插件生命周期。

注意：当前 `/status` 和 agent tools 默认按**当前会话**工作；跨会话统一任务大盘仍是后续能力。

## 架构

> 收到用户消息并开始处理前，Lark 通道会给这条消息点一个 **Get** 表情回应（`im reactions create`）；可在 task-orchestrator 配置里用 `ackEmoji` 改表情类型，设为空字符串关闭。需要应用具备添加表情回复的权限。

> IM 机器人为每次对话创建 Agent 时使用「模型」设置中的默认 provider / model（DSH 0.3 要求显式传入）；不单独维护按会话的模型选择。
> 新 Agent 会挂载「Agent 预设」里的默认 preset（bash / fs / web / skill 等工具都由 preset 提供），已记录的会话沿用其日志里的 preset。

```text
Lark / 企业微信
      │
      ▼
dsh-bot-lark / dsh-bot-wecom / dsh-bot-qq / dsh-bot-dingtalk
      │  IncomingMessage
      ▼
dsh-task-orchestrator
      │  Agent / Session
      ▼
DeepSeek Harness
```

### dsh-bot-lark

- Lark / Feishu 双品牌配置；
- lark-cli 事件消费；
- 私聊 / 群聊 / @ 判断；
- 文本、文件、图片、卡片发送；
- 撤回、更新、群事件；
- DSH Web 设置页；
- setup / doctor CLI。

### dsh-bot-wecom

- 企业微信回调服务器；
- 签名校验和 AES 解密；
- 文本、文件、图片发送；
- DSH Web 设置页；
- setup / doctor CLI。

### dsh-bot-qq

- QQ 官方机器人 WebSocket gateway；
- C2C 私聊、群聊 @ 消息；
- access_token 自动刷新和断线重连；
- 被动回复携带 msg_id；
- DSH Web 设置页；
- 当前发送支持文本，富媒体上传待补。

### dsh-bot-dingtalk

- 钉钉企业内部机器人 Stream 模式；
- AppKey / AppSecret 建立 Stream；
- 私聊和群聊 @ 消息；
- sessionWebhook 被动回复，OpenAPI 兜底；
- DSH Web 设置页；
- 当前发送支持文本，富媒体上传待补。

### dsh-task-orchestrator

- channel 无关；
- workspace 分配；
- default / branch fork 状态机；
- 5 分钟自动 fork，A 继续当前任务；
- 30 分钟 branch 进度；
- 取消、状态、任务持久化；
- agent branch_fork / branch_status / branch_cancel 工具；
- Host-like 原生 fork，CLI-like 使用 dsh-cmd-starter；
- 每会话最多 5 个 active branch；
- 会话级 scheduled.json；
- 到点拉起独立 dsh headless；
- Node 版 .lark_schedule_cli.js。

安装 Lark / 企业微信 bot 插件会带入 orchestrator。QQ / 钉钉 bundle 假设 profile 中已有一个 orchestrator；独立 QQ / 钉钉 profile 需要单独安装 `dsh-task-orchestrator`。

## 安装

### 1. 准备

- Node.js >= 24.9
- 可常驻的 DSH Host
- Lark / 飞书、企业微信、QQ 或钉钉机器人应用
- lark-cli（Lark）
- 可写的 workspace 和 state 目录

### 2. 选择品牌

插件支持：

```text
brand: lark    # Lark 国际版
brand: feishu  # 国内飞书
```

App ID / App Secret 必须和品牌一致；切换品牌需要重新用 lark-cli 初始化对应应用。

### 3. 安装一个 bot

```bash
dsh plugin --profile bot-lark add file:/path/to/packages/bot-lark
```

一个 profile 只有一个 `dsh-task-orchestrator`，可安装多个 `dsh-bot-*`。需要完全隔离状态的 bot 应用使用独立 profile / `DSH_HOME`。

### 4. 配置

```yaml
- id: bot-lark
  name: dsh-bot-lark
  config:
    owners: [ou_owner]
    group:
      privateGroups: []
    responseRoot: /srv/dsh-im/web/lark
```

### 5. 启动

```bash
dsh-bot-lark doctor
dsh --profile bot-lark
```

详细流程见 [docs/install.md](docs/install.md)。

## 响应根目录

每个 bot 有一个响应根目录：

```yaml
responseRoot: /srv/lark-bot/workspaces
```

所有会话的响应和文件都在这个目录下：

```text
/srv/lark-bot/workspaces/lark/oc_xxx/
/srv/lark-bot/workspaces/lark/ou_xxx/
```

模板 prompt 放在：

```text
/srv/lark-bot/workspaces/system_prompt.md
```

目录下还可以放：

```text
/srv/lark-bot/workspaces/base-env/
```

`base-env` 是初始化模板。other 私聊和群聊第一次创建自己的 workspace 时，会把 `base-env` 下的所有内容复制过去；owner 私聊不会复制。

每个会话目录会记录 `.im-bot-root`，Agent 的 system prompt 会读取该根目录下的 `system_prompt.md`。修改模板后，已有会话会在下一次 prompt 组装时读取新模板。

## lark-cli HOME 隔离

每个 Lark bot 由插件内部管理独立 HOME：

```text
$DSH_HOME/im-bot/bots/<appId>/lark-cli-home/
```

用户只需要填写 App ID / App Secret，不需要配置 profile 或 HOME。

已有默认 lark-cli 配置时，插件会在首次启动时把它复制到该 bot 的专属 HOME；之后事件消费、发送和 owner 查询都使用这个 HOME。

## 读取闸门

other 私聊和群聊的 Agent 会注册 `tools/pre-execute` 闸门：

- 只能访问当前会话工作目录；
- 拒绝其他会话、其他 bot、DSH state/logs/profiles、lark-cli HOME、bot.yaml、base-source 等路径；
- 检查 `read` / `write` / `edit` / `apply_patch` / `glob` / `grep` / `bash` / `run_code`；
- `lark-cli` 不允许读取其他 chat-id；
- owner 不受限制；
- DSH 原生 Web Agent 没有 `.im-bot-root`，不加载闸门。

闸门是 JS 实现，不依赖 Python。

## 上下文与隔离

- 所有模式都在 bot 的 responseRoot 下工作，owner 通过配置和 DSH Web 设置页控制全局；
- other 私聊按用户建 workspace；
- 群聊按群建 workspace；
- 默认不同会话不共享文件；
- 真正的进程/文件权限仍由 DSH profile、sandbox 和 permission policy 决定。

## 长任务 branch 与耗时参考

主 Agent 判断本轮预计超过 **5 分钟** 时，调用：

```text
branch_fork
```

fork 只复制当前已完成历史，创建 B 作为下一轮 active session；A 继续执行当前任务，不等待 B。

```text
A 继续执行当前任务
B 承接下一轮用户消息
5 分钟到自动 fork
每个会话最多 5 个 active branch
首轮没有 completed turn 时：清空 active session，下一条消息自然新建 B
```

首轮 fallback 会向用户发送：

```text
任务转后台处理（Job ID: ...）
```

每次 branch 完成会刷新会话目录下的：

```text
任务耗时参考.md
```

包含：

- branch 样本，最近 50 次；
- 中位数、p90、最长耗时；
- 按任务类型（分析报告、数据采集、工程执行等）的 p50/p90；
- 下一次任务是否建议 branch fork。

首次满 10 条 branch、之后每满 50 条 branch，会启动一个新的 DSH headless session 做 LLM 归类。

## Branch fork 能力

```text
Host-like profile → 原生 ctx.sessions / ctx.agents fork
CLI-like profile  → dsh-cmd-starter >= 0.4.0 + --fork
```

`fork.required=true` 时，启动阶段检测失败会拒绝启动；设为 `false` 则禁用 branch，聊天和 schedule 继续。bot profile 与 fork profile 必须共享同一个 `DSH_HOME`。

## 常用命令

```text
/status                 当前会话任务
/stop <job-id>          终止任务
/schedule <秒数> <内容>  创建定时任务（写入 scheduled.json）
```

定时任务脚本：

```text
node .lark_schedule_cli.js add --type once --count 10 --command "..."
node .lark_schedule_cli.js add --type cycle --count 5 --interval 5 --command "..."
node .lark_schedule_cli.js list
node .lark_schedule_cli.js remove --id st_xxx
node .lark_schedule_cli.js clear --yes
```

到点后由 Host 在会话工作目录拉起一次性 `dsh --profile headless`，任务 prompt 包含命令和建议脚本，不占用聊天 session。

## final_answer 处理

Agent 的最终回复必须是：

```json
{"action": true, "reply_text": "...", "files": [], "images": [], "continue": false}
```

处理顺序：

1. 直接按整段 JSON 解析；
2. 尝试 Markdown code fence；
3. 尝试提取前后多余文字中的 JSON；
4. 仍失败时，在同一个 Session 发送格式纠正指令；
5. 格式纠正最多 2 次；
6. DSH 返回 context 超长或其他运行错误时，创建新 Session 重试一次。

## 开发

```bash
npm install
npm test
```

发布准备：

```bash
npm run release:prepare
```

生成 `dist/`，并把本地 `file:` 依赖改写为版本依赖。

## 当前边界

- 需要真实 Lark / 飞书、企业微信、QQ、钉钉凭据做端到端验证；
- Lark 在收到群解散/机器人被移出事件后，会取消该群的活动任务并删除群 workspace；启动时还会用群列表对账，清理离线期间错过的解散事件（需要应用具备获取群列表权限 `im:chat:readonly`）。其他平台的群移除事件尚未接入，需要手动清理；
- 跨会话统一任务大盘尚未实现；
- 设置页通过 DSH Web 同端口 API，不提供独立管理端口；
- 一个 profile 只有一个 orchestrator，可安装多个 channel；需要完全隔离时使用独立 profile / `DSH_HOME`。

## 相关文档

- [安装与初始化](docs/install.md)
- [架构](docs/architecture.md)
- [发布](docs/release.md)
