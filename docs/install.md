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
- DSH Web and the dsh CLI on PATH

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

Install `lark-cli`:

```bash
npx @larksuite/cli@latest install
```

### WeCom

- Self-built application
- Message callback URL
- Corp ID, corp secret, agent ID, callback token, EncodingAESKey
- Server reachable by WeCom for the callback path

## 2. Install the bundle

```bash
npm ci
node bin/dsh-im.js install
```

By default, `dsh-im` and `dsh-im install` install into the web profile without starting a server. Restart DSH Web. For a separate Web-based profile run `node bin/dsh-im.js start --profile im`.
The new profile initializes its model configuration from Web on first creation.
See [local npx installation](im-web.md).

## 3. Configure and verify

Open **IM机器人** in the Web sidebar. Use **管理** to enter platform
credentials, configure owners and the response directory, save, then start
the desired channel. All channels are initially off. IM follows the current
profile's default model until you choose an override. No new provider is required.

QQ uses the official WebSocket gateway. DingTalk uses Stream mode.
Neither requires a public callback URL.

## 4. Commands and schedules

- `/status` lists tasks.
- `/stop <job-id>` cancels a branch task.
- `/schedule <seconds> <instruction>` writes a workspace `scheduled.json`; the Host launches a headless DSH process when due.

The orchestrator exposes `branch_fork`, `branch_status`, and `branch_cancel` to agents when the DSH tools service is loaded.

## 5. Branch fork capability

- Profiles with `agents.createFromData` and `sessionQuery.observeSession` support native branching without an extra plugin.
- CLI branching requires `dsh-cmd-starter >= 0.4.0` with a working `--fork` flag in `fork.profile`. DSH 0.4 requires a compatible build of the starter. The published starter package `0.4.2` only supports DSH 0.3.
- `fork.required: true` refuses startup when neither capability exists.
- `fork.required: false` keeps chat running when branching is unavailable.
- `fork.strategy: off` disables branch even when native services are available.
- The bot profile and fork profile must share `DSH_HOME`.

## 6. Notes

- Settings are served from the DSH Web port; do not expose the Web UI to Lark users.
- Keep App Secret in lark-cli/DSH credentials, not in source control.
- Back up `orchestrator.json` and the workspace root.
- One profile has one orchestrator and may host multiple channels. Use a separate profile/DSH_HOME when complete state isolation is required.
