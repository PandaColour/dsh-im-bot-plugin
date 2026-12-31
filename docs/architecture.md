# Architecture

**Identity determines permissions and directories. Each conversation gets
its own capabilities.**

## Package and host

The `dsh-im` package runs in DSH 0.4. The default `web` profile and the
optional `im` profile both use the Web interface. One installation registers
the sidebar, the four channel adapters and one task hub for that profile.

```text
Lark / WeCom / QQ / DingTalk
              │
       channel adapters
              │ normalized messages
              ▼
           TaskHub
              ├── per-channel TaskOrchestrator → DshAgentRuntime → DSH Agents
              └── ScheduleManager → headless DSH tasks
```

The adapters authenticate with each platform, receive and normalize events,
map conversation IDs and send replies. The shared Web administration UI
uses authenticated routes under `/api/im-bot/`. Each channel's start/stop
control persists its enabled state independently. WeCom also needs an
inbound callback endpoint.

The task hub owns conversation-to-session bindings, workspace allocation,
task state, background handoff, cancellation and progress delivery. The
runtime creates or resumes an Agent through `ctx.agents`, sends a follow-up
and waits for `turn/end`. DSH's session log is the source of conversation
history used by the Agent.

## State and directories

Profile state lives below `$DSH_HOME/im-bot/<profile>/`.

| Path | Contents |
| --- | --- |
| `bot-<channel>.json` | Channel credentials and settings, including the response root |
| `models.json`, `main-agents.json` | IM and channel selections, chat-type defaults, per-account private user and group overrides, and ordered backup models |
| `session-policy.json` | Idle timeout settings |
| `orchestrator.json` | Conversation bindings, task records and message deduplication state |
| `history.sqlite` | Chat history for the Web viewer and Lark quote preferences |
| `extensions/<channel>/` | Event script, expert configuration and optional expert instructions |
| `bots/<appId>/lark-cli-home/` | App-specific Lark CLI configuration |

The plugin creates each file when needed. The task store writes through a
temporary file and an atomic rename. Use a single running service per
profile. The `web` and `im` profiles share DSH resources if they use the
same `DSH_HOME`.

Each channel supplies its own `responseRoot`. For example, if Lark uses
`/srv/lark-bot`, its files can look like this.

```text
/srv/lark-bot/
  base-env/
  user/system_prompt.md
  group/system_prompt.md
  lark/
    oc_example/
      .im-bot-root
      .im_schedule_cli.js
      personal_prompt.md
      scheduled.json
  state/prompts/oc_example/
    prompt.md
    worker.patch.yml
```

Workspace paths use `<responseRoot>/<channel>/<conversation-id>/`.
`base-env/` seeds new ordinary private and group workspaces once. Owner
workspaces skip this initialization. The `.im-bot-root` marker records
the response root. Template resolution trusts the channel configuration
and the bound workspace.

## Identity, prompt and access

Explicitly configured Owners have administrative access in private chats.
All group messages use the group's identity, including those sent by an
Owner. The access guard checks the current IM binding and marker before
applying workspace restrictions to ordinary private and group Agents.
It checks filesystem operations, paths in commands and cross-chat
`lark-cli` requests. The guard allows Owner private chats explicitly.
Unbound native Web Agents retain their original behavior. Keep DSH's
sandbox and permission policy configured independently of these checks.

The plugin loads `user/system_prompt.md` for private chats and
`group/system_prompt.md` for groups. A missing or empty template uses
the built-in default. The conversation's `personal_prompt.md` adds local
instructions. The current IM Agent receives its prompt sections, response
format and tools. The runtime keeps the same template for continuations
of one task and checks for changes on the next incoming request.

For Owner private chats the Agent can load `dsh-im-config`. The scoped
provider verifies the live task, account, identity and calling Agent on
each lookup. The catalog holds metadata only. Loading the Skill builds a
redacted summary from current settings.

## Model routing and delegation

The main Agent uses the first applicable model setting in this order.

1. Private sender ID or group conversation ID for the current bot account
2. Owner private, other private or group default on the current channel
3. Channel override
4. IM default
5. Web default of the current profile

