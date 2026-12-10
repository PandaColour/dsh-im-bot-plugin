# Lark bot

Installs the Lark channel and the shared task orchestrator.

## Setup

1. Create an internal Lark app with the bot capability.
2. Enable message and group event subscriptions.
3. Configure `profile` and `owners` in the plugin row.
4. Start the DSH Host.

The task orchestrator creates a workspace per conversation under its configured
`workspace.root` on the first message.

## Commands

- `/status` lists tasks for the conversation.
- `/stop <job-id>` cancels a running background task.
