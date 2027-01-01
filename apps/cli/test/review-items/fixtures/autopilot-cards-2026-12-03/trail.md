---
title: Autopilot trail: a section in the task's dialog, git read by task id and merge range?
---

## Question

Where should the per-task "what autopilot did" trail live, and how far back should it read git?

## Context

What autopilot did on one task is spread over five places today, so following a task means visiting each:
- The Traces tab (`apps/web/ui/traces/`, built by `trace-tree.ts`): events grouped by trace id, not by task.
- The task's dialog (`apps/web/ui/task-board/TaskDialog.svelte`): shows the task and its comments, nothing about autopilot.
- Archived cards in the Done tab: "taken by autopilot: option X" and "Merged by autopilot: <sha>" (`specs/core/data-and-inbox.md`, "Autopilot: cap, verify, ticket and review" and "a merge into main"), with Reopen.
- The project banner's "What it took" (`AutopilotBanner.svelte`, `apps/server/src/addons/autopilot/autopilot.ts`): one line per take, no task thread.
- git log, `merge.ts` records and the peers' transcripts (Sub chats, `peer-link.ts`).

Three steps leave no card or no readable step list (`specs/roadmap/backlog.md`, "Autopilot traceability"):
- A peer's step-by-step work lives only in its transcript; the board keeps only its worker_done.
- A promise made only in chat lives only in the main session's resume note.
- A merge that `merge.ts` reverted by itself (its record was refused) leaves no card; only git shows it (f9a764f and its revert eb0850a, 2026-12-03).

Network-view writes are already traced (`traceNetworkAction` in `apps/server/src/router.ts`: action `network.request`, trace `tr_network`, no plan), so they exist as events but belong to no task.

The user asked for this on 2026-12-03. The backlog estimates about 50k tokens in all.

## Options

- **A section "Autopilot trail" in the task's dialog, read per task, git limited to commits that name the task id plus the task's merge range (recommended).** Adds one server read (cards, takes, trace events with the task as target, peer records, `git log --grep <task>` and the merge's range) and one list in `TaskDialog.svelte` and the review detail page. The Traces tab stays as it is. Network actions are left out, since they carry no task. About 45k tokens.
- A new "Trail" tab on the project and plan pages with a task picker. Same server read, plus a tab, its route in `tab-route.ts` and a task chooser. Roomier, but the trail sits away from the task. About 60k tokens.
- The Traces tab grows a per-task view (group by task). One place for traces and trails, but the Traces tab changes for everyone, and it is keyed by trace id, so a task that spans several traces needs a new join. Network actions could show as a row. About 70k tokens.
- Same as the first option, but git reads the whole branch history of the task, not only commits that name it. Catches a self-revert that forgot the task id, but is slower and can show unrelated commits. About 55k tokens.

## Recommendation

Take the first option. The task's dialog is where the user already looks when asking "what happened to this task", and a section there costs the least.
Reading git only by task id and merge range keeps it fast and fixed-argument, like the summary card's reads. A revert that names the merge sha is found through the range.
Leave the Traces tab as it is and leave network actions out for now: they can join later as one more row once they carry a task.
