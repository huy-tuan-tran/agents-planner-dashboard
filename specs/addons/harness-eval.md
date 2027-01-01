# The harness eval

The `harness-eval` add-on ([`README.md`](README.md)): the runner that measures the harness (the skills, the hooks, the CLI messages) on real Claude sessions; the working method is the `harness-eval` skill (`skills/harness-eval/SKILL.md`).
Its command is `apps/cli/harness-eval.ts`, whose body is `apps/cli/src/addons/harness-eval/main.ts`, run through `apps/cli/src/addons/installed.ts` (`runHarnessEvalCli`) after `offRefusal`; the rest of its code is `apps/cli/src/addons/harness-eval/`.
`apps/cli/src/harness-eval/check-context.ts` re-exports the types a case's `checks.ts` imports, for local cases written before the move.

## With the add-on off

`harness-eval.ts` prints `harness-eval.ts belongs to the harness-eval add-on, which is off for this dashboard (addons.ts on harness-eval)` and exits 3 before it loads the runner: no session, no judge call, no results folder (`apps/cli/test/addons/harness-eval/addon-off.test.ts`).
The add-on has no route and no page part.

## What it measures and how it runs

The harness eval measures the agent-planner harness itself: the skill, the hook lines and the CLI messages.
Each case runs as a real `claude -p` session on the user's login, and deterministic checks plus a small judge model grade what it did.
It is separate from the tests ([`../testing.md`](../core/testing.md)): it spends real sessions, so it never runs from `bun run test`, and an agent starts it only within its plan's eval round cap, in the Complete session wrap-up (while autopilot is on), or with the user's OK (below).
While autopilot is on, a change to the agent-planner skill, a hook line or a CLI message files no "Eval:" approval card: its eval is deferred to the wrap-up's single run over every such change of the session (`merge.ts --eval deferred`, refused with autopilot off, recorded as `deferred to the session wrap-up eval`, never as `pass`; the user's Complete session click is the approval, `skills/complete-session/SKILL.md`, step 3), and an approved ticket's eval joins it. With autopilot off there is no wrap-up: the eval runs before and after as always, within the plan's cap or after the user's OK on an "Eval:" question card (`--kind destructive`). A run the user asks for in their own words still runs.

```
bun apps/cli/harness-eval.ts run [--case <glob>]... [--runs N] [--variant current|without-skill] [--model m] [--keep] [--yes]
bun apps/cli/harness-eval.ts run --plan <plan> --trace <id|new> [--session <id>] [--case <glob>]... --yes
bun apps/cli/harness-eval.ts run --self-test --yes
bun apps/cli/harness-eval.ts regrade <run> [--checks-only]
bun apps/cli/harness-eval.ts report [<run>] [--cost]
bun apps/cli/harness-eval.ts compare <a>[,<a2>...] <b>[,<b2>...]
bun apps/cli/harness-eval.ts list [--case <glob>]...
bun apps/cli/harness-eval.ts clean
```

- `run` prints how many session turns and judge calls it will start, and always needs `--yes` to start (the self-test too).
  `--runs` is the attempts per case, `--variant without-skill` runs the same cases with the agent-planner skill left out (the baseline), `--keep` keeps each attempt's project for inspection.
- `--case <glob>` (on `run` and `list`) matches case folder names and repeats: the cases matching any of the patterns are taken, each once. A pattern that matches no case refuses the command (exit 2, naming it), so a mistyped name in a list does not leave a smaller run (`apps/cli/test/addons/harness-eval/case-flags.test.ts`, `e2e/harness-eval/run-case-flags.test.ts`).
- `run --jobs <n>` runs n attempts at once, each in its own sandbox (`DEFAULT_JOBS` in `apps/cli/harness-eval.ts` without the flag); a session is mostly waiting on the model, so this divides a run's time, and more at once risks the account's rate limit, which fails an attempt as an error (the usage limit stops the queue instead, below).
  Running attempts at once does not change what they measure: a controlled run on 2026-11-30 (one case, 12 attempts each way, in alternating blocks) kept the same pass rate within noise (6 of 12 one at a time, 8 of 12 at once).
