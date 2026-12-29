# Architecture

> **Identity determines permissions and directories; capabilities are mounted per conversation.**


```text
Lark / WeCom / QQ / DingTalk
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
- expose a DSH Web settings surface, including a live status row and a Start/Stop switch that
  disconnects only this transport and persists the choice in the channel's settings file;
- expose a setup/doctor CLI.

It does not own task state, 5-minute switching, or branch fork jobs.

## Task orchestrator

`dsh-task-orchestrator` is channel-neutral. It owns:

- conversation → session binding;
- workspace allocation;
- default and branch task state;
- foreground timeout and fork;
- branch binding to the next-turn session;
- progress messages;
- cancellation;
- task listing.

It works with an abstract runtime:

```js
runtime.start({ conversation, workspace, sessionId, text, fresh })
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
  qq/
    user_or_group/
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

Each conversation stores its schedules in `scheduled.json`. The workspace
CLI reads the UTF-8 body from stdin with `add --command -` before locking
the schedule file. The Host scans for due tasks once a minute and starts a
headless DSH process in the conversation workspace for each run.

Scheduled runs and branch duration classification pass the task body over
stdin with `-- -`. The system prompt still loads via `--patch`, and the
worker acknowledges startup on file descriptor 3. Lark sends text with
`--text=-` and interactive card JSON with `--content=-`.

## Native or CLI branch fork

At startup the orchestrator checks which services the profile provides.

- Profiles with `agents.createFromData` and `sessionQuery.observeSession` support native branching.
- For CLI branching, the orchestrator checks `fork.profile` for `dsh-cmd-starter >= 0.4.0` and the
  `--fork` flag. Both profiles must share `DSH_HOME`.
- Missing branch support prevents startup when `fork.required` is true. With
  `required: false`, handoff remains available and concurrent work can start
  with a fresh session. Explicit `strategy: off` disables handoff.

A native fork reads only the observation's stored event range and copies its
last completed turn prefix through `data.fork`. Live events appended after the
observation and cold-read recovery closers are excluded. The child retains the
source identity and preset, binds the requested workspace, and mounts its IM
prompt and tools through Agent setup. DSH `0.3.0-rc.5` and `0.4.0-alpha.1` share this
path. Both receive `mode: 'create'` because DSH 0.3 requires it.

The adapter releases the observation in all outcomes. After `createFromData`
accepts child data, the Agent registry owns its writer and failure cleanup.
Failed creation removes child identity/template bindings without retrying
another API or CLI. Already stored history may remain.

Handoff atomically persists the background job and its pending ID, then
releases the conversation lane. A successful unclaimed job restores its final
session and advances the idle clock to completion. A new message claims the ID
before awaiting a copy. Only then does a running job need a child, and its late
completion can no longer replace that child. Failed, interrupted and canceled
jobs cannot restore the session. Up to five active branches are allowed
per conversation. A read-only headless session classifies successful branch
jobs at 10 completions and each subsequent multiple of 50. It receives the
prior conclusion, newly completed jobs and their pre-trigger chat context.
Each workspace report uses up to 50 successful jobs ordered by start time.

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

## Branch state machine

```text
default A
  ├── result before timeout → send by A
  ├── branch_fork / 5-minute timeout
  │     → with history, bind B from A's last completed turn
  │     → without history, clear the binding so the next message creates B
  │     → release the foreground queue and send one notice with A's title and job ID
  │     → A continues and sends its result
  └── fork unavailable/failed/limit → A stays foreground and sends a delay notice
```

`branch` is A's task state; B is the next-turn active session. They are
different DSH sessions and B does not execute A's current task.

## One orchestrator per profile

A profile has one `dsh-task-orchestrator`. It may host multiple
`dsh-bot-*` channel packages. Use a separate profile/`DSH_HOME` when complete
state isolation is required. A standalone QQ profile installs the
orchestrator separately.
