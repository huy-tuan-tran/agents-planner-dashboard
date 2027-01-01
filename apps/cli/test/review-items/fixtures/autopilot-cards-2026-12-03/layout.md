---
title: W8: where add-on code and docs live (per-app add-on folders, specs/core and specs/addons)?
---

## Question

Where does an add-on's code and documentation live?

## Context

Today one feature's code is spread over apps/server, apps/cli, apps/hooks, apps/web and packages/core, and its docs over several specs/ pages. A test (test/core/workspace-boundaries.test.ts) forbids an app from importing another app, and the hooks must start with no bun install. Core is not allowed to import an add-on, and a new test will enforce that.

- Layout A keeps each add-on inside each app: apps/server/src/addons/<name>/, apps/cli/src/addons/<name>/, apps/hooks/src/addons/<name>/, apps/web/ui/addons/<name>/, and shared logic in core.
- Layout B makes one top-level addons/<name>/ package with server, web, cli, hooks and test inside, a Bun workspace each.
- Docs: specs/core/ and specs/addons/<name>.md, and the AGENTS.md map grouped the same way.

## Options

- **Layout A, per-app add-on folders, with docs split into specs/core/ and specs/addons/ (recommended).** About 50k tokens for the docs plus the folder moves inside each phase. No new workspaces, no config changes, the boundaries rule and the test grouping keep working. One add-on is spread over four or five folders.
- **Layout B, one package per add-on.** About 2x the code-move cost of A (roughly 150k tokens more). Each add-on is one folder, easy to delete. It breaks the rule that apps never reach into another app, needs N new workspaces and path entries, and changes the web build roots.
- **Layout A now, B later if there are more than ten add-ons.** Same cost as A now. A already isolates each add-on's files by name, so a later move to B is mechanical.

## Recommendation

Take the first option. The docs split is the same in every case. Next action: confirm, and each phase moves one add-on's folders and its spec page together.