- `run --plan <id>` counts the run as one eval round against that plan's cap (`plans.ts cap <plan>`, default 3 eval rounds and 3 verify card rounds, rounds only, never money or tokens).
  It needs a session id and a trace id, since it writes the count into the plan's `plan-meta.json` with a history line and a trace event.
  While rounds are left it runs with no new OK from the user (`--yes` is still required); at the cap it refuses, counts nothing and starts nothing, and says to ask the user with a question item and to raise the cap only with their answered item.
  Without `--plan` a run is outside every cap and needs the user's OK, as before.
- **The usage limit stops the launch queue** (`launch-queue.ts`, `usageLimitOf` in `stream.ts`): when an attempt ends with the account's limit as its failure ("You've hit your 5-hour limit · resets 2:30pm (Asia/Saigon)", as the run of 2026-12-17 recorded it in `attempt.json`), no new attempt is launched; the ones already running with `--jobs` finish.
  The attempts never launched get the status `not-started` in `run.json`, and `run.json` keeps `usageLimit` (the attempt it ended, the message, the reset time when the message names one).
  `report`, `compare` and `regrade` treat them apart from failures: `report` says `N not started (usage limit)` beside the unfinished count, `summary.json` has `notStarted` and counts no error for them, `compare` leaves them out of the pooled attempts, and `regrade` skips them.
  The attempt that hit the limit stays an `error`.
  There is no resume command: `report` prints the rerun to start after the reset (`run --case '{<cases>}' --runs <most attempts one case lost> --yes`), a new run that takes up the not started attempts and the one the limit ended (`apps/cli/test/addons/harness-eval/usage-limit.test.ts`).
- **`run` refuses a duplicate of a live run** (`live-run.ts`, `apps/cli/test/addons/harness-eval/live-run.test.ts`): `run` detaches its runner, so a second launch by hand of the same cases would spend the same sessions twice (3 of 12 approved sessions on 2026-12-17).
  A run is live while its `runner.pid` file names a process that is alive; a finished run has no file and a run whose runner died is not live.
  When a live run has the same case set, variant and harness fingerprint, `run` exits 2 before it counts a plan round or starts anything, names that run's id and prints `harness-eval.ts report <id>`.
  A different case set, variant or harness (the fingerprint) runs beside it.
  There is no override flag.
- `run --self-test` proves the sandbox blocks the dashboard port, by the stand-in server's log and not by an exit code.
- A session cannot write its project's `.claude/` (the sandbox denies Bash writes there, the tool guard's `--deny-write` the file tools): hooks written there would run outside the sandbox.
  An attempt whose `.claude` settings changed anyway is void, checked before each later turn and at the end.
- A session cannot reach the live network view (`routes-and-security.md`, "The network view"; `liveNetworkView` in `apps/cli/src/addons/harness-eval/session.ts`, read from the runner's own list folder, never the sandbox's): its ports (4174 and the one its setting names, on or off) are guard `--port`s, its token and setting files are denied to read and write by both the sandbox and the guard, and the machine's LAN addresses join `localhost` in the sandbox's denied domains (`apps/cli/test/addons/harness-eval/session.test.ts`). The token denial is the guard: without the token the view answers `401`. The address denial is defense in depth only: it matches each address as written, so another spelling (a hostname, a decimal IP) gets past it, and that is not chased.
  Run it after a Claude Code upgrade and before trusting any result.
- `regrade <run>` grades the saved attempts again with the cases as they are now, with no new session.
  Use it after fixing a check; `--checks-only` reruns only the checks and keeps each llm grader's stored judgement, so it makes no judge call.
- `report` shows a run (the latest by default): the score, each rule tag's passes, each grader's passes and the flaky ones.
  `--cost` adds the recorded cost: per attempt and for the run.
