# dsh-plugins

A collection of plugins for DeepSeek Harness (DSH), published through a custom plugin index.

## Plugins

- [`@ojii3/dsh-plugin-prune-comments-and-docs`](plugins/prune-comments-and-docs/README.md) — adds the `prune-comments-and-docs` skill.

## Install from the plugin index

1. Open **Plugins**.
2. Under **Experimental plugins**, turn on **Custom plugin indexes**.
3. Open **Discover** and choose **Add index source**. If the Discover tab already has an index source, open **Manage index sources…** and choose **Add**.
4. Enter `https://raw.githubusercontent.com/OJII3/dsh-plugins/main/index.json`.

The index lists every plugin in this repository. DSH installs a plugin only after you confirm its source.

## Install a local plugin directory

Open **Plugins**, choose **Add plugin**, and enter the absolute path to a plugin directory, such as `/home/ojii3/src/github.com/OJII3/dsh-plugins/plugins/prune-comments-and-docs`. Relative paths are not accepted. After the installation finishes, choose **Enable now**.

## Development

Each directory under `plugins/` is a DSH bundle package whose patch inserts a Host plugin row. Install the workspace dependencies with `bun install` and run the type check with `bun run typecheck`.

Pushes to `main` that change `plugins/**`, `scripts/**`, `package.json`, or `bun.lock` trigger the **Update plugin index** workflow. The workflow regenerates and commits `index.json`. You can also run it manually from the **Actions** tab; manual runs execute only on `main`, so select `main`.

GitHub Actions dependencies are pinned in `.github/workflows/actions.lock` by `gh actions-lock`. Install it with `gh extension install github/gh-actions-lock`, then run `gh actions-lock` after changing an action reference in a workflow and commit the workflow and lockfile. To update an action to a newer release, change its ref in the workflow and rerun `gh actions-lock`.

To update the index locally, commit plugin changes first, run `bun run build:index`, then commit `index.json`:

```sh
bun run build:index
```

The generator fails when an included plugin directory has uncommitted or untracked changes, so `index.json` always describes committed plugin files. Do not edit `index.json` by hand.
