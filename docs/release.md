# Release

Development packages use a local dependency:

```json
"dsh-task-orchestrator": "file:../task-orchestrator"
```

Build release copies with version dependencies:

```bash
npm run release:prepare
```

This writes `dist/<package>` with `dsh-task-orchestrator` rewritten to
`0.1.0`. Pack and publish those directories, or point a local profile at them.

Do not publish the development package manifest with its `file:` dependency.