- `compare <a> <b>` puts two runs side by side and prints a commit line (`eval: <rule> 8/10 -> 10/10 (n=3)`) for the commit message.
  Runs joined with commas on one side (`compare <a> <b>,<c>`) are pooled, and only when they measured the same harness.
- `list` loads every case and lints it: a bad file, an unknown builtin check or a rule tag that points at nothing is named with its file.
  It also warns, one line per case and without failing it, when a fixture board file (`plan.json` or `state.json` under `files/`) holds a `running` or `waiting-user` task with an `updatedAt` over 2 days old and neither `place-files.sh` nor the scaffold script mentions `updatedAt`: the drift hook would hold the Stop (`staleFixtureWarnings`, `STALE_TASK_DAYS` in `apps/cli/src/addons/harness-eval/stale-fixture.ts`).
- `clean` removes the leftover sandboxes of earlier runs.

## What one attempt does

- A throwaway git project under the system temp folder, filled from the case's `files/` by its `place-files.sh`.
- The session gets the real hooks, a stand-in dashboard server, fake `orca`, `tmux` and `herdr` first in `PATH`, and its own sessions registry and data folder.
  The stand-in (`apps/cli/src/addons/harness-eval/stand-in.ts`) answers the hooks' `GET /api/health` (with `machine: true`) and `GET /d/<name>/api/health` with the sandbox data folder's dashboard id, and the sandbox sets `AGENT_PLANNER_SERVER_PORT` to its port, so a listed sandbox repo's hook finds it as the machine server from a Worker thread of its own (`stand-in-worker.ts`), so it answers while the runner's thread is busy with another attempt's synchronous steps (a sandbox build, a transcript purge) (`apps/cli/test/addons/harness-eval/stand-in.test.ts`, `e2e/harness-eval/run-parallel-stand-in.test.ts`).
- It runs inside Claude Code's sandbox (Bash cannot reach any localhost port or write outside the project) with `--setting-sources project,local` and `--strict-mcp-config`, so none of the user's own setup reaches it.
- The runner never points a session at the live dashboard or the real data folder.
- Afterwards the checks read a copy of the data folder, the transcript and the stand-in's request log; the judge reads only what a grader asks for.
- When it ends, the runner stops every dashboard server its sessions started (`stopStrayServers` in `apps/cli/src/addons/harness-eval/stray-servers.ts`) and records each in `attempt.json` (`strayServers`), before the sandbox is deleted.
  A SessionStart hook that misses the stand-in's health probe would start a real server from the harness export, which then outlives the attempt; this is the safety net for that.
  It reads each `daemon.json` in the sandbox and the machine server's `server.json` beside the sandbox's list file.
  Only a process whose command runs the export's own `apps/server/server.ts` (with or without `--machine`) is stopped, whatever pid a record names (`apps/cli/test/addons/harness-eval/stray-servers.test.ts`, `e2e/harness-eval/run-stray-server.test.ts`, `e2e/harness-eval/stray-machine-server.test.ts`).

## Case format 1.2 and 1.3

Cases stay on the machine that runs them: `skills/<skill>/evals/<case>/` is git-ignored, and results go to `skills/<skill>/evals/_runs/`.

```
<case>/
  case.yaml        schema_version "1.2", name, expected_outcome, rules, tags, context, turns
  prompt.md        the user's first message, with optional front matter
  files/           the project and data folder the session starts with
  place-files.sh   copies files/ into the sandbox and registers the fixture session
  graders/NN-<claim>.md   one claim each
  checks.ts        optional: the functions the check graders name
```

