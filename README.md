# dsh-im-bot-plugin

English | [中文](README.zh.md)

`dsh-im` connects Lark/Feishu, WeCom, QQ and DingTalk to DeepSeek Harness
0.4. One package adds **IM机器人** to the Web sidebar and includes all four
channels, a shared task orchestrator and the Owner configuration Skill.

## Quick start

Use Node.js 24.9 or later with npm, the `dsh` CLI and a working DSH Web
profile. From this checkout, run

```bash
npm ci
npm test
node bin/dsh-im.js install
```

Restart DSH Web and open **IM机器人 → 管理** for the desired platform.
Save its credentials, Owner identity and response root, then start the
channel. All channels are initially off.

The default `web` profile serves chat and administration together, normally
on port 3080. Installation alone leaves the service stopped or running as it
was. To run a separate Web profile on port 3090, use
`node bin/dsh-im.js start --profile im`. See
[installation](docs/install.md) and [local packaging](docs/release.md).

## Identity and access

**Identity determines permissions and directories. Each conversation gets
its own capabilities.**

- An explicitly configured Owner can manage the bot from a private chat.
  The `dsh-im-config` Skill loads a fresh, redacted settings summary on demand.
- Other private chats have separate workspaces and sessions. Each group
  shares one workspace and session, including when an Owner speaks there.
- IM prompts, tools, workspace rules and access checks apply to the
  corresponding IM Agents. Native Web chats keep their own behavior.

## Web administration

Each channel has a start/stop control. Stopping it persists `enabled: false`
without deleting tasks, files or session bindings. The settings API uses
the same Web server under `/api/im-bot/`. Authenticated administrators can
view chat history, manage experts and grants, and change model settings.

IM follows the current Web model and reasoning effort by default. Overrides
can apply to all IM chats, one channel, or one chat type on that channel.
In **主 Agent** or an Owner private chat, you can also set a model for
one private user or group. These settings take priority over chat type.
Group messages always use the group selection, even when sent by an Owner.
Provider credentials stay in DSH. For delegated work, the main Agent can use
a matching authorized expert or an on-demand general subagent.

## Channels

| Channel | Transport and replies |
| --- | --- |
| Lark / Feishu | `lark-cli` event stream, message replies, cards, images, files and group lifecycle events |
| WeCom | Signed and encrypted application callback, text, files and images |
| QQ | Official WebSocket gateway, token refresh and replies tied to the incoming message |
| DingTalk | Stream connection with AppKey and AppSecret, session webhook and API replies |

Group replies default to `mention`. The `all` option handles all group
messages delivered by the platform. Lark, QQ and DingTalk can also exempt
specific groups from the mention requirement. QQ requires
`GROUP_MESSAGE_CREATE` access and DingTalk requires permission to receive
all group messages. WeCom application callbacks deliver group mentions.
QQ and DingTalk support text and Markdown replies without media uploads.

## Tasks and sessions

- A task can release the foreground queue on request or after five minutes
  in one round. The original session continues in the background. A new
  message can use a [native fork](docs/architecture.md#native-branch-handoff)
  or a fresh session.
- Up to five branches run per conversation. The bot reports progress every
  30 minutes by default. Use `/status` and `/stop <job-id>` in that chat.
- Successful branches contribute to a rolling 50-job duration report.
  Classification first runs at 10 completions, then at 50, 100, 150 and so on.
- Each workspace has a `.im_schedule_cli.js` helper and a `scheduled.json`
  task list. The scheduler checks every minute and starts an independent
  headless DSH session for each due job.

See the [architecture](docs/architecture.md) and
[Web and Owner guide in Chinese](docs/im-web.md).
