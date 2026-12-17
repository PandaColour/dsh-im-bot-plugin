# Prepare a local release

```bash
npm ci
npm test
npm run release:prepare
npx --yes --package=./dist/dsh-im-0.1.0.tgz dsh-im install
```

This produces one npm archive for the CLI, Web client, four channels and
task orchestrator. Restart the target Web service after installation.
The release script recreates `dist/` and does not publish anything.
