# Several projects and a project across repos

Part of the dashboard specs (the index is [`README.md`](../README.md); the setup section is [`README.md`](README.md) here).
Setting up more than one project on a machine, and one project whose code is in several repos.

## Several projects at once

Each project gets **its own data folder** (`<project>/.agents/dashboard/`, pointed at by that project's
own `AGENT_PLANNER_DATA`), and every project shares **one machine server on one port** (4173, or
`AGENT_PLANNER_SERVER_PORT`): each project's pages are under `/d/<name>/`, and the machine home `/` lists them all.
`init.ts` puts the project on the machine's list of dashboards (`~/.config/agent-planner/dashboards.json`); no port is chosen per project
and the settings get no `DASHBOARD_PORT` (a project whose settings still name one from before is served by the machine server anyway).
The machine server answers `/api/health` with `machine: true` and each `/d/<name>/api/health` with that dashboard's `id` (a hash of its data
folder); `daemon.ts start` takes over a server of one data folder that a listed project started on the port, and refuses anything else there.
Projects set up before the list existed are added with `dashboards.ts add <project dir> --trace new`; `dashboards.ts list` shows
the machine server's state and every listed project with its URL; `dashboards.ts open [<project>] [--run]` is the entry point that starts `claude` in the project's home repo, so you never `cd` there yourself; the server's behaviour is in [`daemon-and-hooks.md`](../core/daemon-and-hooks.md).
`AGENT_PLANNER_HOME` (this code) is the one thing every project's settings point at the same place: there
is only ever one copy of the dashboard code, shared by every project that uses it.

A project whose code is in several repos is one dashboard, not several: see "A project across repos" below.

A Claude session started in project A only ever touches project A's data, because its `SessionStart` hook
runs with project A's own `env` block from the settings `env` block never guess from the current directory.
`packages/core/src/storage/locations.ts` falls back to `CLAUDE_PROJECT_DIR` (and then to the nearest `.agents/dashboard` folder
walking up from the cwd) only when `AGENT_PLANNER_DATA` is unset; once the settings are written for a project there
is no ambiguity.

Check: with two projects set up, `bun "$AGENT_PLANNER_HOME/apps/cli/daemon.ts" status` run with each project's own
`AGENT_PLANNER_DATA` exported shows `mode: machine`, the same pid and port, and two different `/d/<name>/` URLs.


## A project across repos

One project whose code is in several git repos shares one dashboard: the data folder is in the home repo, and every repo's sessions are pointed at it.
Use this and not the single-repo steps above; the behaviour the setup gives is in [`projects.md`](../core/projects.md), "A project across repos".

```
bun "$AGENT_PLANNER_HOME/apps/cli/init.ts" --project <id> --home [<name>=]<dir> --repo <name>=<dir>... [--context <name>=<rel>]... [--title "<title>"] [--port <n>] [--dry-run]
init.ts --check --project <id>
init.ts --discover <root>...
```

Code: `packages/core/src/integrations/project-setup.ts` (the checks and the steps), `repo-settings.ts` (the settings merge, the exclude file) and `apps/cli/src/init-project.ts` (the arguments, `--check`, `--discover` and the printing).
Running `init.ts --project` with no value prints the usage.

- **The home** is `--home <dir>`, named with `--home <name>=<dir>`; it is a repo of the project like the `--repo` ones.
  A project id matches `PROJECT_ID_RE` and shares one id space with plans.
- **Checks first, then writes.** Every check runs before the first write, and all refusals print together ("nothing written: N refusals", exit 1).
  A rerun that finds a step done prints `unchanged`; `--dry-run` prints the same lines with "would" and writes nothing.
