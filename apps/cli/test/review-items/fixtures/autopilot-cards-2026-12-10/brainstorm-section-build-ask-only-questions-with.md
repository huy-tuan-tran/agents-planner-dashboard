---
kind: question
title: Brainstorm section: build ask-only questions with read-only answers and a CLI transform to a task, as planned?
task: apd-brainstorm
questionKind: direction
autopilotWaited: kind direction is on the stop list
---

## Question
Build a Brainstorm section (ask-only questions, read-only answers, turned into a task only through the CLI) with this plan?

## Context
You asked for a plan: a Brainstorm section above Pending review where you add a question that only gets an answer, with no work started. The answer stays read-only until the question is turned into a task through the CLI.

### The flow (revised with your note: an ask is discussed in place like any card)
1. **Ask.** You type a question in **Brainstorm** (above Pending review) and press **Ask**. It becomes a card of kind `ask`, with its own trace id from the start, like any card.
2. **Discuss in place, with the actions cards already have.** Comment on a block or the whole card, **Send to agent now**, **Move to pickup**, **Complete**, the comment threads, and the session's `close.ts resolve|reject|followup`. All of it goes on the ask's own trace (`pending.ts list` shows it, and the Traces tab follows it as one thread). The session's answers arrive as comment replies or `ask.ts answer` blocks on the card.
3. **Read only while it is in Brainstorm.** Any session working on an ask may only read and answer. `ask.ts answer` and `close.ts` on an ask refuse if the repo changed since `pending.ts pickup` (HEAD and `git status` are recorded at pickup). `plan.ts start|set|finish` and `merge.ts` refuse to run under an ask's trace. The answer text is frozen once given: a new comment gets a new answer, and nothing is edited in place.
4. **The two differences from other cards:**
   - **Transform into a task (CLI only):** `ask.ts transform <id> --task <new id> --phase <p> --title "<t>" --user-said "<your words>"` creates the project task **on the same trace id**, so the thread runs on from question to work to merge. It copies the question, answers and resolved comments into the task, moves the card out of Brainstorm (archived as `transformed → <task>`), and lifts the read-only rule for that trace from then on. Your words are checked fail-closed, as in `pending.ts answered`.
   - **Move back to Brainstorm:** a card in Pending review (a question or review, not a ticket or summary) gets a **Move to Brainstorm** action, your click. It keeps its id, trace and comments and becomes an ask, so it is read only from then on. The page sends no message, as with the other moves.
5. **Close without a task:** **Complete** on it, or `ask.ts close <id>`, archives it as "answered, no task".

### Build steps (one task each, run in parallel where the files differ)
| # | Step | Files | Effort |
|---|---|---|---|
| 1 | `ask` item kind and its states (open, answered, transformed, closed) in the inbox store | `packages/core/src/types/review-items.ts`, `storage/` | 15k |
| 2 | `apps/cli/ask.ts`: add, answer, transform (`--user-said`, same trace), close; the read-only guard in `pending.ts pickup`, `close.ts`, `plan.ts` and `merge.ts` for an ask's trace | `apps/cli/` | 35k |
| 3 | Routes: POST add from the page, and POST move-to-Brainstorm for a Pending review card (both guarded like the existing moves; text rendered as text); the existing comment, pickup, send-now and Complete routes accept an ask | `apps/server/src/routes/` | 20k |
| 4 | Brainstorm section above Pending review: input, list, answer, state badge, and the CLI line to turn it into a task | `apps/web/ui/review/` | 25k |
| 5 | Hook line: "N ask-only questions waiting: answer read only with ask.ts answer" (hook-line text needs an eval) | `apps/hooks/` | 10k + eval |
| 6 | Docs and harness: `specs/core/data-and-inbox.md` gets a "Brainstorm" section (the ask kind, its states, the read-only rule, transform, move back); `specs/core/routes-and-security.md` gets the two new routes and their guards; `specs/core/workflow.md` covers asking without starting work; `specs/decisions.md` gets an entry; root `AGENTS.md` and the `apps/*/AGENTS.md` rows are updated. In the agent-planner skill: `SKILL.md` rule 2 says an ask is answered read only and becomes work only through `ask.ts transform`; `references/playbook.md` gets an "Answer an ask, transform it" section; `references/toolbox.md` gets the `ask.ts` commands. The skill edits go in their own commit, with an eval before and after | specs, AGENTS.md, `skills/agent-planner/` | 20k + eval |
| 7 | Tests: answer refused after a file change, frozen after answer, transform needs your words, page add is guarded; an eval case "ask-only stays read-only" | tests, evals | 20k |

Total about 145k tokens plus one eval run. Merges go through autopilot while it is on; the hook line and skill edits wait for your eval OK.

## Options
- **Build it as planned (recommended)**: the main session answers, the CLI enforces read only, and transform is CLI-only with your words. Cost: about 125k tokens and one eval.
- **Answer with the ask session instead of the main session**: the existing read-only chat-engine session (every tool but reads denied) answers asks. Read only is then enforced by its tool policy, not by a git check. Cost: needs the chat-engine add-on and your Start; asks wait while it is not running.
- **Smaller first version: no page input**: asks are added with `ask.ts add` from chat; Brainstorm on the page only lists them. Cost: you can't ask from the page; about 85k tokens.

## Recommendation
Build it as planned. The main session is always there to answer. The git-state check makes "read only" a refusal rather than a promise. And transform through the CLI with your own words matches how answers and add-on switches already work. The ask session can be added later as a second answerer without changing the item format.

## How to answer

**Complete** picks the recommended option. Any other pick: comment it on this card (its name, or your own answer), then **Move to pickup**.
