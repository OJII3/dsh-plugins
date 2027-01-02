---
name: prune-comments-and-docs
description: Remove unnecessary comments, docstrings, READMEs, and docs. Delete explanations that only restate the implementation, along with change history, commented-out code, argument descriptions that duplicate types, completed planning documents, and similar material, keeping only information that cannot be derived from code and tests. Use after finishing an implementation, when reviewing comments, or when trimming overly verbose AI-written prose.
---

# Prune Comments and Docs

Keep only the information in comments and documentation that cannot be derived from code. The goal is for readers to be able to trust both the code and the documentation.

The criteria are based on pstack's no-comments / Comment Sicko and extended to documentation. Delete anything that does not fit the keep list. When in doubt, delete both comments and documentation. Keep documentation only when it contains information that cannot be obtained from code or git, and report why you kept it.

`MUST KILL` is a mandatory item: remove the comment and then rewrite the target symbol so its intent is clear without the comment. Do not explain non-obvious behavior in our own code with comments; treat it as `MUST KILL`.

## Scope and exclusions

The scope includes:

- Line comments and block comments in code
- API comments such as docstrings, JSDoc, and GoDoc
- READMEs, files under docs/, design notes, ADRs, and CONTRIBUTING
- Comments in configuration files and scripts

Do not edit the following:

- Generated files, vendored code, and lockfiles
- Full license texts and third-party notices
- Test assertion messages and log strings. Do not delete them; use them in place of comments.

## Keep criteria

Keep only these four kinds of comments:

1. License and copyright notices and directives required by tools (such as `prettier-ignore` and generated-file markers)
2. Doc comments that define the contract of a public API, limited to constraints that types cannot express: units, value ranges, the meaning of null, side effects, thrown errors, thread safety, and so on. Do not keep paraphrases of argument names or types.
3. Non-obvious behavior forced by an external dependency, platform, protocol, or vendor specification that we cannot change. Include a reference. Non-obvious behavior in our own code does not belong here.
4. Links to issues, RFCs, or specifications that explain constraints that cannot be expressed in code.

Keep only these three kinds of documentation:

5. Contracts and procedures users need to complete their work without reading the code: installation, first launch, usage, public API reference, migration steps, operational runbooks, and security or compliance requirements. Do not include explanations that can be reconstructed from the code or `--help`.
6. Design decisions that cannot be reconstructed from code and git: why the structure is what it is, which alternatives were rejected, and constraints imposed from outside. This includes ADRs that still constrain the current design.
7. Executable examples that verify the above, maintained as tests or samples.

## Delete criteria

- Paraphrases of the implementation: restating function names, step banners such as `// if`, `// return`, and `// 1. ...`, and sequential explanations of the process.
- Commented-out code, unused branches, and dead implementations that might be used later.
- Change history: when someone changed what, and explanations that things used to be a certain way. That is in git.
- TODOs and FIXMEs without an owner or ticket. If they describe a current constraint, move the constraint into code, types, tests, or lint before deleting the comment.
- Descriptions of arguments and return values that the types already express.
- `IMPORTANT`, `do not remove`, `too risky`, `fine for now`, and long justifications. Follow named symbols and dependencies to check the evidence that they still hold. Even with evidence, delete the comment if it does not fit a numbered keep criterion.
- Comments that explain non-obvious behavior in our own code. Treat them as `MUST KILL` and name the target symbol to make self-evident through renaming, extraction, or adding types or tests.
- Comments that briefly paraphrase what was deleted. They are a loophole for keeping the same information.
- Documentation that duplicates code: file trees, lists of types or endpoints, tables that can be generated from code, duplicate quickstarts, overviews with no decisions, and AI-written summaries.
- Completed plans, specifications, and checklists. Delete them if they do not constrain current behavior. Leave necessary history to issues or git.
- For lint or type suppressions that protect correctness or safety, check the rule. If the rule is correct, remove the suppression and fix the affected symbol with the smallest change. Even if you cannot fix it, do not count it as a keep; report the target symbol and a proposed fix as an unresolved `MUST KILL`. Keep the suppression only when the rule itself is wrong or style-only.
- Documentation duplicated in multiple places. Choose one canonical location to keep and delete the others. Check indexes and links before deleting.

## Procedure

1. Determine the scope. By default, use the diff against the base branch (main) and untracked files. If the user specifies a path, follow that scope. If you have just written code, have a reviewer in a separate context that did not write the changes, such as a subagent, make the judgments. If that is not possible, reread from a perspective other than the author's and write the external justification for each keep.
2. List the comments and documentation in scope, read the surrounding code and tests, and then make judgments.
3. Classify each item as keep, delete, or `MUST KILL`. For each keep, record the number of the criterion applied. For each delete, record what already carries the same information. For each `MUST KILL`, record the target symbol and a proposed fix.
4. Verify the claims of each keep candidate. For `do not remove` claims and external constraints, follow the symbols, dependency specifications, and issues. Even with evidence, delete the comment if it does not fit a numbered keep criterion. Do not keep non-obvious behavior in our own code; treat it as `MUST KILL`.
5. Delete. If the fix for a `MUST KILL` is small and within scope, fix the root cause by renaming, removing unnecessary arguments, using the real API, or adding types or tests. If it is out of scope, delete only the comment and report the target symbol and proposed fix.
6. For constraint comments, express the constraint with the cheapest of types, runtime checks, tests, or lint, and then delete the comment. If expressing it is out of scope, report the constraint as unexpressed.
7. Verify. Run build, test, and lint. If you deleted documentation, check links from READMEs, docs indexes, package metadata, CI, and websites. If public API docs are generated, check the generated output as well.
8. Report. For each file, state the number of deletions, the items kept, the criteria applied, the external justification, the target symbols and proposed fixes for `MUST KILL`, any unexpressed constraints, and the verification you ran.

## Additional checks when deleting documentation

- Could external users read this document as a contract? Deleting documentation for public APIs, CLI flags, configuration keys, file formats, or migration steps breaks users.
- After deletion, is the same information available from the code, types, tests, `--help`, or generated artifacts?
- If the information is merely outdated, update it instead of deleting it. If it should be moved, move it to one place and delete the original.
- Do not summarize deleted content and rewrite it elsewhere. That reproduces duplication.

## Things not to do

- Do not delete public API contracts, license notices, or operational procedures under the guise of "comment pruning".
- Do not edit generated files, vendored code, or lockfiles.
- Do not expand refactoring that changes code behavior as a side effect of deletion.
- Do not keep comments you are unsure about. Delete anything that does not fit a numbered keep criterion, even if there is evidence.
- Delete documentation you are unsure about. The exception is documentation that external users may read as a contract, such as public APIs, CLI flags, configuration keys, file formats, and migration steps. Even then, do not accept it as a keep; leave it undeleted and report it as unresolved.

## References

- [pstack no-comments](https://github.com/cursor/plugins/blob/main/pstack/skills/no-comments/SKILL.md)
- [pstack Comment Sicko](https://github.com/cursor/plugins/blob/main/pstack/agents/comment-sicko.md)