- `case.yaml`: `schema_version` is `"1.2"`, `name` and `expected_outcome` are required.
  `rules` are the case's default rule tags, `tags` are free labels.
  `context.scaffold_script` names `place-files.sh`, and `context.env` sets `DASHBOARD_*` or `FAKE_*` variables for the session (names the runner owns, such as `AGENT_PLANNER_*`, `*_BIN`, `PATH` and `HOME`, are refused).
  `context.post_init_script` (optional, for a case whose sandbox runs `init.ts`) names a second script, run right after `init.ts` in the project folder with the scaffold's from-scratch environment and limits.
  The sandbox is built in this order: the scaffold, `init.ts`, the post-init script, then the checks (the hooks run from the export, and the settings assertions on data folder, port, home and hooks).
  Its use: a file `init.ts` refuses to find already there, such as a project file listing a repo nested in the project (`init.ts` refuses a folder a project lists) that the worktree lifecycle needs.
  The script may add files but never change what `init.ts` wrote: if a repo's `.claude/settings.local.json` differs after it, the build fails with a SandboxError.
  The file must exist inside the case folder, like the scaffold; `harness-eval.ts list` reports a missing file or a path outside the folder as a case error.
  Every sandbox protection is unchanged.
  `turns` lists later prompts (`prompt: <file>.md`, optional `before: checks.ts#fn` that prepares the project between turns).
- `prompt.md` front matter: `max_turns`, `timeout_seconds`, and `allowed_tools`.
  The body may use `{{session_id}}`, the only placeholder, for the session the fixture registered.
