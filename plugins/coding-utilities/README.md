# Coding utilities

A single bundle of coding utility components for DeepSeek Harness. It currently ships `prune-comments-and-docs`, the skill that removes comments and docs that only restate the code, keeping only information that code and tests cannot convey, `github-actions`, the skill for writing and maintaining GitHub Actions workflows with up-to-date action versions and locked dependencies, and `completion-report`, the skill for writing a completion report when a task changes code or repository state.

## Install

1. Enable **Custom plugin indexes** under **Plugins → Experimental plugins**.
2. Add the index in **Discover**: https://raw.githubusercontent.com/OJII3/dsh-plugins/main/index.json
3. Install this bundle from **Discover**, or use **Plugins → Add plugin** with the absolute path to this directory, then enable the inserted `prune-comments-and-docs`, `github-actions`, and `completion-report` rows.

## Migrating from prune-comments-and-docs

The standalone `prune-comments-and-docs` plugin (`@ojii3/dsh-plugin-prune-comments-and-docs`) has been replaced by this bundle. Disable and remove the old plugin before enabling this bundle: both register the same `prune-comments-and-docs` skill provider, so they cannot be enabled at the same time.

## prune-comments-and-docs

The bundle inserts a `prune-comments-and-docs` row and ships the component at the `@ojii3/dsh-plugin-coding-utilities/prune-comments-and-docs` subpath export. After enabling, use `/prune-comments-and-docs` or ask the agent to use the skill.

## github-actions

The bundle inserts a `github-actions` row and ships the component at the `@ojii3/dsh-plugin-coding-utilities/github-actions` subpath export. After enabling, use `/github-actions` or ask the agent to use the skill.

## completion-report

The bundle inserts a `completion-report` row and ships the component at the `@ojii3/dsh-plugin-coding-utilities/completion-report` subpath export. After enabling, use `/completion-report` or ask the agent to use the skill.
