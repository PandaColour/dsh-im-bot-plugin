# Architecture

> **Identity determines permissions and directories; capabilities are mounted per conversation.**


```text
Lark / WeCom
     │
     ▼
dsh-bot-<channel>          channel adapter + DSH Web settings surface
     │  IncomingMessage
     ▼
dsh-task-orchestrator      task state machine
     │  agent/session
     ▼
DSH Host (ctx.agents, ctx.sessions)
```

## Channel adapter

Each `dsh-bot-*` package owns one transport:

- receive platform events;
- verify the platform request;
- normalize messages;
- send text/files/cards;
- map platform conversation ids;
- expose a settings/status page;
- expose a setup/doctor CLI.

It does not own task state, 5-minute switching, or direct jobs.

## Task orchestrator

`dsh-task-orchestrator` is channel-neutral. It owns:

- conversation → session binding;
- workspace allocation;
- default, branch, direct task state;
- foreground timeout;
- progress messages;
- cancellation;
- task listing.

It works with an abstract runtime:

```js
runtime.start({ conversation, workspace, sessionId, text, direct })
runtime.cancel(sessionId)
```

The DSH adapter creates/resumes an Agent through `ctx.agents`, sends a
follow-up message, and resolves the task at `turn/end`.

## Managed lark-cli home

Each Lark bot derives its own lark-cli home under
`$DSH_HOME/im-bot/bots/<appId>/lark-cli-home`. Existing default lark-cli
configuration is copied once when the app matches. Runtime and setup commands
always set `LARK_CLI_HOME` and the app-id profile, so multiple bots do not share
credentials or event-bus state.

## Response root and prompt template

Each bot has its own response root. Conversation workspaces live below it,
and `system_prompt.md` at the root is injected into each Agent prompt. The
per-conversation `.im-bot-root` marker points back to that root.

`base-env/` under the response root seeds new other/group workspaces. Its
contents are copied on first initialization only; owner workspaces are not
seeded.

## Workspace allocation

The orchestrator creates a directory on the first message of a conversation:

```text
workspaceRoot/
  lark/
    oc_group/
  wecom/
    user_or_chat/
```

`mode` can be `shared`, `per_principal`, or `per_conversation`.
Owner paths are configured explicitly.

## State

Runtime state is stored under:

```text
$DSH_HOME/im-bot/orchestrator.json
```

The DSH session log remains the execution source of truth. The JSON store
contains only conversation bindings and task metadata. Writes use an atomic
temporary file + rename; no file lock is required for one Host process.

## Admin and schedule

Bot settings are served by the DSH Web server under `/api/im-bot/*`; no extra
management ports exist.

Schedules are stored in each conversation workspace as `scheduled.json`. The
Host scans due tasks once a minute and spawns one headless DSH process in that
workspace. The task prompt contains the command and the Node
`.lark_schedule_cli.js` suggestions. This is a one-off process, not the chat
Session and not a persistent independent session.

## Independent direct runner

Direct tasks are written to `$DSH_HOME/im-bot/direct/*.json` and executed by a
detached Node `direct_runner.js`. The runner heartbeats every 30 seconds; the
Host adopts live runners after restart, fails dead/stale runners, and sends
the final answer. Duration stats include branch and direct samples; a branch
milestone (first 10, then every 50) spawns a fresh headless DSH session for
category classification.

## Read guard

IM-owned Agents register a `tools/pre-execute` guard. It resolves the Agent's
session cwd, checks `.im-bot-root`, maps the session to its conversation, and
allows the owner through. Other/group Agents may only access their own
conversation directory; sibling conversations, DSH state/profiles, lark-cli
homes, and bot settings are denied. The guard covers filesystem tools, shell
commands, and chat-id selection in lark-cli. It fails open on internal errors
and never loads for Web Agents without an IM marker.

## Final answer handling

The runtime injects the final-answer format only into IM-owned Agents. It parses
whole JSON, fenced JSON, and embedded JSON. Invalid output triggers a
same-session correction follow-up (bounded); runtime errors create one fresh
session retry.

## Delivery state machine

```text
default
  ├── result before timeout → send by handler
  └── timeout
        → notify "运行时间长，智能体转后台继续..."
        → branch
        → final result by orchestrator
```

`branch` is a delivery state on the same DSH session, not a new process.

## One bot per profile

Each profile should install one `dsh-bot-*` package. A second bot in the same
profile would duplicate the orchestrator row. Use separate profiles and
`DSH_HOME` directories for multiple bots.
