# WeCom bot

The WeCom callback channel runs inside the shared `dsh-im` plugin.

## Setup

1. Create a WeCom self-built application and enable message receiving.
2. Configure the callback URL to point at this plugin's HTTP endpoint.
3. In IM机器人 → 企业微信 → 管理, save the application credentials, callback settings and Owner names.
4. Start the bot from that page.

The callback server listens on `host:port` and `path`. The task orchestrator
creates a workspace per conversation on the first message.

`groupReplyOn` accepts `mention` (default) and `all`. The WeCom self-built app
callback only pushes group messages that @ the bot, so both modes accept every
message WeCom delivers; receiving non-@ group messages depends on the platform,
not on a plugin-side filter.
