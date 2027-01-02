# Coding utilities

A single bundle of coding utility components for DeepSeek Harness. It currently ships `prune-comments-and-docs`, the skill that removes comments and docs that only restate the code, keeping only information that code and tests cannot convey.

## Install

1. Enable **Custom plugin indexes** under **Plugins → Experimental plugins**.
2. Add the index in **Discover**: https://raw.githubusercontent.com/OJII3/dsh-plugins/main/index.json
3. Install this bundle from **Discover**, or use **Plugins → Add plugin** with the absolute path to this directory, then enable the inserted `prune-comments-and-docs` row.

## Migrating from prune-comments-and-docs

The standalone `prune-comments-and-docs` plugin (`@ojii3/dsh-plugin-prune-comments-and-docs`) has been replaced by this bundle. Disable and remove the old plugin before enabling this bundle: both register the same `prune-comments-and-docs` skill provider, so they cannot be enabled at the same time.

## prune-comments-and-docs

The bundle inserts a `prune-comments-and-docs` row and ships the component at the `@ojii3/dsh-plugin-coding-utilities/prune-comments-and-docs` subpath export. After enabling, use `/prune-comments-and-docs` or ask the agent to use the skill.
