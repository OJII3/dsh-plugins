---
name: completion-report
description: Write a completion report when a task changes code or repository state.
---

# Completion Report

When a task changes code or repository state, end your reply with the completion report block below. Skip the block for Q&A or investigation-only replies.

```markdown
## 変更内容

変更内容を箇条書きで

## 確認

確認したことを箇条書きで

## 状態

- **branch**: <head branch name>, or "なし: <reason>"
- **PR**: [#<number> <title>](<url>), or "なし: <reason>"
- **merge status**: <mergeable | blocked | merged | closed>, or "none: <reason>"
- **checks**: <k/n passed>, or "なし" if no checks exist
```
