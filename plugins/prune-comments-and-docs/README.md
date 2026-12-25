# Prune comments and docs

Adds the `prune-comments-and-docs` skill to DeepSeek Harness (DSH).

The skill removes comments and documentation that only restate the code. It keeps license notices, public API contracts, runbooks, and other information that code and tests cannot convey. The skill instructions are in Japanese.

## Install

Install it from the custom plugin index at `https://raw.githubusercontent.com/OJII3/dsh-plugins/main/index.json`:

1. Open **Plugins**.
2. Under **Experimental plugins**, turn on **Custom plugin indexes**.
3. Open **Discover**, choose **Add index source**, and enter the index URL.

Or install this directory directly: open **Plugins**, choose **Add plugin**, enter the absolute path `/home/ojii3/src/github.com/OJII3/dsh-plugins/plugins/prune-comments-and-docs`, and after the installation finishes, choose **Enable now**.

## Usage

After enabling, type `/prune-comments-and-docs` in a session or ask the agent to use the skill. The skill edits files only when invoked. By default it reviews the diff against `main` plus untracked files; pass a path to narrow the scope. Turning the plugin off removes the skill from sessions.
