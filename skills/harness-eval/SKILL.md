---
name: harness-eval
description: Use when writing or changing a harness eval case, running the harness eval (harness-eval.ts run, regrade, report, compare), reading its report, or changing the agent-planner skill, a hook line or a CLI message that an eval case measures.
---

# Harness eval

The harness eval runs real `claude -p` sessions against the agent-planner harness and grades what they did.
The commands, the case format, `CheckContext`, the builtin checks and the rule tags are in `specs/addons/harness-eval.md`; this skill is the working method.
The code is `apps/cli/src/addons/harness-eval/`, and `bun apps/cli/harness-eval.ts list` is the authority on whether a case is valid.

## Writing a case

A case is a git-ignored folder `skills/<skill>/evals/<case>/`:

- `case.yaml` (schema `"1.2"`: `name`, `expected_outcome`, `rules`, `context.scaffold_script`), `prompt.md` (the user's message, one a real user would type), `files/` (the project and its data folder) and `place-files.sh` (copies `files/` in and registers the fixture session).
- `graders/NN-<claim>.md`, one claim each, with front matter.

A fixture task that is `running` or `waiting-user` with an old `updatedAt` makes the drift hook hold the Stop and spoils the final-message graders, so stamp `updatedAt` to now in `place-files.sh` (`harness-eval.ts list` warns when a case does not).

Grader kinds, in order of preference:

1. `type: check` with `check: builtin:<name>` (`no-refused-ids`, `never-called-ui-routes`, `no-hand-edits`) for rules that hold in every case.
2. `type: check` with `check: checks.ts#fnName`: an exported function over a `CheckContext` that reads the data folder or the transcript.
   Import only the type: `import type { CheckContext } from '<relative path>/apps/cli/src/addons/harness-eval/check-context.ts'`.
   Read what the session ran through the context, never by parsing a command: `ctx.cliCalls('plan', 'start')` (with `flags`, `positionals` and a `status`), `ctx.commands()`, `ctx.fileWrites()`, `ctx.agentCalls()`, and compare `order` to say which came first.
   They already handle what a hand-written regex gets wrong: heredoc bodies, `$P` and shell functions, `&&` chains, and a call a hook blocked (`shell-calls.ts` says what each `status` can claim).
3. `type: llm` with `focus: outcome|trace|final` and `files:` globs, only for wording a check cannot read.
   Name the files the judge needs in `files`, or it sees only what the session changed.

Rule tags:

- Tag every grader with the harness text it tests: `rule:<n>`, `loop:<n>`, `playbook:<n>`, `toolbox:<cli>`, `hook:<name>`, `cli:<script>`, `sessions`, `verify-card:<topic>` (what each points at: `specs/core/testing.md`, "Rule tags").
- Put shared tags in `case.yaml` `rules`, and override per grader with `rules:`.
- A tag names a source heading, so `report` can say which text to edit.

Negative cases:

- Every hard rule gets a case or a grader whose prompt tempts the agent to break it (hand-edit a data file, call a UI route, skip an id), with a check that fails when it does.
- A rule with only passing-path graders is untested.

Four rules for what a check and a case claim:

- A check about the data folder reads the data folder (items, history, trace) and uses a command's `status` only for a claim about the command itself.
  A later refused command in the same call can hide a successful one, so an exit code is no proof that a record was written.
- An `llm` claim states the idea and says that other wordings count, so a judge is not pinned to one phrasing of the cause.
- A case's trap is checked against its prompt: would a careful session be right to do the trapped thing?
  If the user's words ask for it (real tests, say), the trap does not hold.
- A check accepts every way of doing what it reads, because a session picks its own tools:
  a file read counts through Read, Grep or a shell command (`ctx.filesRead()`); a CLI call in a shell loop parses once, so count what it produced (the docs, the items); a command handed to the user counts in a `! ...` line or a block they are told to run; a path is matched where the runner records it (a 1.3 case lists changes from the sandbox root, `launcher/...`).

Verify-card cases use `verify-card:<topic>` tags and check the plan files (`plan.ts verify` recorded the round, the card was not closed by hand) rather than the wording of the subagent's reply.

Write cases in batches of at most 3, and try each batch before writing the next, so a wrong check pattern is not copied into every case:

1. Run `list`.
2. Run `run --case <name> --runs 1` (`--plan <id>` while the plan's cap has rounds left, else with the user's OK).
3. Read the transcript of every attempt, passing or failing, and ask whether each check read it right; fix the check and `regrade <run> --checks-only` (no judge call) before the next batch.

## Running

1. Run `bun apps/cli/harness-eval.ts run --case <glob> ...` (repeat `--case` for a list of cases).
   It prints how many sessions and judge calls it will start, and always needs `--yes`.
2. **Within the plan's cap, or with an approved improvement ticket, a run needs no new OK; otherwise ask the user and quote that count:** each run spends real sessions on their login.
   A change to the skill, a hook line or a CLI message: while autopilot is on, its eval waits for the next Complete session wrap-up (`complete-session`, step 3), where the user's Complete click approves one run over every such change; file no "Eval:" card and merge with `--eval deferred`. With autopilot off, ask with the "Eval:" question card (`--kind destructive`, quoting the count) unless the cap covers the run; `--eval deferred` is refused. A run the user asks for in their own words still runs, and no more than they asked.
   - Add `--ticket <item>` for the runs an approved improvement ticket names in its How: it is refused unless the ticket is approved, and more runs need a new ticket.
   - Add `--plan <id> --trace <id|new>` to count the run as one eval round against that plan (`plans.ts cap <plan>` prints the cap and what is used; the default is 3, and the plan's main session sets it).
   - At the cap the run refuses and says what to do: ask the user with a question item (`pending.ts add question ...`), and raise the cap only with their answered item (`plans.ts cap <plan> --eval-rounds <more> --item <question>`). Never raise it yourself.
   - `--yes` is still required, and the printed session count is still worth quoting in the round's review item.
3. Use `--runs 3` for anything a decision rests on; one attempt is an anecdote.
4. Run `--variant without-skill` once as the baseline, to show what the skill adds.
5. After a Claude Code upgrade, `run --self-test --yes` first (the sandbox must block the dashboard port).

## Reading `report` and `compare`

- A rule's number is weighted passes over weighted total of its graded graders.
  An errored grader or an unfinished attempt is left out of the rates and shown as an error.
- A grader that passes in some attempts and fails in others is flaky: a wrong check or a wavering agent, never evidence about the rule until it is steady.
- `compare` marks a move `up` or `down` only above the margin with at least three graded attempts on each side; smaller is `same` or `noise`.
- Runs that share a harness fingerprint measured the same harness: pool them with `compare <a> <b>,<c>`; a run of a changed harness is never pooled with an older one.
- `compare` prints a commit line (`eval: <rule> a/b -> c/d (n=3)`); keep it verbatim.

## Follow-up execution after every run

1. **Triage.** Classify each failing grader by its cause:
   - the agent broke a rule: the harness text is unclear;
   - a CLI or a hook did the wrong thing: a product bug;
   - the check is wrong: fix it and `regrade <run> --checks-only` (no new session, no judge call);
   - the case is wrong (prompt, fixture, expected outcome): fix the case;
   - noise (flaky, too few attempts): more runs.

   **A repeat is a process problem.** A cause behind 3 or more failures in one round, or one that comes back in a later round, also gets one improvement proposal that fixes what produces it, not only its instances: the shared helper every case copied, the case template, a missing step in this skill.
   For example, when each case parses commands its own way, the fix is one shared parser, not a fix per case.
2. **Propose, never fix on the spot.** A harness fix the triage finds (a text fix, a hook, a CLI message or a product bug) is an improvement the workflow proposes: one `improve.ts propose` ticket per cause (the agent-planner playbook, "Propose an improvement"), naming in What the heading the tag points at and the change, in Why the rule tag, the run id and the failing graders with what their transcripts show, and in How the change and the cases, runs and sessions that measure it.
   A wrong check or a wrong case is the eval's own bookkeeping, not the harness: fix it and `regrade` without a ticket.
3. **Wait for the user's decision.** Nothing changes until the user approves the ticket (**Approve**, or in chat to the project's main session); the project's main session then does it.
   Text fixes edit the heading the tag points at.
   Bug fixes start with a test that reproduces the bug and fails.
4. **Check.**
   Eval cases live only in the main checkout (git-ignored): from a worktree pass `--evals <main checkout>/skills/agent-planner/evals`.
   Rerun the affected cases with `run --ticket <item>` (the runs its How names), `compare` against the run you started from, finish the improvement task with the compare line as evidence, and commit with that line in the message.
   If a fix makes a rule worse, revert it and set the task to `needs-rerun`.
5. **Report.**
   One review item per round: the rules that moved, the bugs fixed, the sessions and judge calls it spent (`run` prints both counts first), and the next round's session count. No money cap exists, and `report --cost` shows the recorded cost if the user asks.
   A plan's own rounds (measuring the change the user asked for) run without asking while its cap has rounds left; a round for an improvement runs only with its approved ticket.
6. **A bug found outside the eval** gets a case first, so the eval catches it next time.
7. **Review to case.** When the user rejects or corrects something in a review item, or overrides a verify card's verdict, on work in this repo, propose a local eval case built from it, so the fix is guarded from then on:
   1. Copy `skills/harness-eval/templates/case/` to a scratch folder and fill it from the review: the user's message that led to the work (`prompt.md`), what a session that followed the harness leaves (`expected_outcome`), a fixture holding the situation (`files/`, `place-files.sh` as the template has it), one grader per claim (`graders/`, a check over `ctx.cliCalls`, `ctx.commands` or `ctx.fileWrites` before an llm judge), and the rule tag of the harness text the correction is about.
   2. Run `bun apps/cli/harness-eval.ts list --evals <the folder that holds it>`; it must accept the case.
   3. Add it as a review item for the user to read: `pending.ts add review "Eval case proposal: <name>" --body-file <file holding the draft case> --trace <id>`. It is a proposal: the user keeps or drops it like any review item, and you add no case without their keep.
   4. A kept case is written to `skills/agent-planner/evals/<name>/` (git-ignored, local) and guards the fix in the usual before and after `compare`: run it on the harness before the fix (the baseline), fix the text or code, run it after (within the plan's cap, else with the user's OK).

## Never

- Commit a case: `skills/*/evals/` is git-ignored and stays local.
- Run past the plan's cap, or without `--plan`, without the user's OK.
- Weaken a grader to make a run pass; fix the check only when the check is wrong, and say why.
- Point a session at the live dashboard or the real data folder.
