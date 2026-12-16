# Lark bot

Installs the Lark channel and the shared task orchestrator.

## Setup

1. Create an internal Lark app with the bot capability.
2. Enable message and group event subscriptions.
3. Configure `profile` and `owners` in the plugin row.
4. Start the DSH Host.

The task orchestrator creates a workspace per conversation under its configured
`workspace.root` on the first message.

`group.replyOn` is `mention` by default (reply only when the bot is @
mentioned) and can be set to `all` (reply to every group message). Groups in
`group.privateGroups` never require an @ mention.

## Commands

- `/status` lists tasks for the conversation.
- `/stop <job-id>` cancels a running background task.
