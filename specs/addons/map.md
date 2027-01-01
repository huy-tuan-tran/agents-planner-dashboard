# The project Map

The `map` add-on ([`README.md`](README.md)): the project page's **Map** tab, the project's plans and tasks in time.
It is on by default.

## What it draws

**Map** (`#map`) draws the whole project in two views, switched by a **Tree / Lanes** toggle the browser remembers; with no remembered choice it opens on Tree, or on Lanes when its frame is under 640 px wide.
The tree's layout below is the user's choice of 2026-11-26 (smooth alignment wins over a true time ratio), kept unless they say otherwise.
**Tree** is a git-graph style timeline with a fixed label column at the left (it stays while the chart scrolls): one row per plan, newest first from the top (see "Row order" below), each row's label the plan's title with done/total (a link to the plan; a sub plan indented under its parent with a "└"); the project itself has no label there, since the page is the project's.
The axis runs newest to oldest, from the left: Today is at the left edge of the chart (right after the label column, so the Map opens showing today with no scroll) and the further right, the earlier (the user's choice of 2026-12-07); in this section "after" in time is toward the left.
The axis is in event order, not to scale: every event (a plan's start, a task reaching its status, a plan marked done, and now at the end) takes the next evenly spaced slot, so time with nothing in it is cut out and the chart stays evenly spaced (at least 12 px a slot; the chart scrolls when the frame is too narrow).
Along the top, a date marks the first slot of each day (its label to the right of the mark, over the earlier time), a time marks a slot whose hour changed once slots are 44 px apart or more, a dashed line marks a cut of more than 6 hours between two slots, and Today marks now (its label to the right of the line); the project is the trunk, the main line from the first event, at the right, to now, at the left.
Each plan is a branch in its own color: it drops straight down from the trunk at its start (the first record of its history file) to a dot that starts its row, runs along its row to the left and, when done, rises straight back to the trunk at its done, where a check circle stands on the main line, as a merge does in a git graph; an active plan runs to now with an open tip; a sub plan drops from, and merges back into, its parent plan's branch.
At the same moment a start comes before the tasks and a done after them, so a row's line always holds every node it has.
Each task is its own node in its own slot, never grouped, centered on its line where it reached its status and colored like the lanes' chips: a done task (small) when it was finished, a running one at its last start and one waiting on you since it was set waiting (larger, outlined); the project's own tasks are nodes on the trunk.
A done task with no time on record stands where its plan was marked done (an active plan's start), so a row's done nodes always add up to its done count; tasks not started are buds in one straight row after the line's end, to its left (left of Today on the trunk, which leaves room for them between the label column and Today; the first 5, then "+N"); drafts are left out.
**Zoom** (not stored; it survives the Lanes switch and new data): **−**, the level ("100%" is Fit), **+** and **Fit** beside the Tree / Lanes toggle, from 100% to 2400% of the slot spacing (rows and node sizes stay); Ctrl or Cmd with the wheel, or a trackpad pinch, zooms around the pointer, and with focus in the chart `+` or `=`, `-` and `0` zoom in, zoom out and fit.
Zooming keeps the slot under the pointer in place, and Fit and a new page start scrolled to the left edge, on today.
**Drag** the chart with the mouse (not on a link) to pan along the time axis; touch keeps the browser's own scrolling.
**Hover or focus** a plan's label or its own branch (its line, its drop and rise, or any of its nodes; not the empty rest of its row) to highlight it: a band behind its row, a thicker line and its label in the accent color, while the other plans fade; a node under the pointer grows and gets a ring.
Each node links to its task (a plan's task opens the plan page, a project task its dialog on the Tasks tab) with a tooltip naming the task, its status and when.
**Lanes** is the compact view: one lane per plan in the same row order (a sub plan's lane follows its root plan's; a done plan's is drawn quieter), then a "Project tasks" lane, each task a chip grouped by phase, the chips of a phase newest first (a task with no time on record after the timed ones; the project's own tasks keep their order, the lanes have no times for them).

**Row order** (the user's choice of 2026-12-07): the left label column and its rows run newest first from the top, so the top row is where the most recent thing happened, as Today is at the left.
A plan's recency is the latest of its start, its done time (when done) and its tasks' times, the same times the timeline places; a root plan also counts its sub plans, which stand under it, newest first among themselves; ties and plans with no time on record keep the server's order, after the timed ones.
The trunk stays on top and every plan's drop and merge still connect to it (or to the parent's row, which is always above its sub plan's).
The times come from each plan's `history.jsonl` (and its monthly files `history/YYYY-MM.jsonl`: the reader reads every month and takes the plan's start from the oldest, [`../core/data-lifecycle.md`](../core/data-lifecycle.md), "Logs") (or the file `historyFile` in `plan-meta.json` names, if inside the project), the project's own tasks' from the project's `history.jsonl`, and a plan's done time from its trace; a task's time is the last record that moved it into its status from another one, so an edit that keeps the status (a done task's spec edited later) does not move it; a missing file or a bad line only leaves those leaves without a time.

The plans and their tasks the Map draws (`map` in `GET /api/project`, at most `MAP_TASK_CAP` tasks a plan, `apps/server/src/payload.ts`) are core: the Now strip reads them too ([`../projects.md`](../core/projects.md), "Pages").
The times are the add-on's: each task's `at`, each plan's `startedAt` and `doneAt`, and `mapOwn` (the project's own tasks' times).

## What off means

- **Page:** no Map tab in the tab bar, no Map panel, and `#map` opens nothing (a hash for a tab the page does not have is ignored).
- **Payload:** `map` keeps its plans and tasks for the Now strip, with no `at`, `startedAt` or `doneAt`, and the snapshot has no `mapOwn`; no history file is read for it.
- It has no route, CLI command, hook line or skill section.

## How it plugs in

- Server: `apps/server/src/addons/map/` (`map-times.ts` reads a history file, cached by mtime and size; `map-payload.ts` builds the times); `payload.ts` asks `mapTimesOf` and `mapOwnOf` in `apps/server/src/addons/installed.ts`, which answer null while the add-on is off.
  Where a plan's history file is (`historyFileOf`) is core, `apps/server/src/history-file.ts`, since the task trail reads it too.
- Page: `apps/web/ui/addons/map/` (`ProjectMapTab.svelte`, `timeline-view.ts`, `map-view.ts`); `register.ts` registers the tab, `projectTabs` in `apps/web/ui/tabs/tab-route.ts` puts the registered tabs that are on after Plans, and `ProjectPage.svelte` draws each one's panel.

## Tests

`apps/web/test/addons/timeline-view.test.ts` and `map-view.test.ts` (the two views), `e2e/addons/project-map-times.test.ts` (the times in the snapshot), and the off pair `apps/server/test/addons/map-off.test.ts` (no times while off) and `apps/web/test/addons/map-off.test.ts` (no Map tab while off).
