---
name: project-init
description: Sets up one agent-planner dashboard project across several git repos (a home repo for product knowledge plus frontend, backend or design-system repos) - finds the clones, runs init.ts project mode after a dry run the user approves, checks every repo, and writes short overview docs so a fresh session in any of the repos starts with full product, frontend and backend context. Use it whenever the user wants to create, init or connect a project made of more than one repo ("set up terrarium across axie-workspace, the FE and the server"), add or drop a repo of such a project, give a multi-repo project its context, or check that each repo reaches the project's dashboard, even if they never say "dashboard". For one repo on its own, use `init.ts <dir>` (specs/setup/install.md) instead.
---

# Set up a project across repos

One dashboard serves the whole project: its data folder lives in the home repo (kept out of git), and every member repo's Claude settings point at it, so a session started in any of them sees the same plans, inbox and docs, and starts with the project's repos and where to read first.
The behaviour in full is in `specs/core/projects.md` ("A project across repos") and `specs/setup/install.md` in `$AGENT_PLANNER_HOME`.
`init.ts` makes every write; this skill is the order to run it in.
Read the `agent-planner` skill for ids, traces and docs.

## 1. Ask

Ask the user, in one message, for what they have not said yet:
- the project id (short, lower case: `terrarium`) and its title;
- the home repo: where the project's knowledge lives (PRDs, plans, decisions) and where its main session will run;
- the member repos, each with a short name (`fe`, `server`, `design`): the names its tasks and review items will carry;
- where the clones are (a parent folder), so the search stays inside it.

## 2. Find the clones

```
bun "$AGENT_PLANNER_HOME/apps/cli/init.ts" --discover <folder>...
```

- Run it only under the folders the user named: it lists each git repo there with its `origin` remote and writes nothing.
- Match each repo the user named to a clone by its remote, and show the matches.
- A repo with no clone: say so and offer `git clone <remote> <folder>`; run it only after the user says yes in this session.
  Take the remote from the user or from the home repo's own docs: a guessed remote clones someone else's code onto the user's machine.

## 3. Dry run, then the one write

```
bun "$AGENT_PLANNER_HOME/apps/cli/init.ts" --project <id> --title "<title>" --home <name>=<dir> --repo <name>=<dir>... --dry-run
```

- Show the user its lines (each repo's settings, skill links and exclude lines, the dashboards list entry, the project and its repos) and wait for their OK: it writes into every repo's local settings.
- No port is chosen: every dashboard on the machine's list is served by the one machine server, at `http://127.0.0.1:4173/d/<name>/` (`--port` is only for a dashboard with a server of its own).
- Then run the same command without `--dry-run`.
  It merges each repo's `.claude/settings.local.json` and keeps every other key and hook there, so never edit a settings file yourself.
- Every check runs before the first write: a `refused:` line means nothing was written; fix what it names and run again.
- Claude Code's sandbox refuses writes into a `.claude` folder (`EPERM`): then give the user the exact command to run themselves (`! <command>`), and do not retry it another way, because a workaround would write settings outside what the user just approved.
  The steps it already printed stay done, and a rerun reports them `unchanged`.
- Add `--context <name>=<path>` for an entry file it did not find by itself (a repo's own specs index, say); it finds `AGENTS.md`, `CLAUDE.md`, `context-manifest.yml` and `AGENT_CONTEXT.md` at each repo's root.

## 4. Check

```
bun "$AGENT_PLANNER_HOME/apps/cli/init.ts" --check --project <id>
```

It checks three things, and every line must say `ok`; a `FAIL` line names what is missing:
- each repo: its settings point at the home's data folder, the skills are linked, the data folder is out of git and on the list, its context entries exist;
- the overview docs: every repo path a doc names (`fe/AGENTS.md`) exists, so a session never follows a pointer to nothing;
- the session start: it prints what a fresh session in this repo will be shown, the project, its repos and what to read first; read it as that session would.

## 5. Write the overview docs

One explainer per area the repos cover (product, frontend, backend, design system), each added with:

```
bun "$AGENT_PLANNER_HOME/apps/cli/docs.ts" add --project <id> --kind explainer --title "<Area> overview" --body-file <file> --trace new
```

Read each repo's context entries first (`--check` and `project.json` list them).
A session reads these docs at the start of every piece of work, so they must stay true: anything copied from a repo goes stale with that repo's next commit, while a pointer stays right.
So each doc is a map of at most 40 lines, in this shape:

```
# <Area> overview

<One line: which repo this area lives in, and what it is.>

- **Source of truth:** <repo>/<file>; when another repo keeps a copy (the home repo's notes about this repo, say), name the copy and say the repo's own file wins.
- **Read first:** <repo>/<file>, for <what it tells you>.
- **For <a kind of work>:** <repo>/<file or folder>, section "<heading>".
```

A list of rules, commands, versions or steps is content, not a pointer, even a short "rules that bite" list: name the file and section that holds it instead.

Then run step 4's check again: its `docs` line must say `ok`.

## 6. Hand over

Tell the user:
- to restart any session already open in a member repo (settings load when a session starts);
- that a fresh session in any repo now starts with the project's overview, its repos and their entry points;
- that the project's main session runs in the home repo (`remind.ts --register-main --project <id>` from a session there).

## Adding or dropping a repo later

Run step 3 again with the full list (`--repo` once per repo that stays or joins): steps already done report `unchanged`.
A repo left out of the list gets a note: its settings still point at the project's data folder until the user removes that block.
Then write or update the overview doc for that area (step 5).
