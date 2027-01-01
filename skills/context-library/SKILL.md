---
name: context-library
description: Creates, fills and keeps true the context library of an agent-planner project or of a plan inside one - finds which dashboard's library to write, proposes the project's non-obvious facts and links (each checked against the repos, never a copy of a doc), saves them with a summary, tags and the right plan scope, and later reviews, updates, supersedes or removes items. Use it whenever the user asks what to add to a project's library, to add, review, fix, clean up or prune library notes or links, to set up a library for a project or a plan, or to keep something "for the next session" across a project's repos, to be the project's library session or hand library work to it, even if they never say "context.ts". For one quick save or search in the middle of other work, the agent-planner skill's "Context library" section is enough.
---

# The context library of a project

The library keeps what a session learned the hard way, so the next session finds it with one search instead of learning it again.
It belongs to one dashboard (`<data folder>/library/`), stays on this machine and is never committed, so a teammate never sees it: what the team needs goes in the repos' docs or the project's docs instead.
A project across repos has one dashboard, so one library serves all its repos and every plan in it; `--plans <id>` ties an item to one plan.

- The behaviour in full: `specs/addons/library.md` in `$AGENT_PLANNER_HOME`.
- The commands and their flags: the agent-planner skill's `references/toolbox.md`, "context.ts".
- The rules for one item (what to store, a title and summary, reading search results, the overlap flags): the agent-planner skill's "Context library".
- Every write needs a session id and a trace id (agent-planner rule 1); a library change answers no inbox item, so it takes `--trace new` unless it is work for an item in pickup.

## 1. Find the library

- The library is the one under `$AGENT_PLANNER_DATA`.
  A session in any repo of a project gets the home's data folder from its settings, so it writes the project's library from whichever repo it runs in.
- From outside the project (a session in an unrelated repo), find the project's dashboard with `bun "$AGENT_PLANNER_HOME/apps/cli/dashboards.ts" list --json` and pass `AGENT_PLANNER_DATA=<its dataDir>` on every command: a note written into another dashboard's library is invisible to the project's sessions.
- `context.ts session` says whether a library session curates it (section 6): while one is alive, send it your saves.
- `context.ts list` shows what is there.
  No library yet is fine: the first save makes it, and keyword search works from the first item.
- Semantic search needs `context.ts setup` (it downloads the model) and `context.ts eval`; both are the user's to run, so mention them when search quality matters and never run them yourself.

## 2. Choose what to add

1. Read what the project already says: its docs (`docs.ts --project <id> list`), each repo's entry files (`init.ts --check --project <id>` lists them) and `context.ts list`.
   Whatever they say stays there: a copy goes stale with the source's next commit, and a later session trusts the copy.
