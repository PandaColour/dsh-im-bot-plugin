# dsh-im-bot-plugin

English | [中文](README.zh.md)

DeepSeek Harness IM bot plugins for Lark/Feishu, WeCom, QQ, and DingTalk.

## First design principle

> **Identity determines permissions and directories; capabilities are mounted per conversation.**

- Identity: owner, other, group, and native DSH Web are distinct.
- Permissions and directories follow that identity.
- Prompt sections, the read guard, branch/schedule tools, and workspace policy
  are mounted on a specific Agent or conversation.
- IM-only behavior does not leak into native DSH Web Agents.

## Packages

| Package | Role |
|---|---|
| `dsh-bot-lark` | Lark/Feishu channel, DSH Web settings, setup CLI |
| `dsh-bot-wecom` | WeCom channel, DSH Web settings, setup CLI |
| `dsh-bot-qq` | QQ official bot WebSocket channel, DSH Web settings |
| `dsh-bot-dingtalk` | DingTalk Stream bot channel, DSH Web settings |
| `dsh-task-orchestrator` | Channel-neutral session/task state machine |

A Lark or WeCom bot package activates `dsh-task-orchestrator`. QQ and DingTalk
bundles expect one orchestrator to be active in the profile; a standalone
profile for either must install `dsh-task-orchestrator` separately. One profile
has one orchestrator, but may host multiple channel packages.

## Current capabilities

Channels:

- Lark/Feishu event consumer and sender, including recall/update/group events and
  workspace cleanup when a group is disbanded or the bot is removed (plus startup
  reconciliation against the bot's chat list);
- WeCom callback server with signature and AES verification, text/file/image send;
- QQ official WebSocket gateway with access-token refresh and passive replies;
- DingTalk Stream bot with AppKey/AppSecret authentication, private/group @ messages, and sessionWebhook replies.

Orchestrator:

- per-conversation workspace and session binding;
- owner / other / group identity handling;
- read guard for other/group Agents;
- final_answer parsing, same-session correction, and fresh-session retry;
- 5-minute branch fork with A continuing the current task and B taking the next turn;
- native Host fork or CLI `dsh-cmd-starter >= 0.4.0` fork;
- up to five active branches per conversation;
- branch status/cancel tools and 30-minute progress;
- per-workspace `scheduled.json`, one-minute scan, and one-off headless DSH execution;
- Node `.lark_schedule_cli.js` schedule tool;
- branch-only duration statistics and LLM classification at 10/50 branch milestones.

Settings are served by the DSH Web server at `/api/im-bot/lark`,
`/api/im-bot/wecom`, `/api/im-bot/qq`, and `/api/im-bot/dingtalk`. There is no separate management
port. Each settings section starts with a live status row and a **Stop / Start** button; stopping
disconnects only that transport and persists `enabled: false`, so the next DSH start leaves it off
until you start it again.

Every bot's settings section has a **Group reply mode** setting: `mention` (the default,
reply only when the bot is @ mentioned) or `all` (reply to every group message). A group listed
in `privateGroups` is always treated as private-style and needs no mention. Platform limits still
apply: QQ must be allowed to receive `GROUP_MESSAGE_CREATE`, DingTalk must be allowed to receive
all group messages, and the WeCom self-built app callback only pushes @-mentioned group messages.

QQ and DingTalk currently send text; rich-media upload is not implemented.

## Quick start

```bash
npm test
npm run release:prepare
dsh plugin --profile web add file:/absolute/path/to/packages/bot-lark
```

See [docs/install.md](docs/install.md) for prerequisites and initialization.
See [docs/architecture.md](docs/architecture.md) for boundaries.
