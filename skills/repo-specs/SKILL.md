---
name: repo-specs
description: Creates and keeps true a repo's entry point and specs - the root AGENTS.md (a map of the code: the folders, where each feature lives, the rules that cross folders and how to work here, each pointing at the spec that holds it), one AGENTS.md per folder with rules of its own, and a specs/ folder that is the source of truth (an index, one page per area with every behaviour cited to the code, a decisions log, a roadmap). Use it whenever the user asks to write, set up, restructure, audit or fix a repo's AGENTS.md, CLAUDE.md, agent guides or specs, to "document this repo for agents", or to check the docs still match the code; also when a task changes behaviour (its spec changes in the same commit) and before a plan is marked done (check the guides and specs against what it changed), even if nobody says "spec". For a project's overview docs across repos use project-init; for one fact worth keeping across sessions use context-library.
---

# A repo's entry point and specs

A session starts by reading the repo's entry point, and what it finds there decides whether it works from the code's truth or from a guess.
This skill gives a repo two layers that stay true because each fact has one home:

- **The entry point** (`AGENTS.md` at the root, and one in each folder that has rules of its own) is a map: where things are, which spec holds each behaviour, the rules that cross folders and how to check work. It points; it never restates a spec.
- **The specs** (`specs/`) are the source of truth for what the code does and why, every behaviour cited to the code that does it.

Read the `agent-planner` skill first: it is the root playbook for ids, traces, the board and the inbox.
This skill changes repo files, which need no ids; the tasks, review items and plan steps it touches follow agent-planner's rules.
In a project across repos, the project's overview docs and its context entries point at each repo's entry files (`project-init`, steps 3 to 5).

## Which tier holds what

| It says | Its home | Not in |
| --- | --- | --- |
| What the code does, why, its limits and trade-offs | A spec page, citing the code (a path, a function or a constant by name) | A guide or the README restating it |
| Where things are, which spec holds a topic, the rules every change in a folder keeps, the commands that check work | That folder's `AGENTS.md`, each rule pointing at the spec that states it in full | A spec (it may link the guide, never defer to it) |
| Why one line or one function is the way it is | A code comment next to it | A spec quoting the line |
| A decision the user made: what, why, the trade-off they accepted, the commit | `specs/decisions.md` | A guide |
| An idea not built yet | `specs/roadmap/` (it cites no code); in a repo with an agent-planner dashboard, a Brainstorm ask instead (status `idea` for the wishlist) | A spec page that describes it as working |

A copy is the failure this layout prevents: a guide that restates a spec goes stale with the next commit, and the session that reads it trusts it.

## 1. Read what is there

