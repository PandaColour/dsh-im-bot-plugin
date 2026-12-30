# Lark bot

The Lark channel runs inside the shared `dsh-im` plugin.

## Setup

1. Create an internal Lark app with the bot capability.
2. Enable message and group event subscriptions.
3. In IM机器人 → Lark / 飞书 → 管理, save the app credentials and Owner identities.
4. Start the bot from that page. The plugin manages its lark-cli profile.

The task orchestrator creates a workspace per conversation under its configured
`responseRoot` on the first message.

`groupReplyOn` is `mention` by default (reply only when the bot is @
mentioned) and can be set to `all` (reply to every group message). Groups in
`privateGroups` never require an @ mention.

## Commands

- `/status` lists tasks for the conversation.
- `/stop <job-id>` cancels a running background task.