- **What it writes**, one line per step:
  1. the data folder in the home (`.agents/dashboard/{plans,.runtime}`);
  2. one entry on the machine's list of dashboards (served by the machine server; `--port` gives the entry a port of its own, for a test);
  3. the data folder kept out of git in the home through `.git/info/exclude` (no tracked file changes);
  4. in every repo, `.claude/settings.local.json` merged with the settings block (other keys and the file's mode kept; merged again at write time, so a permission a live session added meanwhile is not lost), and the settings file added to `.git/info/exclude`;
  5. in every repo, the `agent-planner`, `verify-cards`, `pause-autopilot`, `status-update`, `context-library`, `repo-specs`, `complete-session`, `apd-session-handoff` and `apd-session-delegate` skills linked, and the `project-init` skill linked into the home only;
  6. the project itself, created when missing, with its title, its `repos` and its `context`.
- **Context entries.** In each repo, `AGENTS.md`, `CLAUDE.md` (unless it is the same file as `AGENTS.md`), `context-manifest.yml` and `AGENT_CONTEXT.md` are listed when present, then each `--context <name>=<rel>`, then whatever a rerun finds already listed.
- **Refusals**, each named with the repo it is about:
  - Input: a project id, repo name or `--repo` form that is not valid, a name used twice, more than `MAX_PROJECT_REPOS` repos, an empty `--title`, a `--context` that names no repo, is not relative, climbs with `..` or points at a file that does not exist.
  - Folders: a repo that is not a folder, not the root of a main git checkout (inside one, a linked worktree or a submodule), under the temporary folder, the same folder as another repo, or inside another (a member inside the home's `.agents` folder included).
  - Existing state: a symlinked `.agents` or data folder, a home that already has its data folder at `.agents/planner`, a member that has a data folder of its own, a repo already listed in another project (of this data folder or of another dashboard on the machine), a project folder whose `project.json` is unusable, and a project id that is a plan id.
  - Files init would edit: a settings file that is unreadable, not a JSON object, holds keys init cannot merge, or names another `AGENT_PLANNER_DATA`; an exclude file that is a symlink, not a regular file or too large (it is never read as empty).
  - The list of dashboards: unusable, full, or refusing the home's entry.
- **Single-repo mode refuses a project's repo.** `init.ts <dir>` for a repo some dashboard lists in a project would detach it, so it stops and names the project and the command to change it.
- **The Brainstorm workspace stays out of git.** The home repo excludes the whole `.agents/dashboard/`, so every project's `brainstorm/temp/` is ignored there ([`../addons/chat-engine.md`](../addons/chat-engine.md), "The Brainstorm workspace").
- **`--check --project <id>`** only reads.
  It prints one line per repo and exits 1 when anything fails: the folder, the settings file, `AGENT_PLANNER_DATA` pointing at the one dashboard (and `DASHBOARD_PORT`, only for an entry with a port of its own), each skill linked, the data folder on the list and excluded from git (home), and each context file present.
  A `docs:` line then checks the project's overview docs (`projects/<id>/docs/*.md`, read with the capped reader): every backticked `<repo>/<path>` whose repo is one of the project's names must exist inside that repo (a trailing slash means a folder; spans with `*` or `<` are skipped; a `..` escape or a symlink out of the repo counts as missing); no docs yet is a note, not a failure.
  It ends with `a fresh session in <repo> starts with:` and the lines a fresh session there is shown (the repos, `Read first:`, the `--repo` rule and the project docs line), for the repo it runs from, else the home.
  Run from a git repo the project does not list, it adds a note and still exits by the repos' results; run from any other folder, it says nothing about where it ran.
- **`--discover <root>...`** only reads: it lists the git repos up to two levels below each root with their origin remote (a remote's user and password are removed first), to find the clones before a setup.
- **Reruns** add a repo, change a title or fix a repo's settings.
  A repo that left the list, or was renamed, is said so in a note: its settings still point at this data folder, and its context entries move with a rename.
- **The `project-init` skill** is the order to run it in: ask what the project is, find the clones, a dry run, the one write, the check, short overview docs that point at the sources, hand over.