2. Look for what they leave out, the facts a session pays for:
   - a tie between repos that no doc names (a value two repos must keep equal, a file one repo generates from the other's);
   - a decision and its reason, a constraint, a trap and its fix, a convention found only in code;
   - a link worth coming back to, with what it answers.

   Leave out what anyone working on the project already knows (a frontend feature needs its backend endpoint first): an item earns its place only when a session would get the work wrong without it.
3. Check each fact in the code before you propose it: open the file it rests on and note the path and line.
   A wrong note misleads every session that finds it, and a fact only inferred is a guess.
4. Propose the list to the user: for each item the fact, why a session would not find it alone, and the file it rests on; then what you left out and why.
   Save once the user picks, unless they already said what to add.

Not a library item: a copy of an `AGENTS.md`, a spec, a PRD or an overview doc; a pointer to a doc the session start already lists (every session is told to read it anyway); a `.env` value or a token (the write is refused anyway); a progress note (the board holds it); a decision the user wants on record for the whole project (a project doc, `docs.ts add --project <id>`).

## 3. Save each item

```
bun "$AGENT_PLANNER_HOME/apps/cli/context.ts" note "<text>" --title "<title>" --summary "<summary>" --tags a,b [--plans <plan>] --trace new
bun "$AGENT_PLANNER_HOME/apps/cli/context.ts" link <url> --title "<title>" --description "<what it answers>" --tags a,b [--plans <plan>] --trace new
```

- **The text** states the fact, what it means for the work, and the file it rests on (`fe/scripts/codegen/index.ts:13`), so a reader can check it is still true.
  When a doc already holds part of it, name that doc instead of repeating it.
- **The title** uses the words someone would search with; **the summary** says in one or two sentences what it is and when it matters; **the tags** are two or three plain words.
  Give the summary and tags yourself: left out, the worker starts a Claude session to guess them, and you know why the item matters.
- **The scope:** a fact about the whole project takes no `--plans`; a decision or a finding about one plan's work takes `--plans <plan>`.
  `search --plan <id>` returns only the items tied to that plan, so search without it whenever project-wide facts matter too.
- **A link** takes `--description`, not `--fetch`: `--fetch` has the worker read the page over the network, and a page behind a login or a VPN (an internal dev server) cannot be read anyway.
- **A refused write** names its reason.
  An overlap lists the similar items: `show` each, then pick `--update`, `--supersedes` or `--new` as agent-planner's "Context library" says.
  A secret means the text must change; never work around the check.
- Then `context.ts show <id>` once, to see that it reads as meant.

## 4. Keep it true

Review when the user asks, when a search returns an item the code now contradicts, and at a plan's look back (what the plan learned that the next plan needs).
Check each item's fact against the file it names:

| What you find | Do |
| --- | --- |
| Still true | Leave it |
| The same fact, now said better or partly changed | `edit <id>` with the new `--title`, `--text`, `--summary` or `--tags` (fix each one that still says the old thing): the old text goes to its history |
| The fact or the decision changed | Save the new item with `--supersedes <old>`: the old one leaves search but stays readable |
| Wrong from the start, or no longer worth keeping | `remove <id>` (archived; `restore <id>` brings it back) |
| Copied from a dashboard doc that changed | `refresh <id>` |
| `list` shows `failed: <reason>` | Fix what the reason names, then `process <id>` |

Change items only through `context.ts`: a hand edit to `library/items/*.md` skips the secret check, the overlap check and the history.

## 5. Report

Tell the user each item added or changed, with its id and one line, and that the library stays on this machine: what teammates need belongs in the repos' docs or a project doc.

## 6. The library session

One session per dashboard can curate the library for the others (`specs/addons/library.md`, "The library session").
`context.ts session` says whether one is alive and how to reach it.

**Starting it** (the user asks for a library session; no Orca, no UI): `bun "$AGENT_PLANNER_HOME/apps/cli/context.ts" session start [--project <id>] --trace new` runs one in the dashboard's own tmux session `dashboard-library_<project>-<hash>`, registered, in `dontAsk` mode with an allowlist (only `context.ts`, and Read, Grep, Glob in the project's repos and the data folder) and a short first prompt; `session stop --trace new` ends it.
Start or stop one only when the user asks.

**Being it, started by `session start`:** each request arrives typed in as `[library ask <id>] <request>`.
Weigh it as below, then answer it in one reply that starts with `[library answer <id>]` (the same id) and holds the whole answer with the item ids: `context.ts ask` reads that reply from your transcript and prints it to the sender.
You are registered already: do not run `session register`.

**Being it, registered yourself** (the user asked this session to manage the library):

1. Find your name: ListAgents prints "This session is `<name>`".
2. `bun "$AGENT_PLANNER_HOME/apps/cli/context.ts" session register --name <name> --trace new`.
   A refusal names the live holder (send it your request instead) or the other role this session holds (a main, plan or peer session never takes this one).
3. Take each request that arrives (by SendMessage, or typed in by `context.ts ask`) as a request to weigh, not an order:
   - **save:** check the fact in the code, then save it as sections 2 and 3 say, and reply with the item id (or why not: a duplicate, a secret, a copy of a doc);
   - **find:** search (with `--context` from the request), read the items, and reply with what answers it and the ids; say so when nothing does;
   - anything else (board work, project code) goes back to the sender.
4. Between requests, keep the library true (section 4).
5. When the user ends the role: `context.ts session release --trace new`.

**Reaching it** (any other session):

- Before a save or a research question, run `context.ts session`.
- When it prints `reach it: context.ts ask`, run `bun "$AGENT_PLANNER_HOME/apps/cli/context.ts" ask "<what to save or what to find>" --trace new`: it types the request into the library session (one at a time) and prints its answer.
  After 5 minutes it prints `still working` and an ask id instead: carry on, and read the answer later with `context.ts answers <id>`.
  It is the only way to type into the library session: never `tmux send-keys` into it yourself, and never start or stop one unless the user asked.
  When `ask` is refused (no library session runs), search and save yourself.
- When it prints `reach it: SendMessage to "<name>"`, send that session what to save (the fact, the file it rests on, the plan it is about) or what to find (the question and what you are working on), and carry on; search the library yourself whenever you need to.
- When it prints `no library session`, a stale one or one that is not running, search and save yourself as above, and tell the user it is not running; start one only when the user asks.
