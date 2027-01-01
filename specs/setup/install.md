# Install the dashboard in a project (for an agent)

Part of the dashboard specs (the index is [`README.md`](../README.md); the setup section is [`README.md`](README.md) here).
This page is written for an agent that was told something like "read the dashboard repo at `<path>` and set it up here" from inside **another** repo (the "project").
Follow the steps in order; each ends with a **Check:** command and the output that means it worked.
Do not skip a check: a later step assumes the previous one actually landed.

Throughout this page, `$AGENT_PLANNER_HOME` means the absolute path to **this** dashboard code repo (the one you were pointed at).
Resolve it once, in your own shell, before Step 1:

```
export AGENT_PLANNER_HOME="$(cd "<path you were given>" && pwd)"
```

Check: `bun "$AGENT_PLANNER_HOME/apps/cli/init.ts"` with no arguments prints `usage: init.ts <project dir> ...`
to stderr and exits `2` (proves the path resolves to this repo's `apps/cli/` folder).


## What this is and what it will add to the project

The dashboard is a separate, local-only web app (`127.0.0.1` only) that shows one or more plans: a task
board, a review inbox, docs (decision docs, reports, explainers) and a chat with the project's main Claude session. The code
lives entirely in `$AGENT_PLANNER_HOME` (this repo) and never gets copied into the project. Setting it up
adds, inside the **project**, only:

- `<project>/.agents/dashboard/{plans,.runtime}` — the project's own data folder (plans, docs, the
  review inbox; `.runtime/` is local-only machine state).
- `<project>/.claude/settings.local.json` — an `env` block (`AGENT_PLANNER_HOME`, `AGENT_PLANNER_DATA`)
  and five hooks that start/stop the dashboard, keep it in sync and save a resume doc before a compaction.
- `<project>/.claude/skills/agent-planner` - a link to this repo's `skills/agent-planner/` folder, the project skill every session in the project loads.
- A short section in the project's `AGENTS.md` / `CLAUDE.md`.
- Two lines in the project's `.gitignore`.

Nothing in the project's own source, `package.json` or existing `.claude/settings*.json` keys is touched
beyond that.


## Prerequisites

- **Bun >= 1.4** (the dashboard, every CLI and every hook run on it).
  Check: `bun --version` prints `1.4.0` or higher.
- **tmux, Orca or herdr — optional.** Only needed for the two features that type into the main session's
  terminal (the "Tell main session to pick up" button and the Main session chat); everything else
  (the task board, review inbox, docs, reading the chat) works with none of them installed.
  Check (only if you plan to use `apps/cli/session.ts`, the dashboard's own tmux-owned session): `tmux -V`
  prints a version.
- **`bun install` in the code repo builds the UI.** Run this once, in `$AGENT_PLANNER_HOME` — **not** in
  the project:
  ```
  cd "$AGENT_PLANNER_HOME" && bun install && bun run build
  ```
  Without the build the pages show a notice that the page app is not built, and the page uses SSE instead of
  WebSocket until `ws` is installed. The server, the CLIs and the hooks themselves need no install.
  Check: `ls "$AGENT_PLANNER_HOME/apps/web/public/dist"` lists `app.js` and `app.css`.


## Step 1 — point the project at this code (`apps/cli/init.ts`)

Print-only (default): shows the JSON to merge by hand and the `.gitignore` lines, and creates the data
folders, but never touches `.claude/settings.local.json`:

```
bun "$AGENT_PLANNER_HOME/apps/cli/init.ts" <absolute path to the project>
```

It also puts the project on the machine's list of dashboards: the one machine server serves every listed project on one port, so no
port is chosen per project, and the message names the project's URL on it (`http://127.0.0.1:4173/d/<name>/`; see [`projects-and-repos.md`](projects-and-repos.md), "Several
projects at once"). `--port <n>` is only for a server of one data folder (a test). Add `--write-settings` to have it merge the block into
`<project>/.claude/settings.local.json` itself instead of printing it (creates the file and the `.claude/`
folder if missing; safe to rerun). It also upgrades the dashboard's own old hook commands in that file in
place (see the merge rules in [`settings-and-hooks.md`](settings-and-hooks.md)); print-only mode lists the ones it finds:

```
bun "$AGENT_PLANNER_HOME/apps/cli/init.ts" <absolute path to the project> --write-settings
```

This never creates a plan — plans are only ever created by an agent session (Step 6).

Check: `ls <project>/.agents/dashboard` lists `plans` and `.runtime` (both exist and are empty — no plan
folder yet). If you did not pass `--write-settings`, the stdout of the first command contains the markers
`--- settings.local.json ---` and `--- end ---` with parseable JSON between them.


## Step 2 — `.claude/settings.local.json`

If Step 1 used `--write-settings`, this file is already written; otherwise merge the block by hand.
The block, the merge rules, what each of the eight hooks does and the rerun behaviour are in [`settings-and-hooks.md`](settings-and-hooks.md).

**Env and hooks only load at `SessionStart`.** Restart the Claude session in the project now (exit and
start a new one, or however this harness starts a fresh session) before continuing.

Check: in the new session's shell, `echo "$AGENT_PLANNER_HOME"` prints the path (proves the env block
loaded), and either a line like `[dashboard] started the dashboard stack: http://127.0.0.1:4173/d/<name>/ ...`
appeared when the session started, or `bun "$AGENT_PLANNER_HOME/apps/cli/daemon.ts" status` already reports
it running (it was up already).

