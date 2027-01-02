---
name: github-actions
description: Write and maintain GitHub Actions workflows.
---

# GitHub Actions

## Action versions

When writing or updating a workflow, check that every `uses:` action is on the latest version. Do not skip this check for basic actions such as `actions/checkout`. Verify the latest release upstream; do not rely on memory. Use release refs such as `@v4` rather than pinning commit SHAs manually.

## Lock dependencies

Manage GitHub Actions dependencies with `gh actions-lock`:

- After adding workflows or changing `uses:` dependencies, run `gh actions-lock` and commit `.github/workflows/actions.lock`.
- Run `gh actions-lock --relock` to update existing pins to current upstream commits.
- Do not hand-edit `actions.lock`.
- If `gh actions-lock` is not available, follow [references/missing-gh-actions-lock.md](references/missing-gh-actions-lock.md).
