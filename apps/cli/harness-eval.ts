#!/usr/bin/env bun
// The harness eval runner: it runs the local cases (skills/agent-planner/evals/<case>/, git-ignored) as real Claude sessions in throwaway
// sandboxes, grades what each session left, and compares runs per rule, so a change to the skill, a hook line or a CLI message is judged on
// evidence. Every session is the user's own `claude -p` on their login (DASHBOARD_CLAUDE_BIN names a fake in tests).
//   bun apps/cli/harness-eval.ts run [--case <glob>]... [--runs <n>] [--variant current|without-skill] [--model <m>] [--jobs <n>] [--keep] [--yes]
//   bun apps/cli/harness-eval.ts run --plan <id> [--session <id>] --trace <id|new> [the flags above]   (counts one eval round against the plan's cap, plans.ts cap: within it the run needs
//                                                       no new OK from the user; at the cap it refuses and tells the session to ask the user with a question item)
//   bun apps/cli/harness-eval.ts run --ticket <item> [--project <id>] [the flags above]   (an eval round an improvement ticket asked for: refused unless the user approved that ticket;
//                                                       the ticket id is recorded in run.json)
//   bun apps/cli/harness-eval.ts run --self-test [--model <m>] [--keep] [--yes]
//   bun apps/cli/harness-eval.ts regrade <run> [--checks-only]   (--checks-only keeps the stored judgements: no judge call)
//   bun apps/cli/harness-eval.ts report [<run>]
//   bun apps/cli/harness-eval.ts compare <a>[,<a2>...] <b>[,<b2>...] [--margin <points>] [--same-harness-files]   (runs joined with commas are pooled; one harness only)
//   bun apps/cli/harness-eval.ts list [--case <glob>]...
// --case repeats: the cases matching any of the patterns are taken, and a pattern that matches none refuses the command (exit 2).
//   bun apps/cli/harness-eval.ts clean
// Every command takes --evals <dir> to read the cases from another folder (default skills/agent-planner/evals/ of the repo this CLI runs from).
// Results go to <evals>/_runs/<stamp>-<variant>-<sha>/ (results.ts): run.json is written up front with every attempt, so an attempt that never
// finishes counts as an error. `run` prints how many sessions and judge calls it will start and always needs --yes; a session is bounded
// by its case's max_turns and timeout_seconds, not by money. Attempts are graded right away (checks, and the judge through `claude -p` on haiku or DASHBOARD_EVAL_JUDGE_MODEL).
// `<run>` is a run's folder name or path. `--self-test` runs the runner's own sandbox checks (src/addons/harness-eval/self-test/, and self-test-repos/ for the several-repos layout) instead of the cases and
// exits 1 when it fails. `clean` removes the sandboxes left by runs that never finished. A --keep sandbox stays until you delete it.
// It needs no session id and no trace id: it writes nothing in a data folder, only its results folder, the harness export
// (~/.cache/agent-planner/evals/, or DASHBOARD_EVAL_CACHE) and the sandboxes under the system temp folder. The one exception is `run --plan <id>`,
// which counts the round in that plan's plan-meta.json and so needs a session id and a trace id.
// The runner is the harness-eval add-on (specs/addons/harness-eval.md): with the add-on off this exits 3 and loads none of it.

import { offRefusal, runHarnessEvalCli } from './src/addons/installed.ts';

const refusal = offRefusal('harness-eval', 'harness-eval.ts');
if (refusal) {
	console.error(refusal);
	process.exit(3);
}
await runHarnessEvalCli();
