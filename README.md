# dsh-plugins

DeepSeek Harness plugins.

## Plugins

- [prune-comments-and-docs](plugins/prune-comments-and-docs/README.md)
- [chatgpt](plugins/chatgpt/README.md)
- [fireworks-nexus](plugins/fireworks-nexus/README.md)
- [project-model-memory](plugins/project-model-memory/README.md)
- [multi-host-hub](plugins/multi-host-hub/README.md)
- [pwa-push](plugins/pwa-push/README.md)
- [mobile-sidebar](plugins/mobile-sidebar/README.md)

## Install

Enable **Custom plugin indexes** under **Plugins > Experimental plugins**, then add this index in **Discover**:

https://raw.githubusercontent.com/OJII3/dsh-plugins/main/index.json

## Development

`bun install`, `bun run build`, `bun run typecheck`, `bun run test`, `bun run build:index`. Plugin sources are TypeScript under `plugins/*/src`; tsdown builds the committed JavaScript under `plugins/*/lib`. Configuration-only bundles such as `chatgpt` have no source or build step. GitHub Actions updates `index.json` on `main`; Actions dependencies are locked with `gh actions-lock`.