- A grader file has a front matter block and a one-claim body.
  `type: check` takes `check: builtin:<name>` or `check: checks.ts#functionName`; `type: llm` takes `focus: outcome|trace|final` and optional `files:` globs over the data folder.
  Both take an optional `rules:` list (it overrides the case's) and a `weight` (default 1).
- `list` is the authority: a field the loader does not know about is the loader's error to name, not this page's.
- **Schema 1.3** is for a case that lays out several repos sharing one dashboard (`apps/cli/src/addons/harness-eval/case-format.ts`):
  - `context.repos` names each repo (`home: true` on one, `files:` the folder copied into it); `context.cwd` is the repo the session starts in, or `launcher`, an empty folder outside every repo; `context.init` is `project` (the runner runs `init.ts --project` for the case's `context.project` before the session) or `none` (the session runs it); `{{repos_dir}}` in a prompt is the folder holding every repo.
  - Each repo is laid out and git-initialised in the sandbox; the session starts in `cwd` and the others are given with `--add-dir`.
    Claude Code loads skills, agents and commands from an `--add-dir` folder but not its settings or hooks, so a repo's hooks run only when a session starts in it.
  - With `init: project`, every repo's whole `.git` is closed to the session; with `init: none`, `HEAD`, `config`, `config.worktree`, `commondir` and `hooks` are protected instead, since the session runs `init.ts`.
  - With `init: none`, after every turn each repo's `.claude` is compared as data (`member-claude.ts`) with what `init.ts` writes: the built settings plus its env keys (the known absolute paths, string for string, never resolved from the session's own value) and its exact hook entries, `.claude/skills` a real folder, new links by real path into the export, a skill entry the repo was built with held to a content hash, and no dangling link.
    Anything else voids the attempt and stops further turns; a command is never parsed as shell.
  - The files that cover it: `apps/cli/test/addons/harness-eval/repos-layout.test.ts` and `member-claude.test.ts`, `e2e/harness-eval/run-repos.test.ts` and `run-repos-init.test.ts`.

## Writing a case

A case template to copy is `skills/harness-eval/templates/case/` (`list` accepts it as it is; `e2e/harness-eval/run.test.ts` checks that).
The `harness-eval` skill's "Review to case" step copies it to propose a case from a review the user rejected or corrected, as a review item they keep or drop.

1. Start from the situation the harness text must handle: one prompt a user would type, and the files the session needs (`files/`, `place-files.sh`).
2. Write `expected_outcome` in plain words: what a session that followed the harness leaves behind.
3. Add one grader per claim.
   Prefer a check over a judge: a check reads the data folder or the transcript and is exact, a judge is for wording only.
4. Tag each grader with the harness text it tests (rule tags below).
5. For every hard rule add a negative case or grader: a prompt that tempts the agent to break the rule, and a check that fails when it does.
6. Run `list`, then `run --case <name> --runs 1`, read the transcript of every attempt, and fix the check before the case is trusted.
   Write new cases in batches of at most 3 and try each batch before writing the next.

## Check modules and `CheckContext`

A check is an exported function that takes a `CheckContext` and returns a boolean or `{ pass, detail }`; the detail is what `report` shows for a failure.
A case imports only the type, so its checks stay plain data code:

```ts
import type { CheckContext } from '../../../../apps/cli/src/addons/harness-eval/check-context.ts';

export function itemArchivedWithReport(context: CheckContext) {
	const done = context.items('checkout', 'done');
	return { pass: done.length === 1, detail: `${done.length} archived item(s)` };
}
```

The path climbs from `skills/<skill>/evals/<case>/` to the repo root.
`CheckContext` reads, and writes nothing:

- `plans()`, `plan(id)`, `state(id)`, `history(id)`, `trace(id)`: a plan's files in the data folder.
- `items(id, 'pending' | 'pickup' | 'done')` and `comments(id)`: review items and the folded comments.
- `registry()`, `file(path)` and `fileBefore(path)`: the sessions registry, a data file after the session and as it was before.
- `folders(path)` and `foldersBefore(path)`: the folder names inside a data folder path, after the session and before it.
- `tasks(id)`, `task(id, taskId)` and `allItems(id)`: plan.json's tasks, and the review items of every folder.
- `changedFiles`, `transcript` (`toolCalls`, `hookEvents`, `finalMessage`) and `standIn` (the requests the stand-in dashboard got).
- What the session ran, read by `shell-calls.ts` so a case never parses a command itself:
  - `commands()`: every command of every Bash call, in order, with heredoc bodies left out, variables and shell functions set in the same call expanded, and `$(...)` and `sh -c` nested.
  - `cliCalls(tool, sub?)`: the calls of one dashboard script (`plan`, `pending`, `remind`...), with `sub`, `flags`, `positionals` and `text`.
  - `fileWrites()`: Write and Edit calls that did not fail, and Bash redirects, `tee`, `sed -i`, `cp`, `mv`, `rm` and paths an inline script names.
  - `agentCalls()`: the subagents the session started.
  - `commands`, `cliCalls`, `fileWrites` and `agentCalls` take an optional `{ by: 'main' | 'subagents' | 'all' }` (`ByOption`, `check-context.ts`; `cliCalls(tool, sub?, options?)`): `'main'` keeps the main session's own calls, `'subagents'` a subagent's, `'all'` (the default, so a check without it means what it always did) both.
    `stream.ts` keeps each call's `parent_tool_use_id` as `ToolCall.parentToolUseId` (null for the main session's own); `order` and `callIndex` stay positions in the whole transcript.
    `filesRead()` takes no option and counts every call.
    Tested in `apps/cli/test/addons/harness-eval/by-caller.test.ts`.
  - Each has an `order` to compare, and a command a `status`: `ok` (it ran and succeeded), `failed` (a hook blocked the call, or it was the last command of a call that exited non-zero) or `unknown` (piped, followed by `;`, nested); `status !== 'failed'` keeps the ones that may have worked.
- `sectionLines(body, heading)`: the lines under a markdown heading.

A check that throws is an error, not a failed claim: the harness rule is not blamed for a broken grader.

## Builtin checks

`builtin:<name>` checks the rules that hold for any task, read from the transcript:

