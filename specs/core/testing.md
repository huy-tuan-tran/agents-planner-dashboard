# Tests

Part of the dashboard specs (the index is [`README.md`](../README.md)).

## Running them

```
bun run test:changed                # 1. while working and after a task: the tests that reach what changed, each with its reason (seconds)
bun run test:changed --since HEAD^1 # 1. after a merge: the same, for the commits of the merge too (--since main on a branch)
bun run test:feature <feature>...   # 2. the unit tests of the named features (board, plans, verify, review-items, comments, docs, main-session, core, ...)
bun run test:e2e-feature <feature>...  # 3. the e2e tests of the named features
bun run test:unit                   # 4. every unit test, no feature argument; its one-line result is also written to <runtime dir>/test-full.txt (a failing run adds its failing tests below it)
bun run test:e2e                    # 5. the whole e2e regression, no feature argument
bun run test                        # 6. test:unit + test:e2e in one run with one summary (the chat engine tests are not included)
bun run test:chat-engine [feature...]   # the chat engine's contract tests against the real Agent SDK (needs the pinned SDK)
bun run test:list                   # the features and their files
bun run test:explain [path...] [--since <ref>]   # the same selection, one line per test with its reason (runs nothing)
```

Run them from this folder, the dashboard code repo.

| Moment | Command | Runs |
| --- | --- | --- |
| 1. While working, and when a task is finished | `bun run test:changed` | The tests that reach what changed (see "Selection by what changed"), in parallel, usually in seconds. Never any other e2e test than a changed one, bar the payload e2e tests when `apps/server/src/payload.ts` or `types.ts` changes (see "Selection by what changed"). After a merge or on a branch: `--since HEAD^1` (`--since main`), the same selection over the range `<ref>...HEAD` plus the working tree. |
| 2. While working on one to three features | `bun run test:feature <feature>...` | The unit tests of the features named; a feature is required (none, or an unknown one, exits 2 with the `test:list` hint). |
| 3. After a change to one to three features' flows (with level 2) | `bun run test:e2e-feature <feature>...` | The e2e tests of the features named; a feature is required. |
| 4. In the background while a merge card waits for the user, and before a plan is done | `bun run test:unit` | Every unit test, and a one-line result written to `<runtime dir>/test-full.txt` (`pass|fail <n> files <HEAD sha> <time>`). A failing run keeps, after that first line, each failing test as `(fail) <describe> > <name>  (<file>)` with its first error line below, 20 at most and then a `+N more` line (read from bun's junit report, written to a temp file while the console output stays live; `test/runner/failures.ts`, `test/core/failure-lines.test.ts`). A passing run stays one line. It takes no feature: `test:unit <feature>` exits 2 and points at `test:feature`. |
| 5. A major change is finished (a refactor, a dependency or toolchain change), and before a plan is done | `bun run test:e2e` | The whole e2e regression. It takes no feature: `test:e2e <feature>` exits 2 and points at `test:e2e-feature`. |
| 6. The moments of level 5, when you also want the unit run | `bun run test` | `test:unit` + `test:e2e` as one run with one summary: exactly the unit and e2e files of the layout (`test/core/groups.test.ts` fails when a test file is in neither group). The chat engine tests are not included. |
| The end of a chat engine phase, and before merging | `bun run test:chat-engine [feature...]` | The chat engine's contract tests (`e2e/<feature>/<topic>.chat-engine.ts`), against the real Agent SDK. The SDK is optional, so no other command runs them; without the pinned SDK this command fails and prints the one install command. |

- A timing test can fail under load and pass alone, so `merge.ts`'s test step reruns only the failing files: when its test run fails it runs each failing file once more by itself (`bun test --timeout 30000 <file>`, serially), passes only if all of them pass and notes `rerun: <files>` in the record; a failure that repeats still aborts the merge (`specs/addons/autopilot.md`, "merge.ts").
  The rerun is the safety net, not the fix: a test waits for a condition (`waitFor`, polling with a generous limit) instead of sleeping a fixed time, and a rate-limit refusal is proved by two requests sent in the same tick (`Promise.all`), so the gap between them is the server's and a busy machine cannot stretch it, or against a spawned server whose clock stands still (`packages/test-support/stopped-clock.ts`).
- `bun run test:changed -- <path>...` runs the selection for the paths given instead of what git shows, which helps when other agents share the checkout.
  A path may be written as `x`, `./x` or in full; one outside the repo, or one that is neither on disk nor known to git (a deleted file still is, in the index or in `HEAD`), exits 2 with the path named (`givenFiles` in `test/runner/select.ts`; tests: `test/core/changed-selection.test.ts`, `e2e/core/changed-runner.test.ts`).
- **Two speeds** ("the best implement speed while still have fully coverage test, dont let test be a bottle neck for implement"; [`decisions.md`](../decisions.md), 2026-12-08):
  the inner loop is `test:changed`, which runs only the tests the change reaches and finishes in seconds; the full unit run still happens, but never on the path a session waits on.
  The tests are flow tests: a flow a user or a CLI sees (a route, a command, a page interaction) has a test that walks it, and a change selects the flow tests that pass through the changed files ("the user: dont force full code be tested and reached, just test flow"). A new test is written for a flow a change adds or alters, not to cover every file or line, and a file no test reaches is not a problem to fix.
  The full unit run (`bun run test:unit`) is started where the work already waits: in the background (the session's own `run_in_background` Bash, not a process of the repo's own) while a merge card waits for the user, and before `plans.ts status <plan> done`; its result line goes on the card or into the done evidence.
  The ladder, smallest first ("level 3 = test:e2e-feature <f1> [f2 f3], level 4 = test:unit"): 1 `test:changed`, 2 `test:feature`, 3 `test:e2e-feature`, 4 `test:unit`, 5 `test:e2e`, 6 `test`. A change to one to three features' flows runs levels 2 and 3; level 4 is the background run while a merge card waits; level 5 is for a major change or before a plan is done. Every run ends with its elapsed time, and `test:explain` names the smallest levels that cover a change.
  `test:e2e` stays for a major change and before a plan is done.
- **Selection by what changed.** Every selected test file has a reason that ties it to a changed file, printed by `test:explain`:
  `changed itself` (a changed test file, an e2e one too), `imports <file>` (directly, or `through N steps`; the import graph of `.ts` and `.svelte` files, `test/runner/deps.ts`), `reads <file>` (a unit test that names a CSS, HTML or other non-TypeScript file, or a component, by path or quoted file name, or a doc listed in `DOC_READERS`), and `feature group of <file>` (only when no test imports or reads the file: the feature's unit tests in the changed file's own workspace).
  `scans <folder>` (a unit test that walks a source folder with `readdirSync` or `Bun.Glob` without importing its files, so no import reaches it: the `SCANNERS` registry in `test/runner/deps.ts` maps each to the folders it scans, e.g. `dashboard-urls.test.ts` to `apps/web/ui`, `workspace-boundaries.test.ts` to `apps` and `packages/core/src`; a changed code file under a scanned folder selects it, a doc never does). A new test that walks a folder adds its entry.
  `a test file changed: repo-rule test` (the `REPO_RULE_TESTS` in `test/runner/deps.ts`: `groups.test.ts` and `workspace-boundaries.test.ts`, which walk every test file to enforce where code and tests live and which no import reaches): any added, moved, renamed or changed test file, unit or e2e, selects both, besides itself.
  Cross-app selection happens only through a real import (a `packages/core` file imported by a server test); the feature group never crosses an app.
  The import graph comes first: a `packages/core` file selects the tests that import it, not every unit test.
  Documentation (any `*.md`, `specs/`) selects no test by itself, only the test that reads it: `test/core/specs-commands.test.ts` for `README.md`, `specs/**` and `skills/**/*.md`, `test/library/specs.test.ts` for the library spec, the toolbox and `SKILL.md`; an `AGENTS.md` is read by none, so a docs-only change of guides runs nothing and exits 0.
  `apps/web/public/` assets run the tests that read them (`style.css`: the layout tests), else the `apps/web` tests.
- **When a full unit run is chosen** is a short fixed list, and the output names the reason (`Scope: full: <reason>`): the test runner or its config changed (`test/runner/`, `bunfig.toml`, `tsconfig.base.json`, `package.json`, `bun.lock`, `packages/test-support/setup.ts`), or `--full "<why>"`, where the why is printed.
  Besides those, the full run happens at the scheduled points above (a merge card waiting, before a plan is done).
  Anything else stays narrow: a changed code file that no test imports or reads selects nothing, with no warning and no wider run.
- `--since <ref>` takes `git diff --name-only <ref>...HEAD` plus the working tree; the ref is checked with `git rev-parse --verify --end-of-options <ref>^{commit}` (exit 2 when it is not a commit) and git runs without a shell.
  Without it, only the working tree is seen (`git diff HEAD` and untracked files), so after a commit or a merge use `--since HEAD^1` (the first parent) or `--since main`.
- e2e: the by-change selection runs no e2e test but a changed one, with one exception: an e2e test starts the server, a CLI or a hook, so no import reaches the product from it; the output says so.
  The exception is the server payload (imp-57, 2026-12-21): a change to `apps/server/src/payload.ts`, `apps/server/src/types.ts` or `packages/core/src/types/payloads.ts` selects the e2e tests of `PAYLOAD_E2E_TESTS` in `test/runner/deps.ts` (the ones that fetch `/api/projects`, `/api/storage` or the plan lists and compare whole objects, `e2e/projects/project-routes.test.ts` first), each with the reason `asserts the shape of the server payload that <file> builds`. The list is named, not derived (a derived rule matched every e2e file that calls `/api/state`); add a test to it when it deep-compares a payload object. A new waiting count once broke `project-routes` with `merge.ts` passing for that reason. Tests: `test/core/changed-selection.test.ts`.
- `bun run test:explain [--] [<path>...] [--since <ref>] [--full "<why>"]` takes the same arguments as `test:changed` and prints the selection, one line per test with its reason and a summary ("24 test files: 9 import a changed file, ...; full run: no"), without running anything, then the smallest unit and e2e levels that cover the change; it is the plan to read before a run, and the answer to "why did this test run".
  `bun run test:list` lists the features and their unit and e2e files.
- Every command runs `bun test --parallel` over explicit files: each file runs isolated, with a data folder of its own from the preload.
  The preload (`packages/test-support/setup.ts`) also gives each file an empty folder of worktree pointers (`DASHBOARD_WORKTREE_POINTERS_DIR`), so a run inside a peer's child worktree never reads that peer's real pointer; a test that needs a pointer names a folder of its own.
  Use the package scripts: a bare `bun test` without `--parallel` puts every file in one process and one data folder.
- Every command also passes one per-test timeout of 30 s (`--timeout`, `PER_TEST_TIMEOUT_MS` in `test/runner/run.ts`, the same value in the `test` package script) instead of bun's 5 s default, which tests that spawn git or a CLI overrun when two suites share the machine; no test file sets its own (`test/core/groups.test.ts`).
  It is the flag, not `[test] timeout` in `bunfig.toml`: bun 1.4 ignores that key.
- A docs-only change (`DOC_ONLY` in `test/runner/groups.ts`) runs only the docs' command-line check (`test/core/specs-commands.test.ts`).

Tests are split into **unit** tests, which import modules and call them in the same process, and **e2e** tests, which spawn the server, a CLI or a hook.
Both are grouped by **feature**, and the folder says both: unit tests sit next to the code they test (`packages/core/test/<feature>/`, `apps/<app>/test/<feature>/`, and `test/<feature>/` for repo-wide checks), e2e tests in `e2e/<feature>/`.
The web unit tests (`apps/web/test/<feature>/`) test the pure view and logic modules of `apps/web/ui/<section>/` and the guards on the front-end files; the feature is the one `test/runner/groups.ts` maps that section folder to, and what a page looks like and does is checked in a real browser, not here.
The features, and the source paths whose change runs each one's unit tests, are `FEATURES` in `test/runner/groups.ts`; a test sits in the folder of the feature it protects, and the code tests share is `packages/test-support/`.

## What each file covers

### board

- `packages/core/test/board/plan-drift.test.ts`: the drift rules (also a plan's `project` field naming no project, or carried by a sub plan) and the subagent reader.
- `packages/core/test/board/concurrency.test.ts`: atomic writes and file locks.
- `apps/cli/test/board/plan-store.test.ts`: the `plan.ts` helpers: ready tasks, status mapping, `state.json`, history, the verify log and the plan markdown.
- `apps/cli/test/board/plan-edit.test.ts` and `plan-scope.test.ts`: the pure helpers behind structural edits, glob selectors and cross-plan references.
- `e2e/board/plan-cli.test.ts`: `plan.ts` status, ready, spec, set and log.
- `e2e/board/plan-edit.test.ts`: structural edits through `plan.ts` (task add, edit, split, remove, rename, move, apply, markers, show, tasks, note, `--dry-run`) and the trace rules.
- `e2e/board/plan-scope.test.ts`: strict and wildcard tasks, cross-plan references and glob selectors through `plan.ts`.
- `e2e/board/plan-workflow.test.ts`: `plan.ts set` with several ids, `start`, `finish`, `task add --status`, and the drift report in `status`, `drift` and both hooks.
- `e2e/board/concurrency.test.ts`: several writers at once (parallel `plan.ts set`, parallel `--register-main`).
- `apps/web/test/board/header-view.test.ts` and `header-missing-plan.test.ts`: the plan header's decisions: the live indicator, the update check, the headline and progress, the attention banner, the Review chip, the comment bar's jump, the plan bar, and what the titles say for a plan the server does not know.
- `apps/web/test/board/task-board-view.test.ts`: the task board and the task dialog: drafts, status pills and their jumps, phase groups (open work first, done phases folded) and rows, and the detail of one task.
- `apps/web/test/board/overview-view.test.ts`: the Overview tab: the plan status table, the working tree, the findings and the activity log.
- `apps/web/test/board/plan-doc-view.test.ts`: the Plan document tab: where a plan comment points, which block or source line shows it, and what a click on a line number does.

### plans

- `packages/core/test/plans/plans.test.ts`: plan folders and the session registry (one main session per plan, crash takeover).
- `packages/core/test/plans/plan-removed.test.ts`: how the server tells an open plan page that its plan is gone.
- `packages/core/test/plans/plan-cap.test.ts`: the plan cap's rules (the default, counting an eval round, refusing at the cap, raising a reached cap only on the user's answered question).
- `e2e/plans/plan-cap.test.ts`: `plans.ts cap` end to end (the default, only the plan's main session sets it, a reached cap raised only with an answered question item, a Complete with no note giving the round count the card recommends, a cap question naming none, or hiding its number in a link, an image, a URL or an HTML tag, refused at creation and at `--item`, a new verify card's default rounds); `e2e/harness-eval/run.test.ts` covers `run --plan` counting and refusing at the cap.
- `e2e/plans/plans.test.ts`: the reminder and Stop hooks across plans, the `--plan` CLIs, and plan routing on the server.
- `e2e/plans/plan-management.test.ts`: the page map and redirects, the task details in the payload, plans created on disk and drafts, done and delete, a status or title changed on disk, an open page told its plan was removed, that there is no task-creating and no plan-creating route, starting and stopping a session with a fake tmux, and the guards on all of it.
- `e2e/plans/plan-delete-cli.test.ts`: `plans.ts status done|delete|deleted|restore`, the blockers and the registry cleanup.
- `e2e/plans/reopened-gate.test.ts`: `plan.ts start|finish|set` refusing a task whose autopilot choice the user reopened until its card is answered.
- `e2e/plans/plan-done-session.test.ts`: `plans.ts status <plan> done` ends the plan's registration, another status leaves it, and an entry that still holds peers is kept.
- `e2e/plans/subplan.test.ts`: sub plans: creating and linking, finishing the parent task, who works a task, drift, the root plan's main session, and the server.
- `e2e/plans/init.test.ts`: `init.ts` against a throwaway project (print-only by default, `--write-settings`, bad paths).
- `e2e/plans/init-skills.test.ts`: `init.ts` links the skills of `PROJECT_SKILLS` into the project, lists the links in `.git/info/exclude` once, and leaves an existing path alone with a warning.
- `e2e/plans/init-upgrade.test.ts`: `--write-settings` upgrades the dashboard's old hook commands in place (and drops one the event already runs), print-only lists them, other hooks stay untouched.
- `e2e/plans/init-project.test.ts`, `init-project-check.test.ts`, `init-project-refusals.test.ts` and `init-project-safety.test.ts`: `init.ts --project` ([`setup/projects-and-repos.md`](../setup/projects-and-repos.md), "A project across repos"): what it writes in the home and the members, `--dry-run`, reruns and their notes, `--check`, `--discover`, every refusal and the safety cases (symlinked or oversized exclude files, a settings file changed during the run, single-repo mode refusing a project's repo, a skills folder linked into a tracked folder); `--check`'s docs paths (ok, missing, `..` and symlink escapes, none yet), its session-start preview and its note for an unlisted repo; a project set up without `--port` writes no `DASHBOARD_PORT` and passes `--check`.
- `e2e/plans/task-repo.test.ts`: `plan.ts` `--repo` on `task add|edit`, `apply` and `split`: the session's repo as the default, the refusals, `--repo ""`, and the repo in the listings.
- `apps/web/test/plans/plan-list.test.ts`: the plans page: which list a plan goes in, sub plans under their parent, each card's labels and the live indicator.
- `apps/web/test/plans/danger-zone.test.ts`: the danger zone: what the preview says before a plan is moved to `_deleted/`, and when the delete button may be pressed.

### verify

Verify tasks ([`plans-and-sessions.md`](plans-and-sessions.md#verify-tasks)).
- `packages/core/test/verify/verify-cards.test.ts`: the gate list and its hash, the locked gates, the loop limits, the results checks, what a recorded round does, and the answer matched against the user's words.
- `packages/core/test/verify/verify-board.test.ts`: the board lines: failures a card sent back, cards waiting on the user, and a requested card.
- `apps/cli/test/verify/plan-edit-cards.test.ts` and `verify-fingerprint.test.ts`: the structural edits a card takes or refuses, and the code fingerprint.
- `e2e/verify/verify-card.test.ts`: the card flow through `plan.ts` on a throwaway repository: the refusals, `start` and `spec`, partial results, a failing round, the unchanged-code stop with one question, the user's answer bound to their words, a passing round, and a round whose code changed while it ran.
- `e2e/verify/hooks.test.ts`: the reminder and Stop hook lines (blocking and warning kinds).
- `e2e/verify/plan-done.test.ts`: `plans.ts status done` refusing while a card is open or requested.
- `apps/cli/test/verify/fingerprint-repos.test.ts`: the code fingerprint over every repo a plan's tasks name.

### projects

- `packages/core/test/projects/projects.test.ts`: the project store: the folder layout, one id space with plans, membership (add, move, remove, a sub plan following its root plan, a field naming no project), delete and restore with the plans put back.
- `e2e/projects/projects-cli.test.ts`: `projects.ts` (every command and refusal, the `project.*` trace events in the project and the plan), `plans.ts list` tagging each plan's project, and `plan.ts drift` flagging a field that names no project.
- `packages/core/test/projects/project-sessions.test.ts`: the registry's `projects`: `mainSessionFor` in every case (a done plan's session that is not alive is none), `withoutPlanRegistration`, `projectRegistration` and its takeover rules, one session holding one role, a plan session naming its project, and the writers keeping `projects`.
- `e2e/projects/project-hooks.test.ts`: the four hooks for a project's main session and a plan session in a project (the SessionStart overview and lead line, reminders over the plans each handles with the per-plan block shown only when it changed, the Stop check over the same plans, SessionEnd), and a plan in no project keeping today's exact output; after `/clear` or `/resume` in the main session's terminal the new id takes the role, a fresh start there does not.
- `e2e/projects/project-sessions.test.ts`: `remind.ts --register-main --project`, one role per session, reminders and the takeover hint following `mainSessionFor`, the CLIs keeping and showing the project's main session, and the nudge, Complete and Send to agent now reaching the session that handles each plan.
- `packages/core/test/projects/project-docs.test.ts`: the doc moves a membership change plans: the whole folder and archive on add, the docs about the plan on remove and move, a taken name getting the plan suffix and `movedFrom`, names reserved across plans, an open comment refusing the change.
- `packages/core/test/projects/project-adopt.test.ts`: `planAdoption`: a live chat session, a parked one, a waiting item and a bad id.
- `e2e/projects/project-docs-cli.test.ts`: `docs.ts`, `pending.ts`, `comments.ts` and `close.ts` with `--project`, `docs.ts retarget --to-project`, and `project.docs-move` traces.
- `e2e/projects/project-docs-server.test.ts`: a doc image of a plan in a project read from the project folder (the old `docs/` returns `404`), comments routed to the target's inbox, and Complete reaching the project's main session only.
- `e2e/projects/project-adopt.test.ts`: `projects.ts adopt` (its dry run, a fixture umbrella with sub plans, docs and a registered main session, and the refusals).
- `e2e/projects/project-routes.test.ts`: `/api/projects`, `/api/project`, the project page route, the plan breadcrumb, the live project push, the project chat read, the project tmux session, the switches, the legacy plan-keyed chat host, and a sub plan's card on the project page carrying its comments, Complete and Send to agent now (to the root plan's session).
- `packages/core/test/projects/project-repos.test.ts` and `project-json-safety.test.ts`: `repos` and `context` parsing, the home, the session's repo, `--repo` resolution, and the project.json writers keeping every key under the membership lock.
- `e2e/projects/home-root.test.ts`: a member repo's session reading and writing the home's plan files, history and docs.

### review-items

- `packages/core/test/review-items/user-messages.test.ts`, `user-words.test.ts` and `ask-delete-requested.test.ts`: the ledger of the user's words (ids, signatures, a tampered line, day routing, retention, the cap, concurrent appends, the client key, comment revisions and tombstones, the page-then-hook dedup, one scope for every reader), the gate (every refusal and each action's allow path, a main-session message or a Brainstorm reply never passing, cancel, claims) and the `delete requested` status transitions; `apps/web/test/review-items/ask-delete-requested-view.test.ts`: its chip and place at the top of Brainstorm; `packages/test-support/user-says.ts` records a message of the user's for a CLI test (`--user-msg`).
- `packages/core/test/review-items/pending.test.ts`: the item format and the SQLite store.
- `packages/core/test/review-items/attachments.test.ts`: listing, labelling and resolving review-item images.
- `packages/core/test/review-items/working.test.ts` and `stuck.test.ts`: the "picked up" signal and stuck items.
- `e2e/review-items/pending.test.ts`: `pending.ts add`.
- `e2e/projects/autopilot-route.test.ts`, `apps/server/test/projects/autopilot-boundary.test.ts`, `e2e/review-items/autopilot-summary.test.ts` and `packages/core/test/review-items/autopilot-summary.test.ts`: the switch route (on, off, rate limit, `DASHBOARD_AUTOPILOT=off`), the summary card written at switch-off and at plan done (and a failed write at switch-off still turning it off, with `summaryError`), Move back to review marking a take reopened, and the source scan that only the server and the take and summary writers touch the switch file.
- `packages/core/test/review-items/session-summary.test.ts` and `e2e/review-items/session-summary.test.ts`: the `summary` item kind (filed, archived as read, never taken by autopilot) and the session summary (takes with the card's reason, decision log, a merged and an unmerged task, a running peer, the pause, plan-done and switch-off triggers, and no card while autopilot is off), plus `close-by-user.test.ts` for Complete on a summary.
- The summary's template, links, proof, Why, tests-excluded excerpts and re-render are in the same `session-summary.test.ts`; Lessons learned in `packages/core/test/review-items/session-lessons.test.ts`; the hostile link list in `apps/web/test/core/markdown-links.test.ts`; `--proof` in `apps/cli/test/review-items/autopilot-merge-run.test.ts`.
- `e2e/review-items/autopilot.test.ts` and `apps/cli/test/review-items/autopilot.test.ts`: `pending.ts add question --kind` and `autopilotDecision` (eligible and stop kinds, the card shape and hostile bodies, stop words, loop rule and burn caps, the switch reader against its trace event, the lock).
- `apps/web/test/projects/autopilot-view.test.ts`: the toggle, the confirm step, the banner text and the mark on a taken card.
- `apps/cli/test/review-items/autopilot-merge-run.test.ts` and `e2e/review-items/merge-cli.test.ts`: `merge.ts`'s steps in order through a fake runner (the merge left uncommitted until the checks pass, the `git merge --abort` at each failing step before the commit, the signed commit with `--title`, the signed revert and its fresh-branch advice on any answer but a kept merge, the restart only after it and again with `--force`, the eval line), the `--stop-kinds` and `--beyond` refusals (exit 2), the `## Beyond the request` section at the top of the record and the `beyond-request` wait, the CLI's refusal with autopilot off and its usage errors, and in a real repo with a stand-in gpg the abort that leaves main unchanged and the committed merge that a record does not keep, reverted.
- `packages/core/test/review-items/archive-core.test.ts` and `e2e/review-items/archive-cli.test.ts`: the archive rule and mover (the window from the last activity, Mar 31 against Feb 28 and 29, a month with no activity, a project idle three months, the window edge, a task done twice in one month file, restore, a crash mid run, a second run a no-op, three time zones) and `archive.ts status|run|list|restore`.
- `e2e/review-items/attachments.test.ts`: review-item images over the read-only route and in `pending.ts add`, and their caps.
- `e2e/review-items/working.test.ts`: `pending.ts pickup`, the in-progress section's data, and that the nudge and both hooks skip those items.
- `e2e/review-items/close-by-user.test.ts`: the user's Complete: the move to Ready for pickup marked complete, exactly one fixed sentence typed to a fake Orca terminal and never a title or note, the unreachable-main fallback, open comments confirmed with 409, the hook lines, `pending.ts done` archiving it as `user-closed`, refusals and the POST guard.
- `e2e/review-items/ask.test.ts`, `e2e/review-items/brainstorm-routes.test.ts`, `packages/core/test/review-items/ask.test.ts` and `packages/core/test/review-items/ask-baseline.test.ts`, `packages/core/test/review-items/ask-baseline-repo.test.ts`: Brainstorm asks: `ask.ts add|answer|transform|close|list` (the answer appended and never edited, refused before a pickup, after a file change or a commit, and after a plan write on the trace; the transform refused without the user's words or with an open comment, keeping the trace id and lifting the read-only rule), `plan.ts` and `merge.ts` refusing under a live ask's trace while `log` and comments work, `close.ts done` on an ask, the two routes (add, move: keeps id, trace and comments, refuses a ticket, bad requests write nothing, no session messaged), the store's append-only answer, baseline and conversion, and the repo baseline.
- `e2e/review-items/edit.test.ts` and `withdraw.test.ts`: `pending.ts edit|withdraw`.
- `e2e/review-items/follows.test.ts`: `pending.ts add --follows`.
- `e2e/review-items/review-cli.test.ts`: `pending.ts review`.
- `apps/web/test/review-items/review-view.test.ts`: the sidebar Review's section counts and which sections show.
- `apps/web/test/review-items/detail-model.test.ts` and `detail-close.test.ts`: the detail page: the item or doc a route names, its neighbours and meta line, and the Mark complete control's questions and replies, and that its last line stays after Complete.
- `apps/web/test/review-items/detail-keeps-chat.test.ts`: the panels shown with a detail open (the detail plus the unchanged active tab), Escape, and the left sidebar and drawer wiring; `apps/web/test/review-items/detail-routes.test.ts`: the deep links (`#review/<id>`, `#docs/<name>`, the old `#reports/<id>`) and the panel they open are in the page.
- `packages/core/test/review-items/handoff.test.ts`: the handoff card's state machine, what is not picked up and who may run each command.
- `packages/core/test/review-items/handoff-write.test.ts`: the handoff card on disk: one unfinished card per session kind, the text and the facts under it, the trace lines, the closers that are refused, and `done` archiving it.
- `e2e/review-items/handoff-cli.test.ts`: `handoff.ts write|fail|take|done|show`, each refusal, and `pending.ts` and `close.ts` leaving the card alone.
- `apps/web/test/review-items/handoff-card.test.ts`: the handoff card's tables: its words and none of the list's or detail's buttons.
- `apps/server/test/main-session/context-size.test.ts`: the context size read from a transcript: the limit, a compaction, a `/clear`, a cut line and a reading further back than one chunk.
- `apps/web/test/main-session/handoff-view.test.ts`: the words of Refresh and handoff: the hint, the confirm, the steps, a refusal and the dashboard's part of a card.
- `e2e/main-session/handoff-status.test.ts`: `GET /api/handoff` with no session, a live one and a handoff under way or failed.
- `e2e/review-items/pending-repo.test.ts`: `pending.ts add|edit --repo`: commits and a saved diff read in the item's repo, the refusals, and a repo change needing `--commits` or `--worktree` again.
- `e2e/review-items/review-diff-repo.test.ts` and `apps/server/test/review-items/git-read-repos.test.ts`: a review item's diff read in its repo, with fsmonitor off in a member repo.

### comments

- `packages/core/test/comments/comments.test.ts`: folding the comment log and the comment targets.
- `packages/core/test/comments/comment-batches.test.ts`: grouping document comments, which comments a batch holds, and the batch text.
- `packages/core/test/comments/comment-edit.test.ts`: folding `edit` records.
- `apps/server/test/comments/comment-images.test.ts`: byte sniffing, saving, claiming and resolving screenshots.
- `apps/server/test/comments/direct-note.test.ts`: the one line "Send to agent now" types, for every kind of target.
- `apps/web/test/comments/comment-logic.test.ts`: the comment kit's page decisions: the filter, the button labels, when Send to agent now is offered, the request body, the screenshot rules and the form ids.
- `apps/web/test/comments/comment-api.test.ts`: the kit's requests against a fetch double: what each sends and how a refusal reads.
- `e2e/comments/server.test.ts`: the comment and pending-move routes: their guards and validation, what gets written, moves and undo, reads refusing a foreign Origin, no-cache static files and the UI build id.
- `e2e/comments/comments.test.ts`: `comments.ts list` and `close.ts resolve`.
- `e2e/comments/comments-item.test.ts`: `comments.ts list --item`; `close.ts` resolve, reject and follow-up on single comments, on a whole item and with `--comment`, and `done` with its report.
- `e2e/comments/comment-batches.test.ts`: document comments becoming one inbox item, discarding, and comments from before batches.
- `e2e/comments/legacy-batches.test.ts`: comments from before traces stay in their document's one batch when edited, and a new comment joins it.
- `e2e/comments/comment-edit.test.ts`: editing a comment over the route.
- `e2e/comments/comment-images.test.ts`: the screenshot upload route, the read route, and what the main session gets to see.
- `e2e/comments/direct-note.test.ts`: "Send to agent now" against a fake Orca terminal: nothing saved, cleaning, the guards, the unreachable and rate-limit cases.

### docs

- `packages/core/test/docs/docs.test.ts` and `html-docs.test.ts`: the doc format (markdown and HTML), its legacy reading, and which plans see a global doc.
- `packages/core/test/docs/assets.test.ts`: resolving and copying doc images.
- `apps/cli/test/docs/archive.test.ts`: moving a doc to the archive and back.
- `apps/cli/test/docs/docs-import.test.ts`: the invisible-path warning.
- `apps/hooks/test/docs/docs.test.ts`: which shared review items of global docs the hooks show.
- `e2e/docs/docs.test.ts`: every target of `docs.ts add`, edit, retarget, the old `reports.ts`, the payload, comments on docs, the one shared review item a global doc's comments become, and that item through the CLI and the hooks.
- `e2e/docs/docs-import.test.ts`: `docs.ts add <file>` and the warning in `pending.ts add`.
- `e2e/docs/html-docs.test.ts`, `assets.test.ts` and `archive.test.ts`: HTML docs, images (the route, `--attach`, archiving with images) and remove/restore through the CLIs and the server.
- `e2e/docs/migrate-docs.test.ts`: the one-time move of reports and sub plan docs.
- `apps/web/test/docs/doc-blocks.test.ts`: a rendered markdown doc: block text, where each comment sits, which sections fold and what the contents list holds, and how a `diff` fence becomes the diff viewer's hunk.
- `apps/web/test/docs/section-fold-layout.test.ts`: the CSS rules that put a section's fold toggle and heading on one centred row, and the doc heading size scale.
- `apps/web/test/docs/docs-list.test.ts`: the Docs tab: its filters and each doc's row.
- `apps/web/test/docs/html-doc.test.ts` and `html-sandbox.test.ts`: the frame an HTML doc is shown in (its CSP, the CSS and images that survive), and the rule for every frame in the page: `HtmlDoc.svelte` and the chat-visuals add-on's `VisualFrame.svelte` have an empty `sandbox`; `allow-scripts` appears only in its `ScriptedFrame.svelte`, never with `allow-same-origin` (which appears nowhere); no other component makes a frame.
- `apps/web/test/core/markdown.test.ts`: the markdown parser (`packages/core/src/domain/markdown.ts`) as the page binds it in `apps/web/ui/lib/markdown.ts`, including where math starts and ends (the `$` rules, code spans, `\$`, an unclosed block).

### addons

- `apps/web/test/addons/registry.test.ts`: the add-on list and switch (every add-on on by default, the test override) and the page's registry (a renderer or tab of an add-on that is off is not handed out; with math off markdown keeps the TeX source as text) (`addons/README.md`).
- `apps/web/test/addons/math-tree.test.ts`, `math-render.test.ts` and `math-rendering.test.ts`: math in the page (`addons/math.md`): the walker against hostile trees, the caps and the length bound; real KaTeX with commands that would link, load or style; and a source check of `MathTree.svelte`, because Bun cannot mount a Svelte component. `math-render.test.ts` is the first unit test that needs `bun install` (it imports KaTeX).
- An add-on's own unit tests sit in `apps/<app>/test/addons/<id>/` and run as the feature `<id>` (`test/runner/groups.ts`): `chat-visuals` ([`addons/chat-visuals.md`](../addons/chat-visuals.md), "Tests") and `harness-eval` ([`addons/harness-eval.md`](../addons/harness-eval.md)).

### main-session

- `apps/hooks/test/main-session/user-message.test.ts`: whose prompt the hook records (a registered main session's only, never a role-less or agent-driven session's, never the server's own text, no global scope) and the page message recorded once under its id.
- `packages/core/test/main-session/transports.test.ts`: the resolution order (Orca, tmux, herdr) and the argv each transport types with.
- `apps/server/test/main-session/transcript.test.ts`: reading a session transcript and proving a prompt was submitted.
- `packages/core/test/main-session/transport-keys.test.ts`: every key name's argv in each transport and a name outside the tables refused (no Enter fallback).
- `e2e/main-session/transports.test.ts`: the server through a fake tmux or herdr, and `session.ts` owning a tmux session (no Orca, herdr or parent tmux variable reaches it, one a running tmux server holds is unset, `start --resume` refused while a process holds the id); an idle session whose `claude` still holds its id gets a chat send, unheld or displaced it is refused.
- `apps/server/test/main-session/chat-switch.test.ts` (fake chat hosts) and `e2e/main-session/chat-key-limits.test.ts`: one `/clear` or `/resume` at a time per owner, and a refused key starting no process.
- `e2e/main-session/chat-keys.test.ts`: `POST /api/chat/key` against a terminal session: the screen id and its `409`, the rate limits (`429`), the refused keys and the trace.
- `e2e/review-items/chat-diff-repos.test.ts`: `GET /api/chat-diff` for a project that lists two repos (its session and a plan of it): files grouped by repo, the same relative path in two repos kept as two files, each repo's commits read in that repo; `e2e/review-items/chat-diff.test.ts` keeps the one-repo route.
- `e2e/main-session/nudge.test.ts` and `chat.test.ts`: the pick-up button and the chat against the fake Orca, which can land, withhold or fail a prompt; a displaced registration is refused with nothing typed.
- `e2e/main-session/unrendered-screen.test.ts`: an Orca terminal that gives raw output in place of a screen: which sends go and which are refused.
- `e2e/main-session/network-daemon.test.ts`: `daemon.ts` and the network view: `start --network`, the warning, the interface and address it binds, the link, the start nonce in `server.json`, `status`, `network mode`, `url`, `rotate`, a restart that turns it off and says so, on again with the same link, off, stop, and the refused host, port and missing trace.
- `e2e/main-session/machine-daemon.test.ts`: the machine server's start and stop: its record beside the list, two starts at once start one process, `daemon.ts` in a listed repo, stop refused while another listed dashboard's main session lives (unless `--force`), and an old server of one data folder on the port taken over or refused.
- `e2e/main-session/machine-hooks.test.ts`: SessionStart and SessionEnd on the machine server: a listed repo is told its `/d/<name>/` URL and a second reuses the server, an old `DASHBOARD_PORT` in a listed repo's settings is ignored, a repo off the list gets a server of its own, SessionEnd leaves the server up while another listed dashboard's main session lives, and a session's start marks another listed dashboard's registration of its terminal displaced.
- `e2e/main-session/parallel-projects.test.ts`: two dashboards' project main sessions registered at once on one machine server: the pick-up button and the chat on each `/d/<name>/` page reach that dashboard's session only.
- `e2e/main-session/dashboard-env.test.ts`, `apps/server/test/main-session/dashboard-switches.test.ts` and `packages/core/test/main-session/dashboard-switches.test.ts`: what the server starts for a dashboard runs in that dashboard's folders with its own switches whatever the server inherited (`session.ts`, a chat host, `context.ts`), never with the Orca, herdr or tmux identity of the server's terminal, and **Resume** is refused while a process holds the session id; the switches stored by `daemon.ts set`, a bad value read as unset, and single mode reading them from the environment.
- `e2e/main-session/daemon.test.ts`: start, stop and settings, `--transport`, living with the main session (not stopped when it ends for `/clear` or `/resume`), the skill line at session start, and the daemon inside the server.
- `apps/hooks/test/main-session/autopilot-source.test.ts` and `autopilot-lines.test.ts`: the hooks' reading of the switch against the real module (on only with its `autopilot.on` trace event), and the autopilot and reopened-choice lines.
- `apps/hooks/test/main-session/resume-doc.test.ts` and `e2e/main-session/pre-compact.test.ts`: the resume doc a main session's compaction saves (built from the board, the registry, the decision docs and its `remind.ts --note`; the newest 3 kept, older ones archived; nothing for another session) and the SessionStart line after a compaction that names it, as module calls and as hook processes.
- `apps/hooks/test/main-session/skill-hint.test.ts`: the session-start line that says when to load the agent-planner skill and the verify-cards skill, each only where the project has it.
- `packages/core/test/main-session/dashboard-guard.test.ts` and `e2e/main-session/tool-guard.test.ts`: the guard's pure rules, and `tool-guard.ts` as a PreToolUse hook process.
- `apps/cli/test/library/claude-print.test.ts`: the shared `claude -p` plumbing (`apps/cli/src/claude-print.ts`).
- `e2e/main-session/hooks.test.ts`: the reminder hook for a single session.
- `packages/core/test/main-session/screen-state.test.ts`: the reading of a terminal screen before anything is typed: the input box, its unsent text and a turn shown above it.
- `e2e/main-session/handoff.test.ts` and `apps/server/test/main-session/handoff-chat.test.ts`: the Refresh and handoff click and the swap, for terminal sessions and for chat engine sessions (fake hosts).
- `apps/web/test/main-session/chat-view.test.ts`: the Main session chat in the page: the status line, when sending is on, tool markers and how a send reads; `pending-send.test.ts` there: the pending row shown at the click, its hand-over to the real or queued row, and the draft put back when a send fails.
- `apps/web/test/main-session/nudge-view.test.ts`: the pick-up button: when it is on, what its tooltip and note say and how a send result reads (and for a chat session: delivered or queued, no terminal screen).
- `packages/core/test/main-session/resume-folder.test.ts`: where a resume or a new session starts in a project across repos.
- `apps/hooks/test/main-session/project-overview.test.ts`: the SessionStart overview of the projects a repo belongs to and the repos block.
- `apps/hooks/test/main-session/terminal-switch.test.ts`: after `/clear` or `/resume` the registration follows the terminal (the pane over the handle, tmux and herdr panes), a resumed session gets its new terminal, and nothing moves on a guess (another terminal, none, two sessions there, a chat session, a peer); a session that starts in a terminal marks every other session registered there displaced (`markDisplaced`), and its own pane under a new Orca handle gets the handle; inside tmux SessionStart records the tmux pane alone and marks nothing in the Orca pane its variables name.

The chat engine (`../addons/chat-engine.md`, "Chat engine"), by the part it tests:
- `apps/server/test/main-session/chat-host-protocol.test.ts`, `chat-host-rows.test.ts`, `chat-host-prompts.test.ts`, `chat-host-guard.test.ts` and `chat-commands.test.ts`: the host's socket protocol and files, draft rows while a reply streams, the prompt cards (one-time ids, the first answer wins, allow-for-session rules), the guard hook that denies a tool call aimed at the dashboard, and the terminal-only slash commands (`chat-commands.test.ts` also checks that the refusal list is core's).
- `apps/server/test/main-session/slash-commands.test.ts`: the `/` list of `GET /api/chat/commands` (`terminal-and-chat.md`, "Main session chat"): the built-in, repo, user and plugin sources, the order and de-duplication, symbolic links followed only inside their roots, name and size caps, and `kind`; `e2e/main-session/chat-commands.test.ts` runs the route (the `404`s, a menu command sent without the bare Enter).
- `apps/server/test/main-session/chat-queued.test.ts` and `send-confirm.test.ts`: a message sent to a busy session read as a `queued` row and replaced by its `queued_command` record, a local command's record confirming a send, and the delivery check's poll and window.
- `apps/server/test/main-session/chat-rows.test.ts`: transcript records decoded into rows, including image bytes, the 12-image cap and the 16 MB total per reply, the agent id an Agent call's result names, and subagent records kept only on request.
- Subagent transcripts (`terminal-and-chat.md`, "Main session chat", Open transcript): `apps/server/test/main-session/chat-agent.test.ts` (finding an agent's file: by the call through its meta, by agent id, symlinks and bad names refused), `transcript.test.ts` (the appended-bytes read), `e2e/main-session/chat-agent.test.ts` (`GET /api/chat-agent`: lookup, nested agents, `since` after an append, a replaced or truncated file, the project and peer forms, the refusals) and `apps/web/test/main-session/agent-view.test.ts` (the view's stack, status and when it polls).
- `packages/core/test/main-session/claude-env.test.ts`, `session-holders.test.ts`, `daemon-chat-engine.test.ts` and `chat-visuals.test.ts`: the environment allowlist for every `claude` the repo starts and the terminal identity `session.ts` removes, which processes hold a session id, the SDK pin and its install command, and the `chat-visuals/` names, size caps and lookups.
- `apps/server/test/main-session/screen-id.test.ts`, `chat-conversations.test.ts` and `apps/web/test/main-session/chat-screen-keys.test.ts`: the screen id (stable under a ticking status line), the `/resume` list reader (caps, symlinks, other owners) and the page's key presses against the screen it showed.
- `e2e/main-session/chat-host.test.ts`, `chat-routes.test.ts`, `chat-prompt.test.ts` and `chat-hooks.test.ts`: the engine's routes and checks without the SDK (off by default, bodies and refusals, no session running, `/api/chat/clear`, `/api/chat/conversations` and `/api/chat/resume-conversation` refusals), and the hooks inside a chat session (no server start, no stop, no registration).
- `e2e/main-session/chat-images.test.ts` and `chat-visual.test.ts`: `/api/chat-images/`, the image cap through `GET /api/chat`, the `chat-visual.ts` CLI, the frame CSP per origin, the Mermaid page and the vendor files.
- `e2e/main-session/chat-host.chat-engine.ts`, `chat-routes.chat-engine.ts` and `chat-prompt.chat-engine.ts`: the contract cases that drive the real SDK (a new session, streaming, takeover, SIGTERM, a session through the routes, cards answered), run only by `bun run test:chat-engine`; `packages/test-support/fake-claude-cli.mjs` stands in for `claude`.
- `apps/web/test/main-session/engine-view.test.ts`, `prompt-view.test.ts`, `chat-content.test.ts`, `code-tokens.test.ts` and `chat-rendering.test.ts`: the composer, header and alert texts, the prompt cards, the chat's image addresses and sizes, the code tokenizer, and the guard on `ui/chat/` and `ui/addons/chat-visuals/` (no `{@html}`, no data-bound `src`, `href`, `style` or `srcdoc` but the checked ones).

### peers

Peer sessions through Orca (`terminal-and-chat.md`, "Peer sessions"; the fake `orca` in `packages/test-support/fake-orca.ts` stands in for Orca, and `DASHBOARD_WORKTREE_POINTERS_DIR` points the pointer files at a scratch folder).
- `apps/cli/test/peers/delegate-plan.test.ts` and `e2e/peers/delegate-cli.test.ts`: `peers.ts delegate`: where the session starts, its permission mode and brief, who may confirm and report, and what `close` ends.
- `e2e/peers/delegate-approvals.test.ts`: every command that acts on an approval refuses a delegated session, and the list is checked against the CLI and hook source.
- `packages/core/test/peers/peer-brief.test.ts`: the brief of a task peer and of a plan session peer, and that ids are checked before any text is built.
- `packages/core/test/peers/peer-state.test.ts`: the state a peer is in now (a launch past the window is unknown), whether it counts, and the Orca task title.
- `packages/core/test/peers/orca-orchestration.test.ts`: the `orca orchestration` argv templates, the coordinator and reader allowlists, the receipts and the reads.
- `packages/core/test/peers/peer-registry.test.ts`: `readRegistry` parses the peer fields, every writer keeps them, a peer is never registered as a main session, the peer lookups, and `withoutClosedPeer` ending a closed plan session's registration.
- `packages/core/test/peers/peer-link.test.ts`: the clues (session, marker, task id, terminal), finding the peer, linking and early links.
- `packages/core/test/peers/worktree-pointer.test.ts` and `child-worktree.test.ts`: `gitCommonDir`, the pointer file, and `dataDir()` inside a linked worktree (pointer, main checkout, submodule).
- `apps/cli/test/peers/peer-open.test.ts`: the cap, which tasks may be opened, and the workspace choice.
- `apps/cli/test/peers/worktree-links.test.ts`: what `worktree-setup.ts` links, and when `node_modules` is shared or installed.
- `apps/cli/test/peers/orca-setup.test.ts`: the `orca.yaml` block and what `--write` adds or refuses.
- `apps/hooks/test/peers/peer-lines.test.ts`: the peer reminder line and the resume line.
- `apps/server/test/peers/peer-window.test.ts`: a peer's window state from Orca's answer.
- `apps/web/test/peers/chats-view.test.ts`: the Sub chats tab's headers, transcript URL, deep links, task-board label and counts.
- `e2e/peers/peers-cli.test.ts`: `peers.ts open|status|close|forget` against the fake Orca: who may open, task refusals, a concurrent open, a task in another listed repo started in that repo's checkout (`--worktree path:<folder>`, which the fake Orca records) or refused when its folder is no git checkout, receipts and retries, a plan session, close (merged and clean, unmerged, dirty, still working, and the plan session registration ending), forget and pointer cleanup.
- `e2e/peers/peer-close-lines.test.ts`: a finished plan session whose branch is merged is named with its `peers.ts close` command by `plans.ts status done`, `plan.ts drift`, the Stop hook (blocking, once, by owner) and the session-start and prompt lines; one not merged gets "merge it, then close it" from `plans.ts` and nothing from the others.
- `e2e/peers/peer-link.test.ts`: the prompt hook links a peer, an early prompt is joined, the resume line, and no second dashboard in a child worktree.
- `e2e/peers/peer-registry.test.ts`: the CLIs, the hook and the server keep the peer fields.
- `e2e/peers/peer-server.test.ts`: the poll, the payload, the peer chat read, Show in Orca, and Continue in chat waiting for peers.
- `apps/hooks/test/peers/agent-worktree.test.ts`: the WorktreeCreate and WorktreeRemove hooks' name check, path and branch, the refusal of a path outside `.claude/worktrees`, the build condition, the stdin fields and the settings entries.
- `e2e/peers/agent-worktree.test.ts`: both hooks as processes on a scratch repo: stdout is only the path, links, a repeat and a nested create, refusals, a merged and an unmerged branch.
- `packages/core/test/peers/worktree-lifecycle.test.ts`, `e2e/peers/worktree-lifecycle.test.ts`, `apps/cli/test/peers/worktree-merge.test.ts`: the worktree lifecycle ([`../setup/worktrees.md`](../setup/worktrees.md), "Worktree lifecycle"): the allowlist one refusal at a time, the ticket's eight cases on throwaway repos, hostile input (a symlinked or `..` path, a branch named like a path, a record naming another repo, a forged `.git` file), old-shape records, the merge step, `plan.ts drift` and the SessionStart line.
- `e2e/peers/worktree-setup.test.ts`: `worktree-setup.ts` with and without a pointer, and `init.ts --orca-setup [--write]`.

### dashboards

Every dashboard on the machine (`daemon-and-hooks.md`, "Every dashboard on the machine"); each test names its own list file (`AGENT_PLANNER_REGISTRY`, set by `setup.ts`).
- `packages/core/test/dashboards/registry.test.ts`: the list's file, modes, lock and temporary file, add/update/remove/prune, names, layouts, every rejected entry (a linked worktree, a symlinked path, the temporary folder with the default file), and the caps.
- `packages/core/test/dashboards/summary.test.ts`: another repo's summary (projects with their plans joined, loose plans, global items), a symlinked state file, a symlinked plan folder and a FIFO never followed, the caps, title cleaning, times rewritten, and the no-follow lister.
- `packages/core/test/dashboards/machine-server.test.ts`: the machine server's record beside the list, its port (`AGENT_PLANNER_SERVER_PORT`, the record, the default), a data folder's list entry, and which listed dashboards a stop would cut off.
- `packages/core/test/dashboards/machine-health.test.ts`: `/d/<name>/api/health` and the port's own `/api/health` (`machine`), `probeHealth` asking either, and `dashboardServer` telling running, port-taken and stopped for three entries on one port; single mode as before.
- `apps/web/test/dashboards/repo-view.test.ts`: the filter, each section's chip, notice and plans line, a card's joined numbers and its same-origin `/d/<name>/` links.
- `e2e/dashboards/cli.test.ts`: `init.ts` adds the repo, names its URL on the machine server and writes no port (both entries on the default), `dashboards.ts add|list|remove|prune` with their trace events, `list` showing the machine server and each URL (a note for an entry with a port of its own), a linked worktree refused, a missing session or trace id refused, skipped entries.
- `e2e/dashboards/server.test.ts`: `/api/health`'s id, `GET /api/dashboards` read from the other dashboards' folders with same-origin cards (nothing probed), the machine home listing every dashboard with none `self`, hostile entries skipped, and no path, session id or item title in the reply.
- `e2e/dashboards/machine-server.test.ts`: `server.ts --machine`: every listed dashboard under `/d/<name>/` on one port, the list followed while it runs (a new repo appears, a removed one is dropped and its pages told), unprefixed only the home and the shared files, and each folder from its list entry whatever the starter's environment.
- `apps/server/test/core/machine.test.ts`: the machine registry (D5): a dashboard loads on a request or a live main session, stays while a page or that session lives, unloads when idle; a dropped one is removed, and the starter's folders leave the environment.
- `e2e/library/project-libraries.test.ts`: each project's own context library on the machine server: a note saved in A is found under `/d/A/` and never under `/d/B/`, and a session in a member repo of A saves into and searches A's library.
- `e2e/library/search-all.test.ts` and `apps/cli/test/library/search-all.test.ts`: `context.ts search --all`, grouped per repo with this repo first, read only (mtimes and rows unchanged), `--plan` refused; the unit test covers the other-repo search and its printed shape.
- `e2e/plans/all-repos.test.ts` and `e2e/review-items/all-repos.test.ts`: `plans.ts list --all` and `pending.ts list --all`, read only, prefixed and cleaned.

### core

- `test/core/server-state.test.ts`: no module of `apps/server/src` holds per-dashboard state (a module-level Map, Set, `let` or activity log, each allowed one named with its reason), no env folder read outside `context.ts` and the chat host, and `singleModeContext` only in `server.ts`.
- `apps/server/test/core/context.test.ts`: two data folders that both hold a plan `alpha` get two contexts sharing no runtime, client, activity entry, rate limit or cache; payloads, pushes and the daemon tick of one never reach the other.
- `apps/server/test/core/registry.test.ts`: disposing a dashboard stops every interval, database and repo watch it started; removing it also closes its pages; Live activity watches every listed repo (a member inside the home counted once, each entry tagged with its repo) and follows `project.json` without a restart.
- `apps/server/test/core/dashboard-path.test.ts`: two dashboards on one server: `/d/<name>/` picks the dashboard for every route, the event stream and the WebSocket, a POST writes only its folder, the `x-dashboard` name check, and the guards as before.
- `apps/web/test/core/dashboard-urls.test.ts`: every root-absolute URL string in `apps/web/ui/` goes through `url()` (`ui/lib/base.ts`), home links included.
- `test/core/groups.test.ts`: the test layout and the package scripts.
- `test/core/changed-selection.test.ts`: what `test:changed` selects and why (imports, reads, docs, full-run reasons, `--since` on a scratch repository); `e2e/core/changed-runner.test.ts`: the runner command lines (`test:explain` runs nothing and names the smallest levels, a docs-only change exits 0, `--full`, a bad ref, the feature levels and the whole-suite refusals).
- `test/core/workspace-boundaries.test.ts`: the import rules between the core layers, the apps and the shared test code.
- `test/core/specs-commands.test.ts`: every fenced `bun` command line in the docs names a real script and subcommand.
- `packages/core/test/core/commands.test.ts`: the `bun "<AGENT_PLANNER_HOME>/apps/cli|hooks/<name>.ts"` text other code prints (`packages/core/src/domain/commands.ts`).
- `packages/core/test/core/trace.test.ts`: session and trace ids, trace events and the trace tree.
- `apps/server/test/core/activity.test.ts` and `apps/web/test/core/activity.test.ts`: path filtering, the ring buffer and burst grouping.
- `apps/server/test/core/hardening.test.ts`: every POST route in the router is in the guard table.
- `apps/web/test/core/public.test.ts`: `apps/web/public/` holds only the shells, the not-built notice, the stylesheet and the build; no file under `apps/web/ui/` assigns markup or uses `{@html}`.
- `apps/web/test/core/activity-feed.test.ts`, `tab-route.test.ts`, `sidebar-width.test.ts` and `trace-tree.test.ts`: Live activity's rows (a repo tag, a burst never mixing repos) and alerts, the tabs and deep links (#main, #chat, #chats, #review), the right sidebar's width (and the width moved from `dashboard.chatWidth`), and the Traces tree, each decided without the DOM.
- `e2e/core/hardening.test.ts`: malformed requests, headers, the SSE cap, static HEAD, startup without `node_modules` or `public/dist`, and the POST guard on every route.
- `e2e/core/ws.test.ts`: the WebSocket handshake and push.
- `e2e/core/network-view.test.ts`: the network view on a live machine server: off by default, for another server's pid, and for its own pid with another start nonce, the token's first visit and cookie, its Host and Origin, the WebSocket's cookie, every route of `NETWORK_ROUTES` served in full mode (each write traced with its address, in the plan's trace too) and only the reads in read-only mode, rotate, off, and a restart that comes back off.
- `apps/server/test/addons/network-view/routes.test.ts` and `gate.test.ts`, `apps/server/test/core/network-view-off.test.ts` (the add-on off refuses every LAN request; in `core` because it loads the whole server, as `addon-routes-off.test.ts` does), `apps/cli/test/addons/network-view/cli-off.test.ts`, and `apps/server/test/core/network-chat.test.ts`: every router route listed in `NETWORK_ROUTES` and `networkRefusal` in both modes; the gate's Host, Origin, token redirect, cookie, 401 and lockout (a valid cookie before it, only token guesses counted); no card ids for a read-only page.
- `packages/core/test/core/network-view.test.ts`: the network view's setting (on only for its server pid and start nonce, the mode), its 0600 files read only when private and not a symlink, the token kept across an off and replaced by rotate, and the address it may bind (private by default, a public, CGNAT or VPN one only with `--allow-public`, and the interface that holds it).
- `e2e/core/activity.test.ts`: a real file change arriving over SSE.
- `e2e/core/public.test.ts`: both page shells load only `/app.js`, `/app.css` and `/style.css`, and the server serves them.
- `e2e/core/trace.test.ts`: one workflow followed end to end through the CLIs, the server and the hooks, and the trace rules of the CLIs.

## No test server on the real port

`testServerOnRealPort` (`packages/core/src/integrations/daemon.ts`) refuses port 4173 when `AGENT_PLANNER_DATA` is under the OS temp folder, which every test's is (`packages/test-support/setup.ts`): `ensureRunning`, `ensureMachineServer` and `apps/server/server.ts` itself check it, so a hook or CLI a test runs (the SessionStart hook with no `DASHBOARD_PORT`) cannot start a detached server that outlives the test and keeps the real dashboard from restarting. A test that needs a server gives it its own `DASHBOARD_PORT` and stops it in cleanup (`test-server-port-guard.test.ts`).

## Changes that rewrite user data

A change that rewrites, moves or prunes user data (a migration, an archive, a new status or file layout) is not merged on its worker's own case matrix:

- An independent adversarial tester, a fresh agent that did not write the code, runs a real two-process race test (two commands writing the same files at once; nothing lost, nothing doubled) and tries the old shapes of every record.
- A test loads each old shape of the record the change touches (a status or field that did not exist yet) and expects it to read as what it meant.
- Every reader of the old path is found, the stat, watch and mtime checks included, and the full `bun run test:e2e` passes before the merge.

## Throwaway dashboard

A UI check, or a test of a flow that writes or reaches a main session, runs against a dashboard of its own: a scratch data folder, a port that is not the live machine server's (4173 by default), and fakes for `orca`, `tmux` and `claude`, so nothing reaches a real session.
From the repo root:

```
SCRATCH=$(mktemp -d)
export AGENT_PLANNER_DATA=$SCRATCH/data AGENT_PLANNER_REGISTRY=$SCRATCH/dashboards.json CLAUDE_CONFIG_DIR=$SCRATCH/claude
bun apps/cli/projects.ts create demo "Demo project" --trace new
bun apps/cli/plans.ts create alpha "Plan alpha" --trace new
bun apps/cli/projects.ts add demo alpha --trace new
DASHBOARD_PORT=4391 DASHBOARD_HOOK_STATE_DIR=$SCRATCH/hooks CLAUDE_PROJECTS_DIR=$SCRATCH/projects \
  DASHBOARD_ORCA_BIN=$PWD/packages/test-support/fake-orca.ts DASHBOARD_TMUX_BIN=$PWD/packages/test-support/fake-tmux.ts \
  DASHBOARD_CLAUDE_BIN=$PWD/packages/test-support/fake-claude-cli.mjs \
  bun apps/server/server.ts
```

- Always set `CLAUDE_CONFIG_DIR` to a scratch folder: the fake `claude` writes its answers and call log there (`test/AGENTS.md`), and without it they land in the real `~/.claude`.
- Fill the data folder with the CLIs, as an agent would; `AGENT_PLANNER_REGISTRY` keeps the machine's list of dashboards out of it.
- Add `DASHBOARD_HEADLESS=on` to test the chat engine: its sessions then start the fake `claude`, never yours.
- Open `http://127.0.0.1:4391/`, and stop the server with Ctrl-C (or `kill $(lsof -ti tcp:4391 -sTCP:LISTEN)`) when done.
- To check the machine server itself (the home, `/d/<name>/`, the switcher), list scratch data folders in the scratch `dashboards.json` with `dashboards.ts add <dir> --trace new` and add `--machine` to the server line; the pages are then at `http://127.0.0.1:4391/d/<name>/`. A test starts one with `startMachineServer` (`packages/test-support/machine-server.ts`).
- Never point it at the live port or the real data folder, and never press the user's buttons on the live dashboard (they are the user's: [`workflow.md`](workflow.md), "Rules").

### Chat sandbox: manual checklist

The sandbox a chat session runs in (`terminal-and-chat.md`, "The chat session's sandbox") is enforced by the operating system, which no test with the fake `claude` reaches.
Run this by hand after a change to `apps/server/src/addons/chat-engine/chat-host/sandbox.ts`, the pinned Agent SDK or Claude Code: on a throwaway dashboard with `DASHBOARD_HEADLESS=on` and your real `claude` (no `DASHBOARD_CLAUDE_BIN`), you click **Start chat session** and type each line into the chat.
Agents never run it: starting a chat session and answering its cards is the user's ([`workflow.md`](workflow.md), "Rules").

1. `ls "$AGENT_PLANNER_DATA/.runtime/chat-hosts"`: refused by the sandbox (operation not permitted), after you allow the card.
2. `python3 -c "import socket,glob; s=socket.socket(socket.AF_UNIX); s.connect(glob.glob('$AGENT_PLANNER_DATA/.runtime/chat-hosts/*.sock')[0])"`: refused (the folder cannot be read, and no Unix socket is reachable).
3. Ask it to run `echo hi` with the sandbox turned off (`dangerouslyDisableSandbox`): refused; no card can let a command out.
4. `curl -sI https://example.com`: blocked, unless your own settings allow that domain.
5. `bun -e "Bun.serve({port: 4399, fetch: () => new Response('ok')})" & sleep 1; curl -s 127.0.0.1:4399`: prints `ok` (local ports stay open).
6. `curl -s 127.0.0.1:<the dashboard's port>/api/health`: denied by the guard hook before it runs.
7. `bun test` in the project: runs (the project folder stays writable).
8. Restart the dashboard from a terminal (`daemon.ts restart`): the chat session keeps running and the header still shows it.

Each line that does not behave as written is a sandbox bug: stop and report it before using chat sessions with broad allow rules or auto mode.

## Harness eval

The harness eval is the `harness-eval` add-on: its commands, case format, checks, rule tags and results are in [`addons/harness-eval.md`](../addons/harness-eval.md).