Private chats use the authenticated principal ID, including for Owners.
Groups use the conversation ID regardless of sender or mention policy.
An individual override requires a model and uses that model's default
reasoning effort if none is supplied. The authenticated Web editor and
the Owner's private `main_agent_manage` tool patch individual entries by
ID. Deleting an entry restores the chat-type selection. The Owner Skill
summary shows counts and the current Owner chat's primary selection
without enumerating IDs. Model settings leave identity, grants, workspace
and the channel's shared backup list unchanged.

Eligible failures reported by DSH's `agent/request-finish` can trigger
the next configured backup. Retries are limited to avoid replaying work
with side effects. A different provider can receive the session context
during failover.

The Web editor and Owner management tools share each channel's expert
registry. The caller's grants determine which experts can run. A fixed
model or reasoning effort takes priority. Unconfigured experts and temporary
`@general` subagents use DSH's native selection settings. The main Agent
can request a permitted model, otherwise DSH's child default or the parent
model applies. Experts can inherit the ordered backup list, specify their
own list or disable backups with an empty list. General children can
read specific ordinary files via `read` and `read_image` only. Their
backups must belong to the shared list and pass the live DSH grant check.

The IM profile claims each delegated job in `expert-claims.sqlite` using
the bot account, conversation and triggering message plus the expert ID
or normalized general task. The store keeps bounded redacted receipts.
An unconfirmed claim blocks replay after restart. After DSH's own retries
finish, a model failure can wake the same child at idle. The child keeps
its tool receipts and suppresses repeated file mutations. Uncertain
external effects stop recovery. Route changes are sent to the originating
chat. Owner configuration summaries show observed model changes for the
latest delegated job in that Owner DM. Format correction cannot run tools.

## Native branch handoff

A foreground task can call `branch_fork` or reach its five-minute
per-round timeout. A conversation can have up to five active branches.
At capacity the task stays in the foreground and sends a delay notice.

```text
Session A running
  ├── finishes in foreground → send result
  └── handoff → persist background task and pending ID
         ├── release foreground queue and send one notice
         ├── A succeeds first → restore A if still unclaimed
         └── new request arrives first → claim ID and start B
                 ├── copy completed history from A when possible
                 └── otherwise start B with a fresh session
```

Handoff itself never waits for a history copy. A successful unclaimed
branch advances the idle clock to completion. A new request claims the
pending ID before awaiting a copy. Once claimed, A can finish and send its
result without overwriting B's binding. Failed, interrupted and canceled
tasks cannot restore their sessions.

For a live session, `sessionQuery.observeSession` supplies a stable view of
the persisted events. The adapter finds the last completed turn boundary,
calls `data.fork` and creates the child with `agents.createFromData`.
Later events and synthetic recovery closers stay outside the copy.
The child keeps the source identity, workspace and preset and receives
the current IM prompt, tools and model selection. The adapter always
releases the observation. Creation failures clear child bindings.

If the native services or a completed turn are unavailable, the copy
fails, or the session is ineligible for reuse, B starts fresh. This
also lets the first turn move to the background.

A read-only headless session classifies successful branches at 10
completions and each subsequent multiple of 50. It receives the previous
conclusion, new samples and their pre-trigger chat context. Each workspace
report uses up to 50 completed branches ordered by start time. Durations
include time spent in the foreground.

## Scheduled work

Each workspace has a `scheduled.json` file and a `.im_schedule_cli.js`
helper. The helper reads UTF-8 instructions from stdin with `add --command -`.
The CLI and scheduler use a shared lock for file updates. `hit_count`
counts down to the next run. Repeating tasks use a single `interval` in
minutes.

The scheduler scans once a minute by default and queues up to four
concurrent headless runs. A queued or running job cannot be queued again
in that workspace. Each run executes in the conversation workspace.
The task instruction can identify an optional `tool` script, which the
DSH Agent can invoke when useful.

Scheduled runs and duration classification send their task body over
stdin with `-- -`. The system prompt loads via `--patch`. Per-chat startup
coordination protects `prompt.md` and `worker.patch.yml` until the worker
acknowledges startup on file descriptor 3 or exits. Lark also accepts
long text via `--text=-` and card or rich-text JSON via `--content=-`.

## Final answer handling

Only IM Agents receive the final-answer format. The parser accepts a JSON
object, a fenced JSON block or one embedded in surrounding text. Invalid
output can trigger up to two corrections in the same session by default.
Eligible first-round runtime failures can retry once in a fresh session.
Tasks with side effects or active background work have stricter replay
limits.