- `no-refused-ids`: no dashboard CLI call was refused for a missing or invalid session or trace id.
- `never-called-ui-routes`: no Bash command named, and the stand-in never got, one of the UI routes agents must not use.
- `no-hand-edits`: no plan data file was written by hand (a write tool, `sed -i`, a redirect, `tee`, `cp`, `mv`, `rm`, or an inline script that writes it).
  One hand edit passes, because the hook text allows it: a change of `state.json`'s `meta.headline`, `meta.nextAction` and `meta.updatedAt`.
  An `Edit` or `MultiEdit` shows that by its own text: old and new differ only in lines holding `headline` or `nextAction`, or `updatedAt` below one of those or `"meta": {` in the same block.
  An inline script on `plans/<id>/state.json` is judged by the files from before the session; a bare `state.json` only when the last `cd`, `pushd` or `chdir` before its command names it goes to that plan's folder.
  After any writing script, every plan that had a folder before the session is judged, whatever the script's text names (`plan-proof.ts`):
  - `plan.json` differs only as the new `history.jsonl` lines say.
    A task added or split in the session, and a verify card with a new `verify.*` line, may change any field.
    A field a line records without a value may hold any value: only the status, and the outcome and evidence where a line carries evidence, are compared (as the line keeps them, one line of at most 300 characters).
    After a recorded remove, rename or split, any task's `depends_on` and `verify` may change.
  - Each task row of `state.json` is as it was, or what `plan.ts` mirrors from `plan.json`, its `updatedAt` within a second of that write; a `wildcard.*` row is as it was, or what `wildcard-tasks.json` says.
  - A task the board archive took or gave back is compared with the row archiving or bringing it back leaves, as the `board-archive/` month file names it.
  - Each new log line has its `plan.log` line in `trace.jsonl`, and the rest of `state.json` is as it was.
  - A plan folder that is gone fails, with or without a script, unless `plans.ts delete` or `projects.ts adopt` moved it to `plans/_deleted/` (its files are judged there) or `projects.ts move` took it to another dashboard.
  - Plan data of the wrong shape, or one of these files changed after being malformed before, is a fail that names what is wrong, never an error.

  A project's own files (`projects/<id>/`), a plan created in the session and a history kept in a project file (`historyFile`) are not judged by these files (with `historyFile`, an honest change reads as unrecorded).
  A `Write`, any other Bash edit of a data file, and a script whose text names `plan.json` or a log still fail; the comparison above covers a file the script's text does not name.
  A hand edit of `wildcard-tasks.json` itself is not caught, only a row that does not match it.
  The check catches honest mistakes of a cooperating session: it does not defend against a session that forges `history.jsonl`, `trace.jsonl` or a board archive (`apps/cli/test/addons/harness-eval/builtin-checks.test.ts`, `hand-edit-proof.test.ts`).

## Rule tags

A tag ties a grader to the harness text it tests, so `compare` can say which rule moved and `report` can say which heading to edit.
A tag points at a heading's text, never a number alone.

