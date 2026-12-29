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

## Web integration

One `dsh-im` package adds **IM机器人** to the Web sidebar. It includes all four
channels and one task orchestrator. Each channel can follow the IM default
or override its model and reasoning effort. By default, IM follows Web.
Use Web settings for credentials and provider configuration.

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
- background handoff on request or after five minutes in a round. A concurrent message gets a fork. Otherwise a successful job restores its original session.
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

Native branching works with DSH `0.3.0-rc.5` and `0.4.0-alpha.1`. The new
Agent inherits stored history through the last completed turn, keeps the
conversation's identity, workspace and preset, and uses the channel's current
model selection. See [branch behavior](docs/architecture.md#native-or-cli-branch-fork)
for the CLI requirements. Keep separate data directories when testing different
DSH versions because older hosts may be unable to read upgraded data.

```bash
npm ci
npm test
node bin/dsh-im.js install
```

By default, `dsh-im` and `dsh-im install` install into the web profile without starting a server. Restart DSH Web. To run a separate Web-based profile instead, use
`node bin/dsh-im.js start --profile im` (port 3090). See [installation](docs/install.md)
and [architecture](docs/architecture.md).
