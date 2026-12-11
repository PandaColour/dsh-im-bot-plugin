# dsh-im-bot-plugin

English | [中文](README.zh.md)

DeepSeek Harness IM bot plugins.

## Packages

| Package | Role |
|---|---|
| `dsh-bot-lark` | Lark/Feishu channel, local admin form, setup CLI |
| `dsh-bot-wecom` | WeCom channel, local admin form, setup CLI |
| `dsh-task-orchestrator` | Channel-neutral session/task state machine |

Installing a bot package installs and activates `dsh-task-orchestrator`.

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
- per-conversation workspace directories;
- default → branch with foreground timeout;
- branch/direct progress and cancellation;
- JSON task state;
- DSH Agent runtime adapter;
- setup/doctor CLIs;
- native DSH Web Settings section for Lark/WeCom plus localhost admin API;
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
