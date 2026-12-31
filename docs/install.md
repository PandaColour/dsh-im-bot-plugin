# Install and initialize

## Prerequisites

- Node.js 24.9 or later, npm and the `dsh` CLI on the service account's PATH
- DeepSeek Harness 0.4 with a working Web profile and model access
- A persistent `DSH_HOME`, which defaults to `~/.dsh`
- Network access to the chosen IM platform and model provider

Use a process manager such as launchd or systemd for unattended operation.
The service account must be able to write the profile, IM state and each
selected response root.

## Install the single package

From the project root, run

```bash
npm ci
node bin/dsh-im.js install
```

This installs `dsh-im` into `$DSH_HOME/profiles/web`. A bare invocation of
`dsh-im` also installs into `web`. The installer does not restart a service.
Restart an existing DSH Web instance, or run `node bin/dsh-im.js start`
if the service is stopped. The default port is 3080.

For a separate Web profile, use the following commands instead.

```bash
node bin/dsh-im.js install --profile im
node bin/dsh-im.js start --profile im
```

The `im` profile defaults to port 3090 and initializes its model settings
from Web when first created. Its IM settings and chat bindings live under
`$DSH_HOME/im-bot/im`. The two profiles can still share DSH resources in
the same home. Use separate homes and response roots for full separation.
Avoid connecting the same bot account in both profiles at once.

`start` installs the bundle if missing. To update an existing installation,
run `install` for the target profile and restart that service. The start
command also accepts `--port PORT` and `--no-open`. For local installation
with npx, see [Prepare a local release](release.md).

## Configure the channel

Open **IM机器人** from the authenticated Web sidebar. Select **管理** on
the platform row. Save the credentials, choose the Owner and check the
channel's `responseRoot` before starting the bot. Use a distinct writable
directory for each channel. All channels start disabled. Stopping one
persists that choice and leaves the other channels running.

### Lark / Feishu

Create an internal app with bot capability. Install `lark-cli` on the host
and ensure the service account can invoke it.

```bash
npx @larksuite/cli@latest install
```

Enable message and group permissions and subscribe to the events consumed
by the adapter.

```text
im.message.receive_v1
im.chat.member.bot.added_v1
im.chat.member.bot.deleted_v1
im.chat.member.user.added_v1
im.chat.member.user.deleted_v1
im.chat.disbanded_v1
```

- Grant `im:chat:readonly` for group reconciliation at startup. If the group
  list cannot be read, the bot still handles live removal events.
- Member events require `im:chat.members:read`. Grant reaction permissions
  to use the receipt emoji.
- Publish the application's changes. In Web, select the brand, supply App ID
  and App Secret and choose the Owner, preferably by the app's `open_id`.

Saving the credentials initializes an app-specific CLI home. Consumer logs
are in `$DSH_HOME/im-bot/<profile>/bot-lark-consumer.log`.

### WeCom

Use a self-built application and supply Corp ID, Corp Secret, Agent ID,
callback token and EncodingAESKey. Configure the callback URL in WeCom
and make the selected callback path reachable by the platform. Keep the
administration UI private.

### QQ and DingTalk

QQ uses an official WebSocket gateway with App ID and Client Secret.
DingTalk uses Stream with AppKey and AppSecret. These channels use outbound
connections and require no public callback URL.

## Verify

1. Check the channel's status in **IM机器人** and send a private test message.
2. In an Owner private chat, ask which model the bot uses for groups and
   which experts are enabled. The Owner Skill reads the current settings.
3. Send a group mention and verify the reply and separate workspace.
   Use `/status` in either conversation to inspect its own tasks.

The IM default follows Web. A channel or chat type can override the model
and reasoning effort. In **主 Agent**, you can also choose a model for a
specific private user or group. Configure providers and credentials in DSH.

## Tasks and operation

- `/stop <job-id>` cancels a task in the current conversation.
- `/schedule 60 --tool monitor.mjs Check service health` creates a repeating
  task with a one-minute interval. The script is optional. The scheduler
  hands the instruction and script path to DSH when the task is due.
- The workspace helper accepts UTF-8 task text on stdin. From a conversation
  workspace, `node .im_schedule_cli.js add --type once --count 10 --command - < task.txt`
  schedules a single run in ten minutes.
- An active background task releases the conversation queue. Concurrent
  messages use DSH's native session copy when available and otherwise
  start a fresh session. See [branch handoff](architecture.md#native-branch-handoff).

Keep credentials out of source control. Protect and back up
`$DSH_HOME/im-bot/<profile>` and the configured response roots.
See the [Web and Owner guide in Chinese](im-web.md).
