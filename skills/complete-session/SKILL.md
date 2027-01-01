---
name: complete-session
description: Use when the hook or a dashboard message says the user pressed Complete session on a session summary card ("The user pressed Complete session on summary card <id>"), or when the user asks to wrap up, complete or close the session with the docs, harness, eval and verify results. Not for pausing (use pause-autopilot) and not for a plain Mark read.
---

# Complete a session

The user pressed **Complete session** on a Session summary card.
That click is the user's order for the whole wrap-up below, not a status change.
Read the `agent-planner` skill first for ids, traces and the board.
The behaviour in full is in `specs/addons/autopilot.md` ("The session summary") in `$AGENT_PLANNER_HOME`.

The card is yours to close, and only at the last step (8): `remind.ts --complete-summary` is the one way it leaves Review after the click.
**The card stays open while any work the wrap-up started is open**: a lesson fix not yet approved and merged (or declined or rejected), a follow-up card not yet answered and the work its answer asks for, a worker or task still running.
Until then it stays in Review as "Completing session". `remind.ts --complete-summary` refuses while a task is running or was started, or a question or ticket card was filed, since the click, and names what is open.
Never close it with `pending.ts done`, `close.ts` or by hand, and never press the page's buttons for the user.

## Steps

Do them in order. Keep a visible plan and tick each step off.

1. **List what the session did.**
   Read the summary card (its window: `windowFrom` to `windowTo`), then collect:
   - the merges: `git log --merges --since=<windowFrom> --format='%h %s'` in each repo the card names;
   - the board's history (each plan's `history.jsonl`) and the decisions: the card's Decisions section and the repo's decisions log (`specs/decisions.md`);
   - the skill, hook line, CLI message and notice strings those commits changed (`git diff --stat <first>^..HEAD -- skills apps/hooks apps/cli`).
2. **Docs and harness pass.**
   Dispatch one worker (a branch of its own) with the `repo-specs` and `huy-documentor` audit method over exactly those changes: specs, the AGENTS.md tree, the agent-planner skill and playbook, hook lines, CLI help and the Brainstorm orientation.
   It fixes what drifted and cites the code for each claim.
   Merge it with `merge.ts` the way any worker branch is merged.
3. **One harness eval.**
   One run over every skill, hook and CLI-message change of step 1 (the `harness-eval` skill), including the ones merged with `--eval deferred` and the approved tickets' evals: `harness-eval.ts run` within the plan's cap, then `compare`.
   The user's Complete session click is the approval for this run; while autopilot is on no "Eval:" card is filed during the session or here.
   Record the compare line verbatim (`eval: <rule> a/b -> c/d (n=3)`).
   A run over the cap needs the user's OK: ask, never raise the cap.
4. **Verify results.**
   Run the plan's verify tasks, or, with none, a fresh-subagent verify of the session's main claims (the `verify-cards` skill).
   Then the full unit run and e2e: `bun run test:unit` and `bun run test:e2e`.
5. **Lessons: suggest a fix for each.**
   - **Gather** every lesson of the window (`windowFrom` of the card): `bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --lessons --since <windowFrom>` prints the `plan.ts log lesson` lines of the project and its plans as JSON, duplicates already grouped (`count`) and any a merge of the window is recorded as fixing marked (`fixedIn`). An empty `fixedIn` means not known, not unfixed: check the window's merges before proposing a fix, and for one a task fixed, record the link (step 6) and run the command again. Add the corrections the user made in chat that were never logged: log each with `plan.ts log lesson` first, then run the command again.
   - A lesson with `fixedIn` is listed as "fixed in <commit>" and not proposed again.
   - **Suggest** one fix per other lesson, in one line each: what went wrong, the cause, the proposed fix. Pick its kind: a harness change (a skill, a hook line, a CLI message or a check in code) goes through an improvement ticket (`improve.ts propose`, never started before the user approves it); a code bug becomes a task (`plan.ts add`); a note only when no fix is needed. Mark the recommended option.
   - Put them on **one** question card, "Lessons from this session: proposed fixes", one question per lesson with those options (`pending.ts add question ... --trace new`). While autopilot is on it takes the recommended options of the kinds it may take as usual; a harness ticket still needs its eval, which joins the next wrap-up's single eval (step 3).
   - With no lessons in the window, say so in the Results and skip the card.
6. **Carry out what the lessons card started.**
   - Keep going until every piece of work the wrap-up started is finished. Take them in this order, and re-check the list after each:
     - Each lesson fix: an approved ticket is started (`plan.ts start`), built by a worker and merged (`merge.ts`, with `--beyond` from the worker's "Beyond the request" line); a task for a code bug is done; a declined or rejected one needs nothing.
     - Link every task that fixes a lesson to it, so `--lessons` can name the commit: `plan.ts --project <id> log event "lesson fix: <task id> | <the lesson's what, as --lessons prints it>" --trace <trace>`.
       Link only a task that fixes the whole lesson.
     - Each follow-up card you filed (for example a question about failing eval cases): wait for the user's answer, then do the work the answer asks for.
     - Any worker or task of the wrap-up still running.
   - While something waits on the user, stop here and say what the card is waiting for. Do not write the Results as final and do not close the card. The next wake-up (an answer, a merge) continues from this step.
   - A fix that needs an eval joins the next wrap-up's single eval (step 3), not a new one.
7. **Write the Results, last.**
   Put these in one file in your scratchpad, short and plain; write or rewrite it only now, so it reports the outcome of step 6:
   - docs changed (files, one line each);
   - the eval line;
   - the verify verdicts;
   - the lessons, one line each with its approved fix and where it merged (`resultLine` of `--lessons`, its fix filled in), "fixed in <commit>" for the ones already fixed, or "declined";
   - the follow-up cards and what the user answered, and what was done;
   - failures, and what you did about each;
   - open items for the user (none, when you are about to close).
8. **Close the card.**
   `bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --complete-summary <summary card id> --result-file <path to the Results file>`
   Only when step 6 left nothing open. It appends the Results to the card and archives it as `session-completed`. It refuses without the user's click, and while wrap-up work is open.
9. **Tell the user in chat** the card id, the eval line and the verify verdicts, in three lines.

## Rules

- Autopilot's stop list still applies. On a failure you cannot fix in one try, a loop, a red verify, or anything destructive (a force push, a delete, a reset), stop and ask the user with a question item. Do not close the card then: the Results say what failed and the card stays "Completing session".
- The eval cap is the plan's. Never raise it yourself.
- Never write or edit the summary card's body by hand; step 8 is the only writer.
- Nothing here turns autopilot on or off, and nothing messages the Brainstorm session.