## Step 3 — the project skill

`init.ts` (Step 1) links the project's skills for you; which ones, the by-hand commands and why they are links are in [`settings-and-hooks.md`](settings-and-hooks.md), "The project skills".

Check: `ls -l "<project>/.claude/skills"` shows `agent-planner -> <AGENT_PLANNER_HOME>/skills/agent-planner`, and `head -3 "<project>/.claude/skills/agent-planner/SKILL.md"` shows the `name: agent-planner` front matter.

## Step 4 — the `AGENTS.md` / `CLAUDE.md` snippet

Append `specs/templates/agents-snippet.md` to whichever of `<project>/AGENTS.md` or `<project>/CLAUDE.md`
this project actually uses (both, if it reads both), replacing the two placeholder paths with the real
absolute paths from Step 1's output:

```
cat "$AGENT_PLANNER_HOME/specs/templates/agents-snippet.md"
```

Paste it in, then edit the two lines:

```
- `AGENT_PLANNER_HOME` = `<absolute path to the agent-planner-dashboard code repo>`
- `AGENT_PLANNER_DATA` = `<absolute path to this project>/.agents/dashboard`
```

to the concrete paths.

Check: `grep -n "Agent planner dashboard" <project>/AGENTS.md` (or `CLAUDE.md`) prints the heading line.

## Step 5 — `.gitignore`

Append these lines to the project's root `.gitignore` (exactly what `init.ts` prints):

```
.agents/dashboard/.runtime/
.agents/dashboard/plans/*/dashboard.db*
.agents/dashboard/projects/*/brainstorm/
```

**What to commit:** everything else under `.agents/dashboard/plans/<id>/` — `state.json`, `plan.json`,
`plan-meta.json`, `comments.jsonl`, `trace.jsonl`, `docs/`, `pending/`, `pickup/`, `done/`,
`attachments/`, `specs/`, `history.jsonl`, `verify-log.md`, and what the data lifecycle adds ([`../core/data-lifecycle.md`](../core/data-lifecycle.md): `done/YYYY-MM/` with `done/index.jsonl`, `trace/` and `history/` month files, `board-archive/`, `docs/archive/`), and the project-wide `.agents/dashboard/global/` (docs and review items that belong to no single plan) — is meant to be committed in the project's own
repo: it is the team's record of plans, reviews and docs, not local machine state. Only `.runtime/`, the SQLite index files (`dashboard.db*`, rebuilt by deleting them) and every project's Brainstorm workspace (`projects/*/brainstorm/`, [`../addons/chat-engine.md`](../addons/chat-engine.md), "The Brainstorm workspace") are gitignored.

Check: `git check-ignore -v <project>/.agents/dashboard/.runtime` reports a match against the line you
just added.

