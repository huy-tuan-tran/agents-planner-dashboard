# The archive

Part of the dashboard specs (the index is [`../README.md`](../README.md)).
The one place that decides what is archivable and moves it: finished board tasks, done plans and archived review cards, by one rule with no count.
The user's words (2026-12-09): "should be a archive.ts core in specs and code structure", "dont fix by number, should be all in the lastest active month", "what if 1 month dont do anything and the lasted month is archive ?", "task shouldn't belong in 2 archive month, only end month" ([`../decisions.md`](../decisions.md)).
What an archived card and a board-archive file look like, the index, the logs and Prune are in [`data-lifecycle.md`](data-lifecycle.md); this page is the rule and the mover.

## The rule

- **Everything in the latest active month stays live.** The latest active month is the one month that ends at the project's LAST activity: from the same day one month before it, up to it (UTC; a day the earlier month lacks becomes that month's last day, so Mar 31 reaches back to Feb 28, or to Feb 29 in 2028). It is cut from the last activity and not from today, so a project idle for three months keeps its last month of work live and never shows an empty view; and a month in which nothing happened moves nothing new.
- **Archivable** is an item that is finished and last changed BEFORE the window starts (exactly at its start is still live; one millisecond older is archivable): a done task of a plan, a done plan, and an archived (closed) review card. An open, pending or picked-up item, a task that is not done, a verify or wildcard task, an ask, and anything waiting on the user or a session is never archived.
- **Each item goes to the month of its own last change, in one month only** (the end-month rule): a task's `updatedAt` to `board-archive/YYYY-MM.json`, a card's archive time to `done/YYYY-MM/`. A task done in October, sent back and done again in December is in the December file only.
- **Last activity** of a project is the newest time among its own folder and every plan and sub plan of it: the change time of every task (any status) in `plan.json` and `state.json`, the file time of every live card, and the archive time of every archived card. A plan outside a project and the global folder each stand alone. The archive's own work never counts as activity.
- **Never deletes.** A task keeps its full row in the month file, a card its file in the month folder; the board keeps a short row. Prune stays on the user's click or words ([`data-lifecycle.md`](data-lifecycle.md), "Prune").
- **A done plan** is a roll-up in the report (`plan <id>`, its done tasks), not a folder move: a plan with the status `done` has every task older than the window, so its tasks go by the task rule and the plan stays in the list under Done. Nothing on the page changed.

## Where it lives

| Part | Code |
|---|---|
| The rule, pure (the window, `isArchivable`, `archiveMoves`; in `storage/` because the mover below needs it and a storage module may not import `domain/`, `test/core/workspace-boundaries.test.ts`) | `packages/core/src/storage/archive-policy.ts` |
| The mover (`archiveGroup`, `archiveAll`, `restoreArchived`, `listArchived`, the groups and the last activity) | `packages/core/src/storage/archive.ts` |
| The writers it reuses, one home each | `storage/archive-index.ts` (the index, month folders, `moveCardFile`), `storage/board-archive.ts` (month files, short rows, `removeFromBoardArchive`) |
| The CLI | `apps/cli/archive.ts`; `plan.ts archive` runs the same rule on one plan's board |
| The automatic run | `apps/server/src/registry.ts` (`runArchive`: cards); `apps/hooks/src/daily-archive.ts` (the board, from the SessionStart hook) |

## When it runs