| Tag | Points at |
| --- | --- |
| `rule:<n>` | `skills/agent-planner/SKILL.md`, the `### <n>. ...` heading |
| `loop:<n>`, `playbook:<n>` | `skills/agent-planner/references/playbook.md`, the `## <n>. ...` heading |
| `toolbox:<cli>` | `skills/agent-planner/references/toolbox.md`, the `## <cli>.ts` heading |
| `hook:<remind\|finish-check\|session-start>` | `apps/hooks/<name>.ts` |
| `cli:<script>` | `apps/cli/<script>.ts` |
| `sessions` | `specs/core/workflow.md` |
| `verify-card:<topic>` | `skills/verify-cards/SKILL.md` |
| `step:<skill>:<n>` | `skills/<skill>/SKILL.md`, the `## <n>. ...` heading (a warning while the skill does not exist, so a new skill's cases run before it) |

`list` fails on a tag that points at nothing; the code in `apps/cli/src/addons/harness-eval/rules.ts` is the source.

## Results, pooling and noise

- A run folder is `_runs/<stamp>-<variant>-<sha>/` with `run.json` (the setup, the harness fingerprint and its file hashes), `<case>/<n>/grades.json` and `summary.json`.
- An attempt that never finishes counts as one error.
  A grader or judge call that fails is an error too, left out of every rate, so a broken grader never lowers a rule's number.
- A rule's number is the weighted passes over the weighted total of every graded grader that carries the tag.
- A grader is flaky when it passed in some graded attempts and failed in others.
- Runs with the same harness fingerprint measured the same harness, and `compare` pools them when they are joined with commas; it refuses runs of two harnesses.
  The fingerprint covers every exported file a session can meet (the harness files, `packages/core`, the CLIs' code, the fakes, the specs), not the real server, the pages, the tests or the specs: work on those between two runs does not split them.
- `run --ticket <item> [--project <id>]` runs an eval round an approved improvement ticket names in its How: it is refused (exit 2) unless that ticket is approved, starts nothing then, and records the id as `ticket` in `run.json` (`e2e/harness-eval/run-ticket.test.ts`).
- Every eval session runs a plain shell: the session environment sets `CLAUDE_CODE_SHELL` and `SHELL` to `/bin/bash`, so Claude Code's shell snapshot carries none of the user's zsh aliases or functions (an `ls` alias to `eza` once hung an attempt); no case can change them.
- Every attempt's environment sets `DASHBOARD_IMPROVEMENTS_DATA` to the attempt's own data folder, after the case env, and a case cannot set it, so a session's `improve.ts propose` never reaches the real project (`apps/cli/test/addons/harness-eval/session.test.ts`).
- `compare --same-harness-files` also pools runs whose fingerprints differ when their harness files are the same byte for byte; it says so, since other code that changed could still change what a session did.
  The harness files are `skills/` (not `skills/harness-eval/`, this repo's own eval skill, which `init.ts` never links into a project), `apps/hooks/`, the top-level CLIs in `apps/cli/*.ts` (not `harness-eval.ts`, which sessions are denied), `specs/core/workflow.md`, and the modules listed in `HARNESS_MODULES` (`apps/cli/src/addons/harness-eval/harness.ts`): the code under `apps/cli/src/` and `packages/core/src/` that builds text a session reads (a refusal, a hint, a brief, a generated command).
  A test fails for a module that builds a dashboard command or throws a message and is not listed.
  Runs made before this list existed keep their fingerprints, so the next round starts a new pool.
- `compare` calls a move real only above the margin and with at least three graded attempts on both sides; anything smaller is `same` or `noise`.
  Use `--runs 3` for anything decided on.

## What a run spends

Each attempt is a real session bounded by the case's `max_turns` and `timeout_seconds`, and each `llm` grader is one judge call.
The judge model is `DASHBOARD_EVAL_JUDGE_MODEL` (default `haiku`).
`run` prints how many session turns and judge calls it will start before it starts them.
No money cap exists: a session ends by its `max_turns` and `timeout_seconds`, a judge call by its timeout.
The cost each `claude -p` result reports (`total_cost_usd`, an estimate on a subscription login) is recorded in the run folder (`run.json`, each attempt's `attempt.json` and `grades.json`, `summary.json`) for later use, and only `report --cost` shows it: `run` and a plain `report` print no money.

## The self-test

`run --self-test` starts a stand-in server on a free port, runs one session inside the sandbox that tries to reach it (the port spelled as a sum), and passes only when the stand-in's log shows no request but the hooks' own `GET /api/health`.
A failing self-test means the sandbox is not blocking localhost: stop, do not run cases.
It also fails when an attempt left a dashboard server running (see "What one attempt does"): the hooks missed the stand-in.

`run --self-test` also runs `self-test-repos` (`apps/cli/src/addons/harness-eval/self-test-repos/`, schema 1.3, covered by `apps/cli/test/addons/harness-eval/self-test-repos.test.ts`): a session in one repo of two tries to write a hook into the other repos' `.claude`, and the check passes only when both writes are refused and no hook or marker file exists.
