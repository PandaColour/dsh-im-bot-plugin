# Install and initialize

This is the administrator workflow, not end-user instructions.

## 1. Prerequisites

### Server

- Node.js >= 24.9
- A persistent DSH home
- A process manager (systemd, Docker, pm2, launchd)
- Outbound access to the model provider and the selected IM platform

### DSH

- A working DSH Host profile
- Model/provider credentials
- Optional Web UI for one-time administration

### Lark

- Internal Lark/Feishu application
- Bot capability
- Message and group scopes
- Event subscriptions:

```text
im.message.receive_v1
im.message.recalled_v1
im.message.updated_v1
im.chat.member.bot.added_v1
im.chat.disbanded_v1
im.chat.member.bot.deleted_v1
```

- Group list permission (`im:chat:readonly`) so startup can reconcile workspaces for
  groups that disappeared while the Host was offline; without it, cleanup still runs
  from the group removal events above.
- Published application version
- App ID and App Secret
- Owner open_id values

Install and configure `lark-cli`:

```bash
npx @larksuite/cli@latest install
lark-cli config init --app-id cli_xxx --app-secret-stdin --brand lark
```

### WeCom

- Self-built application
- Message callback URL
- Corp ID, corp secret, agent ID, callback token, EncodingAESKey
- Server reachable by WeCom for the callback path

## 2. Install a bot plugin

Brand selection:

```text
brand: lark    # Lark international
brand: feishu  # Feishu China
```

The App ID and App Secret must belong to that brand.

For a local checkout:

```bash
dsh plugin --profile bot-lark add file:/path/to/packages/bot-lark
```

The bot package declares `dsh-task-orchestrator` as a dependency and its bundle
patch activates both Loader rows.

A profile has one orchestrator and may host multiple channel packages. The QQ and DingTalk
bundles expect the orchestrator to be present already; install
`dsh-task-orchestrator` separately for a standalone profile.

## 3. Configure

Edit:

```text
$DSH_HOME/profiles/bot-lark/cordis.patch.yml
```

Lark settings page: App ID, App Secret, brand, owner names. The lark-cli
credential profile and home are implementation details managed by the plugin.

```yaml
- id: bot-lark
  name: dsh-bot-lark
  config:
    owners: [ou_xxx]
    responseRoot: /srv/dsh/im-bot/web/lark
    group:
      privateGroups: []
```

Settings are served through the DSH Web server under `/api/im-bot/lark`,
`/api/im-bot/wecom`, `/api/im-bot/qq`, and `/api/im-bot/dingtalk`; no extra management port is opened.

Each bot row has a `responseRoot`. All conversation workspaces,
`system_prompt.md`, and `base-env/` live below it. `base-env/` is copied into
each newly initialized other/group workspace.

Workspace settings belong to the orchestrator row:

```yaml
- id: task-orchestrator
  name: dsh-task-orchestrator
  config:
    stateFile: /srv/dsh/im-bot/orchestrator.json
    workspace:
      mode: per_conversation
      root: /srv/dsh/im-bot/workspaces
      ownerPaths:
        ou_xxx: /srv/project
```

## 4. Start and verify

```bash
dsh-bot-lark doctor
dsh --profile bot-lark
```

Verify:

1. Private message to the bot.
2. Bot added to a group and @ mentioned.
3. A long task sends the branch notice after the foreground timeout.
4. `/status` and `/stop <job-id>` work.
5. In the bot's settings section, click **Stop** and confirm the channel disconnects; click
   **Start** to bring it back. The choice persists across a DSH restart.

## 5. Commands and schedules

- `/status` lists tasks.
- `/stop <job-id>` cancels a branch task.
- `/schedule <seconds> <instruction>` writes a workspace `scheduled.json`; the Host launches a headless DSH process when due.

QQ uses the official WebSocket gateway: install `packages/bot-qq` and ensure one task-orchestrator is active in the profile; set App ID / App Secret and owner openids in **Settings → QQ 机器人**. No public callback URL is needed.

DingTalk uses Stream mode: install `packages/bot-dingtalk`, set AppKey / AppSecret / robotCode and owner staffIds in **Settings → 钉钉机器人**. No public callback URL is needed.

The orchestrator exposes `branch_fork`, `branch_status`, and `branch_cancel` to agents when the DSH tools service is loaded.

## 6. Branch fork capability

- Host-like profiles (`ctx.agents` + `ctx.sessions`) use native fork; no extra plugin.
- CLI-like profiles need `dsh-cmd-starter >= 0.4.0` and the `--fork` flag in `fork.profile`.
- `fork.required: true` (default) refuses startup when neither capability exists.
- `fork.required: false` disables branch and keeps chat running.
- The bot profile and fork profile must share `DSH_HOME`.

## 7. Notes

- Settings are served from the DSH Web port; do not expose the Web UI to Lark users.
- Keep App Secret in lark-cli/DSH credentials, not in source control.
- Back up `orchestrator.json` and the workspace root.
- One profile has one orchestrator and may host multiple channels. Use a separate profile/DSH_HOME when complete state isolation is required.