### The user's words in `.runtime/`

`.runtime/user-messages/` is the ledger of the user's own words (the user, 2026-12-09, [`../decisions.md`](../decisions.md)): the one record a gated action (a delete, ready, turn into a task, an add-on switch, a ticket decision) cites by message id (`--user-msg <id>`). It is local machine state, never committed, and the Brainstorm session cannot read or write any `.runtime` folder. Written only by the dashboard server (the guarded chat and comment routes) and the UserPromptSubmit hook, never by a CLI.

- `user-messages/.key`: the HMAC secret (mode 0600, made once; deleting it makes every recorded message unverifiable).
- `user-messages/<scope>/<YYYY-MM-DD>.jsonl`: one line per message revision, `{id, at, channel, project, text (at most 8 KB), sha256, rev, sig, doc?, key?, transcript?, deleted?}` (`transcript`, on a `terminal` message only, is the session's Claude Code transcript, where the gate looks for proof that a person typed it), appended with one `O_APPEND` write; a day file stops growing at 4 MB. `<scope>` is the project id (the plan id for a plan with no project; `_global` holds only comments on a global doc). The id is `m_` (a chat or terminal message) or `c_` (a comment) plus its time in base36, so a lookup goes straight to its day file. `channel` is `web-chat`, `terminal`, `comment` or `injected` (text the dashboard typed, with a signed `kind` and the clicking user's `trace`; never the user's words). `.sends/<session>.jsonl` holds the texts the server and the CLIs registered before typing them into a session.
- `user-messages/<scope>/.claims/<day>/<hash>`: one empty file per (message, action, card), made with `wx`: a message allows each action on each card once.
- `user-messages/.sends/<session id>.jsonl`: what the server typed into that terminal session (the user's own page message with its id, or the server's own text with none), so the hook records the user's page message once under that id and never records the server's text as theirs. The text of the dashboard's own sends is kept with its fingerprint, to find it inside a longer prompt, and leaves the file with the first send more than 30 minutes later (at the latest with the daily clean-up); the user's own message is kept only as a fingerprint. Mode 0600.
- Retention: day files, claim folders and send records older than 30 days (send records: one day) are deleted when the server starts and once a day.

## Step 6 — first run

1. **Start the daemon** if it is not already up (the `SessionStart` hook from Step 2 usually already did
   this — check first):
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/daemon.ts" status
   ```
   If it says not running: `bun "$AGENT_PLANNER_HOME/apps/cli/daemon.ts" up` (installs deps / builds the UI
   if Prerequisites was skipped, then starts it).

2. **Create the first plan**, from this agent's own session (so `$CLAUDE_CODE_SESSION_ID` is set):
   ```
   bun "$AGENT_PLANNER_HOME/apps/cli/plans.ts" create launch "Launch the thing" --trace new
   ```
   Pick any plan id matching `^[a-z0-9][a-z0-9-]{1,39}$`; `launch` is just the example used throughout
   [`workflow.md`](../core/workflow.md).

3. **Register this session as the plan's main session** (its terminal becomes the target of the pick-up
   button and the Main session chat):
   ```
   bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --register-main --plan launch
   ```

4. **Open the page:**
   ```
   open "http://127.0.0.1:4173/d/<name>/plan/launch"
   ```
   (macOS; on another OS just open that URL in a browser. `<name>` is the project's name on the list, from the URL Step 1 printed;
   `AGENT_PLANNER_SERVER_PORT` replaces 4173 when set.)

Check: `bun "$AGENT_PLANNER_HOME/apps/cli/plans.ts" list` shows `launch`; `bun
"$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --status` shows plan `launch` with this session's id and `alive`;
the page loads and shows the plan with an empty Task board, no items to review, and the main-session chip
reading "alive".


## Verification checklist

- [ ] `bun --version` is >= 1.4
- [ ] `ls "$AGENT_PLANNER_HOME/apps/web/public/dist"` has `app.js` and `app.css`
- [ ] `<project>/.agents/dashboard/{plans,.runtime}` exist
- [ ] `<project>/.claude/settings.local.json` has `env.AGENT_PLANNER_HOME`, `env.AGENT_PLANNER_DATA` and
      all eight hooks (`SessionStart`, `SessionEnd`, `UserPromptSubmit`, `Stop`, `PreCompact`, `WorktreeCreate`, `WorktreeRemove`, `PreToolUse`)
- [ ] the Claude session was restarted after Step 2
- [ ] `<project>/.claude/skills/agent-planner` links to `$AGENT_PLANNER_HOME/skills/agent-planner`, and its `SKILL.md` front matter reads `name: agent-planner`
- [ ] `<project>/AGENTS.md` or `CLAUDE.md` mentions "Agent planner dashboard"
- [ ] `<project>/.gitignore` has the dashboard lines
- [ ] `daemon.ts status` reports running in `machine` mode, with a pid and the project's URL (also: `curl -s http://127.0.0.1:4173/d/<name>/api/health` returns `{"ok":true,"id":"<16 hex>"}`)
- [ ] `plans.ts list` shows at least one plan
- [ ] `apps/hooks/remind.ts --status` shows this session registered as that plan's main session
- [ ] the page loads at `http://127.0.0.1:4173/d/<name>/plan/<id>`


## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| A CLI exits with "no dashboard data folder: set AGENT_PLANNER_DATA ..." | `AGENT_PLANNER_DATA` is not set and no `.agents/dashboard` (or `.agents/planner`) folder exists above the current directory | Confirm Step 2 was applied (`echo "$AGENT_PLANNER_DATA"`) and the session was restarted after it; otherwise rerun `init.ts` |
| No `[dashboard] started ...` line, no sync reminder, `Stop` never blocks | Hooks are silent on error and only load at `SessionStart` | Restart the Claude session after any settings change; confirm the four commands are present verbatim in `.claude/settings.local.json`; confirm `bun` is on PATH |
| Hooks fail after updating the dashboard code (a hook error on every prompt or stop, no `[dashboard]` lines) | `.claude/settings.local.json` still runs an old hook command such as `node "$AGENT_PLANNER_HOME/hooks/remind.mjs"`, a file that no longer exists | Run `bun "$AGENT_PLANNER_HOME/apps/cli/init.ts" <project> --write-settings` again: it upgrades those commands in place (print-only mode lists them first). Then restart the Claude session |
| "This plan does not exist" on the page, or a CLI says it cannot find the plan | The id does not match `^[a-z0-9][a-z0-9-]{1,39}$`, `--plan <id>` was left off, or the plan was deleted | `bun "$AGENT_PLANNER_HOME/apps/cli/plans.ts" list` (and `plans.ts deleted` / `restore <folder>` if it was moved to `_deleted/`) |
| `daemon.ts start` / `up` fails, or nothing answers on the port | Something that is not the machine server holds the machine port (a server another repo off the list started, or another program) | Stop it from where it was started, or set `AGENT_PLANNER_SERVER_PORT` to a free port for every session on the machine, then `daemon.ts restart` |
| `/app.js` / `/app.css` return `500`, and the pages show the "page app is not built" notice | `bun run build` has not run in `$AGENT_PLANNER_HOME` | `cd "$AGENT_PLANNER_HOME" && bun install && bun run build`, then `daemon.ts restart` |
| A CLI works on the WRONG project's plans | `AGENT_PLANNER_DATA` is unset and the current directory sits inside another dashboard-enabled project, so the data folder was found by walking up | Before any write command run `echo $AGENT_PLANNER_DATA`; set it (the settings `env` block does) and `cd` into the right project |
| `remind.ts --register-main` says "no valid session id" | Registration needs the real Claude session UUID (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`); other commands accept any non-empty id for traces | Run it from the Claude session itself (`$CLAUDE_CODE_SESSION_ID`) |
| Still stuck | Hooks never print why they did nothing beyond one line | Check the machine server's log (`.server.log` beside the list of dashboards; a server of one data folder: `<project>/.agents/dashboard/.runtime/.daemon.log`) and `bun "$AGENT_PLANNER_HOME/apps/cli/daemon.ts" status` (pid, who started it, log path) |

