# dsh-im-bot-plugin

English | [中文](README.zh.md)

DeepSeek Harness IM bot plugins.

## First design principle

> **Identity determines permissions and directories; capabilities are mounted per conversation.**

- Identity: owner, other, group, and native DSH Web are distinct.
- Permissions and directories follow that identity.
- Prompt sections, the read guard, direct/schedule tools, and workspace policy
  are mounted on a specific Agent or conversation.
- IM-only behavior must not leak into native DSH Web Agents.

## Packages

| Package | Role |
|---|---|
| `dsh-bot-lark` | Lark/Feishu channel, DSH Web settings, setup CLI |
| `dsh-bot-wecom` | WeCom channel, DSH Web settings, setup CLI |
| `dsh-bot-qq` | QQ official bot WebSocket channel, DSH Web settings |
| `dsh-task-orchestrator` | Channel-neutral session/task state machine |

Installing a Lark/WeCom bot package installs and activates `dsh-task-orchestrator`. The QQ bundle assumes one orchestrator is already active in the profile; standalone QQ profiles must install `dsh-task-orchestrator` separately.

## Quick start

```bash
npm test
dsh plugin --profile bot-lark add file:/absolute/path/to/packages/bot-lark
```

See [docs/install.md](docs/install.md) for prerequisites and initialization.
See [docs/architecture.md](docs/architecture.md) for boundaries.

## Current scope

Implemented:

- channel adapter contract;
- Lark event consumer and sender;
- WeCom callback server and outbound sender;
- QQ official bot WebSocket channel;
- per-conversation workspace directories;
- default → branch with foreground timeout;
- branch/direct progress and cancellation;
- JSON task state;
- DSH Agent runtime adapter;
- setup/doctor CLIs;
- native DSH Web Settings sections for Lark/WeCom, served from the same Web port;
- Lark international (`lark`) and Feishu China (`feishu`) brand setting.

Also implemented:

- local settings forms with atomic JSON save and channel restart;
- agent-facing `direct_submit`, `direct_status`, `direct_cancel` tools;
- optional DSH `ctx.schedule` integration via `/schedule <seconds> <text>`;
- Lark text/file/image/card outbound;
- WeCom text/file/image outbound and encrypted callback verification;
- Lark recall/update/group event emission;
- release preparation that rewrites local dependencies to versions.

Environment-specific verification still needed:

- live Lark credentials and a running `lark-cli`;
- live WeCom application credentials and callback registration;
- a production DSH profile/version matrix.

A disposable DSH profile boot was used to verify that the bundle rows load
together; it intentionally had no live Lark or WeCom credentials.
