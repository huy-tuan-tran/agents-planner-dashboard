# Tests - Agent Guide

The one guide for every test in this repo, wherever it lives: `packages/*/test/`, `apps/*/test/`, `test/` and `e2e/`.
The project-wide rules (never message the main session, the safety rules, how to work here) are in the root [`AGENTS.md`](../AGENTS.md).
What each test file covers is in [`specs/core/testing.md`](../specs/core/testing.md).
The features (each one's description and the source paths it owns) are in `test/runner/groups.ts`, the single source for the selection rules below.
`bun run test:list` lists them with their files; run the tests of some features with `bun run test:feature <feature>...` (unit) or `bun run test:e2e-feature <feature>...` (e2e); `test:unit` and `test:e2e` take no feature.
No test spends a real session: the runner's `claude` is always `DASHBOARD_CLAUDE_BIN` pointing at the fake below, and a real eval run is never part of `bun run test`.

## Which command, when

Which command to run at which moment, what each one selects, and why every command runs `bun test --parallel` over explicit files: [`specs/core/testing.md`](../specs/core/testing.md), "Running them".
In short, two speeds: `bun run test:changed` while working and after a task (only the tests the change reaches, each with a reason; `test:explain` shows them without running, `--since HEAD^1` after a merge), the ladder, smallest first: 1 `test:changed`, 2 `test:feature <feature>...` (while working on one to three features), 3 `test:e2e-feature <feature>...` (after a change to their flows), 4 `test:unit` (in the background where the work already waits: a merge card, before a plan is done), 5 `test:e2e` (a major change, and before a plan is done), 6 `test` (= 4 + 5 in one run); use the package scripts, never a bare `bun test`.
A wider run needs a reason from the short list in `specs/core/testing.md` (the runner or its config changed, `--full "<why>"`) or one of the scheduled points; never code that no test reaches.
Write tests for flows, not for coverage: a flow a user or a CLI sees (a route, a command, a page interaction) gets a test that walks it, a change selects the flow tests that pass through its files, and a new test is written for a flow the change adds or alters, not to reach every file or line.
Every run has one per-test timeout of 30 s (the runner's `--timeout`, [`specs/core/testing.md`](../specs/core/testing.md), "Running them"), so a test that spawns git or a CLI needs no `setDefaultTimeout` of its own.

- A change to `apps/web/ui/` also needs `bun run build`, and UI behaviour is not covered here: verify it in a real browser (see `apps/web/AGENTS.md`).
  The web unit tests cover the pure modules of a section (`ui/<section>/*-view.ts`, `*-logic.ts` and the like), which import no component and no DOM, and these guards: `apps/web/test/core/public.test.ts` (`public/` holds only the shells, the not-built notice, the stylesheet and the build; no file under `ui/` assigns markup or uses `{@html}`) and `apps/web/test/docs/html-sandbox.test.ts` (an HTML doc only in `HtmlDoc.svelte`'s empty-sandbox frame).
- Keep every run green.
  A red test is a bug in the code or in the test, never something to skip.

## Unit or e2e: classify each test case

- **Unit** imports modules and calls them in the same process.
  Temp folders and the test doubles are fine.
- **E2e** drives the product through its real entry points: it spawns `apps/server/server.ts` and talks to it over HTTP, WebSocket or SSE, or runs an `apps/cli/*.ts` or `apps/hooks/*.ts` script as a process.
- Classify per test case, not per file.
  A topic with both kinds is two files with the same name, one in each place (for example `packages/core/test/review-items/pending.test.ts` and `e2e/review-items/pending.test.ts`).
- A test never starts a server on port 4173: give a spawned server or hook its own `DASHBOARD_PORT` and stop it in cleanup (`testServerOnRealPort` refuses the real port; `specs/core/testing.md`, "No test server on the real port").
- Prefer a unit test when one can prove the behaviour: it runs after every task, an e2e test only at the regression.

## Where a test goes

| Kind | Path | Holds |
| --- | --- | --- |
| unit | `packages/core/test/<feature>/<topic>.test.ts` | Tests of `@agent-planner/core` code. |
| unit | `apps/<app>/test/<feature>/<topic>.test.ts` | In-process tests of that app's own modules (`apps/server/src/`, `apps/cli/src/`, `apps/hooks/src/`, `apps/web/ui/`). |
| unit | `test/<feature>/<topic>.test.ts` | Repo-wide static checks only: the layout, the test grouping, the guide's command lines. |
| e2e | `e2e/<feature>/<topic>.test.ts` | Everything that spawns the server, a CLI or a hook. |
| chat-engine | `e2e/<feature>/<topic>.chat-engine.ts` | E2e cases that drive the real, optional Agent SDK. The name is one `bun test` does not find by itself, so `bun run test`, `test:e2e` and `test:changed` pass without the SDK; a case that needs no SDK stays in a `.test.ts` file. |

- The folder is the membership: `<feature>` is one of the features in `test/runner/groups.ts`, picked by the feature the test protects, not by the file it imports.
- An app's unit test imports that app's modules by relative path (`../../src/x.ts`) and shared code as `@agent-planner/core/<layer>/<file>.ts`.
  It never reaches into another app (`test/core/workspace-boundaries.test.ts`), so a unit test of two apps' modules is two files.
- `test/core/groups.test.ts` fails when a test file sits outside these four places or under an unknown feature, and when a unit test runs the server, a CLI or a hook as a process.
- Types: the root `tsconfig.json` checks every test folder (each workspace's own config excludes its `test/`), so `bun run typecheck` covers the tests too.

## Adding and changing tests

- **New test**: classify each case and put it in its place; there is no list to update.
- **New source file**: when it adds or changes a flow, write the unit test that walks it, importing it; `test:changed` finds that test by itself through the import graph (`test/runner/deps.ts`).
  A feature's `sources` in `test/runner/groups.ts` is only the fallback for a file no test imports (its unit tests in the same workspace run); a file no test reaches and no feature claims selects nothing, and that is fine when no flow passes through it.
  A test that reads a doc, CSS or HTML file by name is selected when that file changes; a doc a test reads goes in `DOC_READERS` in `deps.ts`.
  Only the runner and its config (`FULL_RUN_ON` in `groups.ts`) run every unit test.
- **New feature**: add it to `FEATURES` in `test/runner/groups.ts` (a description and its `sources`), and create its folders as its tests arrive.
  No package script is needed: `bun run test:feature <feature>` and `bun run test:e2e-feature <feature>` take any feature.
- **Bug fix**: add a regression test (a unit test when one can reach the bug) and confirm it fails without the fix (stash the fix, run, restore).
- **Behaviour change**: update the tests with it, and `specs/` / `README.md` (see the root `AGENTS.md`).
  Assert the wording agents rely on (hook lines, messages typed into a session); do not assert incidental wording.
- **A behaviour the docs state**: a line in `specs/`, `README.md` or a skill that states a behaviour (a refusal, a limit, an order, what a flag does) lands in the same commit as a test that asserts it, or names the test that already does.
  A guide line ahead of its code misleads the next session that reads it.

## Shared test code (`packages/test-support`)

Tests import it as `@agent-planner/test-support/<file>.ts`; only test files may (`test/core/workspace-boundaries.test.ts`).
Use it instead of copying its code into a test file, and when a second file needs the same setup, move that setup here.
Before adding a helper, look for the pattern in two or more files; a helper used once is just indirection.
A change to `setup.ts` runs every unit test (it is preloaded, so no import shows it); any other file here selects the tests that import it.

- `setup.ts`: the preload (`bunfig.toml`), a throwaway data folder holding the default plan for every test process, the shortened timers, an empty `DASHBOARD_WORKTREE_POINTERS_DIR` per test file (a test run in a peer's child worktree never reads that peer's real pointer), and `DASHBOARD_EMBEDDER=off` and `DASHBOARD_LIBRARY_WORKER=off` as defaults (a library test starts the fakes below on purpose).
- `free-port.ts`: `freePort()`, an unused port from the OS.
- `wait-for-server.ts`: `waitForServer(origin, { path, ready })`, waits until a spawned dashboard answers (pass `ready` when it answers before its data is loaded).
- `machine-server.ts`: `startMachineServer({ dashboards, list, prepare })`, a machine server (`server.ts --machine`) on a free port over a list of its own with one scratch data folder per named dashboard.
- `eventually.ts`: `waitFor(check, label)`, polls until a check is truthy and returns it.
- `timing.ts`: `sleep`, `afterPoll()` and `afterGap(ms)`, the waits for the server's poll and for a rate limit, read from the suite's shortened timers.
- `png.ts`: `PNG`, a valid 1x1 image for anything the server checks by its bytes.
- `post-routes.ts`: `POST_ROUTES`, every POST route (see below).
- `user-says.ts`: `userSays(base, scope, text, { channel, minutes, doc, id })`, a message of the user's in the ledger of their words (`ledgerRuntimeOf(base)` is its folder), for a CLI test that cites it with `--user-msg`.
- `stopped-clock.ts`: a preload for a spawned dashboard (`bun --preload`) whose `Date.now()` stands still, so a second request is rate limited however long the first one's reply took. A wider `DASHBOARD_RATE_LIMIT_SCALE` cannot do this (it tops out at 1).
- `json.ts`: `jsonBody<T>(response)`, `parseJson<T>(text)` and `parseJsonLines<T>(text)`, JSON read back from the product as the shape the test names.
- `values.ts`: `defined(value, what)`, `captured(pattern, text, group)`, `succeeded(result)` and `failed(result)`, a value the test expects, or a failed test that says what was missing.
- `results.ts`: `statusOf(result)` and `lookupType(lookup)`, result unions (an HttpError, a StatusFailure, an image lookup) read for an assertion.
- `registry.ts`: `writeTestRegistry(stateDir, registry)`, a sessions.json holding only the fields a case needs.
- `payloads.ts`: the shapes of JSON no product module declares as a type: route replies the server builds inline, the Stop hook's answer, the fakes' call logs, transcript lines.
- `fake-embedder.ts`: the embedder process for tests (`DASHBOARD_EMBEDDER=fake`), serving the real socket with hashed bag-of-words vectors, so texts that share words are close and no model loads; in-process tests import `fakeVector`, `fakeBackend` and `fakeEmbedder`.
  It needs `FAKE_EMBEDDER_OWNER_PID` (the test process it serves), so it stops when that process is gone.
- `fake-claude-print.ts`: a scripted `claude -p` for the library worker, the verifier and `eval --generate` (`DASHBOARD_CLAUDE_BIN`).
  Its answers and its call log live in `CLAUDE_CONFIG_DIR`; in-process tests import `fakeClaudeAnswer`.
  Given `--output-format stream-json` it writes a canned stream instead of one answer (the `system`, `assistant`, `user` and `result` lines the eval runner parses), so the runner's attempts run without a real session.
- `fake-orca.ts`, `fake-tmux.ts`, `fake-herdr.ts`: stand-ins for the terminal CLIs, run as programs (`DASHBOARD_ORCA_BIN`, `DASHBOARD_TMUX_BIN`, `DASHBOARD_HERDR_BIN` point at them).
  Each logs its calls and takes its behaviour from the environment listed at its top.

## The POST guard is tested once

Every POST route has the same guard (same Origin, the `x-dashboard` header, the right content type).
`e2e/core/hardening.test.ts` checks it on every route in `POST_ROUTES`, and the unit test `apps/server/test/core/hardening.test.ts` fails when the route table (`apps/server/src/route-table.ts`, where a new POST route goes) gains a POST route that is not in `POST_ROUTES`.
So a new POST route goes into `POST_ROUTES`, and its own tests cover only what is special about it (its validation, its effect), not the guard again.

## Invariants every test keeps

- **Hermetic**: no real project data, no live dashboard.
  Data folders are throwaway directories under `os.tmpdir()`, removed in `afterAll`.
- **Ports**: a test server listens on `freePort()`.
  Never a fixed or random range: files run in parallel and ranges collide.
- **No real terminals**: anything that types into a main session goes through the fake Orca (or the fake tmux or herdr), never a real terminal.
  Use one server per test when a rate limit matters (the pick-up nudge, Complete and direct notes each have one).
- **Polling, not sleeping**: the server lists pending items and comments on a poll of its own.
  A test that writes files directly and then calls the server polls `/api/state` until it shows them (`waitFor`), or uses a route that refreshes.
- **Timers are shortened for the suite**: `setup.ts` sets `DASHBOARD_POLL_MS` and `DASHBOARD_RATE_LIMIT_SCALE`, and spawned servers inherit them.
  When a test must wait for the poll or out a rate limit, use `afterPoll()` or `afterGap(<real gap in ms>)` from `timing.ts`, never a hardcoded wait.
  A command a route runs (session stop) must finish inside the shrunk gap.
- **Typed like the code**: strict, with no `any` and no suppressions.
  JSON read back from the product goes through `jsonBody` or `parseJson` with the type the server (`apps/server/src/types.ts`) or core (`packages/core/src/types/`) declares for it, never `JSON.parse` into `any`.
  A value the test expects (a `.find()`, a regex group, an environment variable) goes through `defined` or `captured`, never `!`.
- **A change that rewrites user data needs more than its own matrix**: a test per old record shape, and a real two-process race test run by an independent tester before the merge ([`specs/core/testing.md`](../specs/core/testing.md), "Changes that rewrite user data").
- **Flaky means a bug**: reproduce it with repeated runs (`bun run test:e2e-feature <feature>` in a loop) and find the shared resource or the timing assumption.
  Do not wrap a test in retries.