- **Who archives what.** The server archives cards, at its start and once a day (below). A registered main session's SessionStart hook archives the board's done tasks (and the cards of the same group) once per UTC day per project (the user's decision of 2026-12-10, [`../decisions.md`](../decisions.md)); `archive.ts run` and `plan.ts archive` do it on request.
- **The SessionStart hook step** (`apps/hooks/src/daily-archive.ts`, called from `session-start.ts`): only for a session the registry holds as a project's main session or a plan's session, it runs `archiveGroup` on that project's group (a plan outside a project: its own), one scope at a time, with the same writer and the plan lock as `archive.ts run`. The day stamp (`.runtime/archive-daily/<group>.day`, the UTC date) makes a second start the same day do nothing; a lock folder next to it (`<group>.day.lock`, taken without waiting) makes two sessions starting at once run it once. A budget of 3 s is checked before each scope: over it the run stops, writes no stamp and the next start finishes (every step is idempotent). An error is one stderr line and the hook still succeeds. It prints nothing into the session; every scope that moved something gets one `archive.run` trace line (actor `agent`, the session's id), as `archive.ts run` writes it. The stamp lives outside `.runtime/autopilot/`, which only the switch code writes.
- **At the server's start and once a day while it runs** (`runArchive`): the cards of every group, lossless and idempotent, one log line per group that moved something. It does **not** rewrite a board: `plan.json` is the agents' file and the server never writes it (`apps/server/AGENTS.md`), so the board part runs from the main session's SessionStart hook (above), `archive.ts run` and `plan.ts archive`.
- **Crash-safe in the style of the trace roll** ([`data-lifecycle.md`](data-lifecycle.md), "Logs"): the new place is written first and the old one dropped last, and a rerun reads what is on disk, so a stop at any step leaves every item in at least one place and the next run finishes it. A task's full row is written to its month file (atomic) before `plan.json` and then `state.json` get the short rows; a stop between the two files is healed by the next run (a short `plan.json` row with a full `state.json` row is shortened). A card is hard-linked into its month folder, the old name unlinked, then the index line written; a card in two folders (a stop after the link) loses the extra identical copy, a card whose index line names another month than its folder gets the line again, and a different file with the same name in the target month stays where it is and is reported. A second run moves nothing.
- The board part holds the plan's own lock (`.plan.lock`), as `plan.ts` does.
- **The board is re-read under that lock.** What was read before the lock may be stale, so `applyBoardArchive` archives only a row that is still `done`, not yet archived and with the same `updatedAt`, and writes the live row to the month file (a task reopened meanwhile keeps its full row). A `state.json` that exists but does not parse aborts the run before any write; a missing one is not created. `plan.ts` sending an archived task back removes its month-file copy in the same save. The hook waits for the plan lock only for what is left of its 3 s budget (`lockTimeoutMs`), then skips unstamped; its scope filter is by folder (`onlyFolder`), since a project and a plan may share an id in a hand-made folder.

## The command line

`bun $AGENT_PLANNER_HOME/apps/cli/archive.ts`, usage in its header:

| Command | What it does |
|---|---|
| `status [--plan <id> \| --project <id>]` | read only: per group its last activity and window, and per month and kind what would move |
| `run [--dry-run] [--plan <id> \| --project <id>] --trace <id\|new>` | moves it; `--dry-run` is `status`; every scope that moved gets an `archive.run` trace line |
| `list [--month YYYY-MM] [--plan <id> \| --project <id>]` | read only: archived tasks and cards, oldest month first |
| `restore <id> [--plan <id> \| --project <id>] --trace <id\|new>` | a task gets its full `plan.json` and `state.json` rows back (written before the archive entry goes), a card goes back to Pending review as the page's Move back to review does it (its outcome and reason are cleared); an `archive.restore` trace line; an id archived in two places needs `--plan` |

A restored task that is still older than the window is archived again by the next run; a `plan.ts` change gives it a new change time and keeps it live. `plan.ts archive [--dry-run]` takes no age (`--weeks` is refused).

## Tests

`packages/core/test/review-items/archive-core.test.ts` (the matrix of [`data-lifecycle.md`](data-lifecycle.md), case 11, with a fake clock, UTC and the zones `Asia/Ho_Chi_Minh` and `America/Los_Angeles`: Mar 31 against Feb 28 and Feb 29 of 2028, a month with no activity, a project idle for three months, the window edge, a task done twice, restore, a crash mid run, a second run), `apps/hooks/test/main-session/daily-archive.test.ts` (once a day, the lock, the window, errors, a non-main session, the budget), `e2e/review-items/archive-cli.test.ts`, `e2e/board/board-archive.test.ts`.