- The entry files and docs: `git ls-files | grep -iE '(^|/)(agents|claude|readme)\.md$|^(docs|specs)/'`.
- The code's shape: the workspace manifest (`package.json` workspaces, `go.work`, a Cargo workspace), the top folders, each app's entry file, and the build, typecheck and test commands the manifest defines.
- In a project: its overview docs (`bun "$AGENT_PLANNER_HOME/apps/cli/docs.ts" list --project <id>`) and each repo's context entries (`bun "$AGENT_PLANNER_HOME/apps/cli/init.ts" --check --project <id>`).
- Text a person wrote (design notes, a team's conventions, a why) is kept: you may move it to its tier with the user's OK, never drop it.

## 2. Propose before writing

Show the user, in one message:
- each file you will create or change, with its headings;
- for each spec page, the area it covers and the code it cites;
- what moves (a README section that states behaviour becomes a spec section and leaves a pointer) and what you leave alone.

Write once the user agrees.
For a repo that already has an entry point, propose the change as headings added, moved and removed, not a rewrite.
A session nobody is watching (on `/loop`, say) asks through the inbox instead (agent-planner rule 2).

## 3. Write the entry point

The root `AGENTS.md`, at most about 100 lines, in this shape:

```
# <Repo> - Agent Guide

<What this repo is, in one or two lines.>
The behaviour is in the specs (`specs/`, indexed by `specs/README.md`), the source of truth; this file is the map of the code and the rules that cross folders, each pointing at the spec that holds it.

## Layout
| Folder | What | Its guide |

## Where each feature lives
| Feature | Behaviour | Main code |

## Rules that cross folders
- **<The rule in one line>** (`specs/<page>.md`, "<heading>").

## Working here
- <The typecheck and test commands, from the manifest.>
- A change in behaviour updates its spec in the same commit.
```

- A folder gets its own `AGENTS.md` only when it has rules of its own: the rules for code in that folder, each pointing at its spec, and the commands that build and check it.
- Keep one source: when both `AGENTS.md` and `CLAUDE.md` exist, one holds the text and the other only imports it (a file whose one line is `@AGENTS.md`) or is a symlink to it.
- A rule, a command list or a version is content: when a spec holds it, the guide names the page and heading instead.
- Write every path from the repo root (`apps/api/src/server.ts`, not `src/server.ts` in the `apps/api` row): a reader, `git grep` and the check in section 6 all resolve it from there.

## 4. Write the specs

- `specs/README.md`: what the specs are (the source of truth, every behaviour cited to code), the page to start with, a table of pages (page, what it holds), where the roadmap is, and a short "Writing a spec" list with the rules below.
- One page per area a developer works in (not per file), opening with "Part of the <repo> specs (the index is `README.md`)".
- `specs/decisions.md`: newest first; each entry gives the date, what was decided, why, the trade-off accepted, the page that specifies it and the commit.
  Create it with only its header when the repo has no decisions yet.
- `specs/roadmap/backlog.md` (agreed, ready to plan) and `wishlist.md` (still to discuss), only when there are ideas to hold and the repo has no agent-planner dashboard (with one, ideas live as Brainstorm asks, status `idea` for the wishlist).

Rules for every page:
- Check each behaviour in the code before writing it: open the file and name the path and the function or constant. A behaviour only inferred is a guess, and a spec is trusted.
- Name a constant rather than quoting its value, and do not write the value beside the name either (`MAX_UPLOAD_BYTES`, not "`MAX_UPLOAD_BYTES` (5 MB)"): the value changes, the name is found with `git grep`.
- One home per topic: link the page that holds it rather than repeating it.
- A spec never defers to a guide or a skill; when they disagree, the spec or the code is right and the other is fixed.
- One sentence per line, so a diff shows what changed.

In a project across repos, make the new index an entry file every session reads first: rerun `project-init` step 3 with the full repo list plus `--context <repo>=specs/README.md`, run its step 4 check, then point that area's overview doc at it (`docs.ts edit <doc> --project <id> --body-file <file>`).

## 5. Keep it true

| When | Do |
| --- | --- |
| A task changes behaviour | Update the spec page in the same commit as the code; a moved or renamed file or name updates every guide row and spec citation that names it (`git grep -n '<old>'`). Then find every other doc that states the old behaviour (`git grep -n` for its wording and its value: the README, a guide, a code comment) and make it a pointer to the spec page rather than a second copy. Do it before `plan.ts finish <task>`, and name the spec page in the evidence. |
| Before a plan is done (agent-planner playbook, "Finish a plan", before `plans.ts status <plan> done`) | Run the check below on what the plan changed (`git log --name-only` over its commits): each changed behaviour has its page updated and each citation still resolves. A gap is a task on the plan, done before the plan is. |
| The user asks for an audit | Run the check on the whole repo, report it, and fix only what the user picks. |

## 6. The check

| Check | How |
| --- | --- |
| Every path a guide or spec cites exists | Each backticked path in `AGENTS.md` files and `specs/**/*.md`, tested against `git ls-files` |
| Every function or constant cited still exists | `git grep -n '<name>'` |
| Every top folder and app is in the layout table, and each guide it names exists | `git ls-files` against the table |
| The index lists every spec page and names no missing one | `specs/*.md` against the table in `specs/README.md` |
| No guide restates a spec | A guide line that states behaviour (a limit, a value, the steps of a flow) becomes a pointer to its page |
| A behaviour the plan changed has its page updated | The plan's commits: a code file changed with no spec page changed in the same commit is a question to answer |

Report each failure as the file and line, what is wrong and the fix.

## 7. Report

Before you report, run the check in section 6 on every file you created or changed, and fix what fails: a path that does not resolve or a value beside a constant is caught there, not by the user.
Then tell the user each file created or changed, what moved where, what the check found and what is left.
When the user should read the change on the dashboard, add a review item that links the code (`pending.ts add review ... --worktree`, or `--commits` once committed; agent-planner rule 2).
