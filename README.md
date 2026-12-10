# dsh-im-bot-plugin

DeepSeek Harness IM bot plugins.

## Packages

| Package | Role |
|---|---|
| `dsh-bot-lark` | Lark/Feishu channel, admin page scaffold, setup CLI |
| `dsh-bot-wecom` | WeCom channel, admin page scaffold, setup CLI |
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
- setup/doctor CLI scaffolds;
- static admin page scaffolds.

Not yet complete:

- full settings form persistence;
- agent-facing direct tools;
- schedule integration;
- media/file/card outbound;
- live DSH profile installation verification.

The repository is intentionally a first vertical slice, not a finished
marketplace release.
