# Settings, hooks and linked skills

Part of the dashboard specs (the index is [`README.md`](../README.md); the setup section is [`README.md`](README.md) here).
What `apps/cli/init.ts` writes into a project's `.claude/settings.local.json` and `.claude/skills/`, from `packages/core/src/integrations/repo-settings.ts` and `project-setup.ts`.
The order to run it in is [`install.md`](install.md); what each hook does when it runs is [`daemon-and-hooks.md`](../core/daemon-and-hooks.md).

## `.claude/settings.local.json`

If `init.ts` ran with `--write-settings`, this file is already written. Otherwise merge
this block by hand (create the file and the `.claude/` folder if neither exists):

```json
{
  "env": {
    "AGENT_PLANNER_HOME": "<absolute path to the agent-planner-dashboard code repo>",
    "AGENT_PLANNER_DATA": "<absolute path to <project>/.agents/dashboard>"
  },
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "bun \"$AGENT_PLANNER_HOME/apps/hooks/remind.ts\"", "timeout": 5 }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "bun \"$AGENT_PLANNER_HOME/apps/hooks/finish-check.ts\"", "timeout": 10 }] }],
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "bun \"$AGENT_PLANNER_HOME/apps/hooks/session-start.ts\"", "timeout": 15 }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "bun \"$AGENT_PLANNER_HOME/apps/hooks/session-end.ts\"", "timeout": 10 }] }],
    "PreCompact": [{ "hooks": [{ "type": "command", "command": "bun \"$AGENT_PLANNER_HOME/apps/hooks/pre-compact.ts\"", "timeout": 10 }] }],
    "WorktreeCreate": [{ "hooks": [{ "type": "command", "command": "bun \"$AGENT_PLANNER_HOME/apps/hooks/worktree-create.ts\"", "timeout": 600 }] }],
    "WorktreeRemove": [{ "hooks": [{ "type": "command", "command": "bun \"$AGENT_PLANNER_HOME/apps/hooks/worktree-remove.ts\"", "timeout": 60 }] }],
    "PreToolUse": [{ "matcher": "Edit|Write|MultiEdit|NotebookEdit", "hooks": [{ "type": "command", "command": "bun \"$AGENT_PLANNER_HOME/apps/hooks/other-project-guard.ts\"", "timeout": 5 }] }]
  }
}
```

**Merge rules for an existing file** (the same rules `init.ts --write-settings` applies for you):
every existing top-level key is kept untouched; `env.AGENT_PLANNER_HOME` and `env.AGENT_PLANNER_DATA` are
set or overwritten with the values above; for each of the eight hook events, first upgrade the dashboard's own old command for that
event's script: a hook whose `command` is exactly `node "$AGENT_PLANNER_HOME/hooks/<script>.mjs"`,
`node "$AGENT_PLANNER_HOME/hooks/<script>.ts"` or `bun "$AGENT_PLANNER_HOME/hooks/<script>.ts"` (written
before the hooks moved to `apps/hooks/`; those files are gone, so the hook fails) gets the command above in
its place, keeping its timeout and position. If the event already runs the command above, that old hook is
removed instead (with its entry, when nothing else is in it), so the hook does not run twice. Then append
the one entry above to the array that is already there (create the array if the event is missing) **only
if** the exact same `command` string is not already present for that event. Never remove or reorder any
other hook.

Eight hooks, what each does: `SessionStart` brings the machine server up if nothing answers on the machine port
(a no-op if it already is) and says the project's `/d/<name>/` URL and, once the skills below is in the project, says when to load it; for a registered main session it also archives the project's finished tasks once per UTC day, silently ([`../core/archive.md`](../core/archive.md), "When it runs"); `SessionEnd` stops it when the plan's **registered main session** ends,
but only if a hook started it and no other listed project has a live main session; `UserPromptSubmit` reminds the main session, after each user message, to
keep the dashboard in sync; `Stop` blocks the main session's turn once per leftover (items in pickup, open
comments, an edited plan file) if it finishes without cleaning up; `PreCompact` saves the main session's resume doc before its context is
compacted ([`daemon-and-hooks.md`](../core/daemon-and-hooks.md), "Resume doc before compaction"). `WorktreeCreate` and `WorktreeRemove` set up and tear down the worktrees Claude Code makes for subagents ([`worktrees.md`](worktrees.md), "Subagent worktrees").
`PreToolUse` (`other-project-guard.ts`, only for file edits) denies once per project the first edit of a file that lies in another listed project's repo, with a reason that tells the session to ask the user whether to switch to a session there or to do a one-off edit here ([`../core/daemon-and-hooks.md`](../core/daemon-and-hooks.md), "Claude hooks").
The first five are silent on error and never
block a prompt, a stop, a compaction or a session start.


## The project skills

The skill is the folder `$AGENT_PLANNER_HOME/skills/agent-planner/`: `SKILL.md` (the loop and the rules), `references/toolbox.md` (every CLI and hook), `references/playbook.md` (step-by-step procedures).
Its test cases live in a local `evals/` folder that git ignores (`skills/*/evals/`) and no session loads.
Every session in the project uses it: the plan's main session and the workers it dispatches.
`init.ts` already links it for you, together with the `verify-cards` skill (`$AGENT_PLANNER_HOME/skills/verify-cards/`: when and how to add a verify card, write its gates and act on a failed round), the `pause-autopilot` skill (`$AGENT_PLANNER_HOME/skills/pause-autopilot/`: the steps for a pause and a resume, [`addons/autopilot.md`](../addons/autopilot.md)), the `complete-session` skill (`$AGENT_PLANNER_HOME/skills/complete-session/`: the wrap-up after the user's Complete session on a summary card), the `apd-session-handoff` skill (`$AGENT_PLANNER_HOME/skills/apd-session-handoff/`: handing a session over to a fresh one and taking it over, [`core/data-and-inbox.md`](../core/data-and-inbox.md), "Handoff cards"), the `apd-session-delegate` skill (`$AGENT_PLANNER_HOME/skills/apd-session-delegate/`: handing the current work to a session of its own and taking its report, [`addons/peers.md`](../addons/peers.md), "Delegated sessions"), the `status-update` skill (`$AGENT_PLANNER_HOME/skills/status-update/`: the shape of the reply to "update status", [`terminal-and-chat.md`](../core/terminal-and-chat.md), "Main session chat") and the `context-library` skill (`$AGENT_PLANNER_HOME/skills/context-library/`: how to fill a project's context library and keep it true, [`addons/library.md`](../addons/library.md)).
The list is `PROJECT_SKILLS` in `packages/core/src/integrations/project-setup.ts`.
For each skill it links the folder into `<project>/.claude/skills/` when the path is missing, never replaces an existing path, warns when a different skill holds the name, and adds each link to `.git/info/exclude` when the project is a checkout.
By hand, the same thing is:

```
mkdir -p "<project>/.claude/skills"
ln -s "$AGENT_PLANNER_HOME/skills/agent-planner" "<project>/.claude/skills/agent-planner"
ln -s "$AGENT_PLANNER_HOME/skills/verify-cards" "<project>/.claude/skills/verify-cards"
ln -s "$AGENT_PLANNER_HOME/skills/pause-autopilot" "<project>/.claude/skills/pause-autopilot"
ln -s "$AGENT_PLANNER_HOME/skills/context-library" "<project>/.claude/skills/context-library"
ln -s "$AGENT_PLANNER_HOME/skills/repo-specs" "<project>/.claude/skills/repo-specs"
ln -s "$AGENT_PLANNER_HOME/skills/complete-session" "<project>/.claude/skills/complete-session"
ln -s "$AGENT_PLANNER_HOME/skills/apd-session-handoff" "<project>/.claude/skills/apd-session-handoff"
ln -s "$AGENT_PLANNER_HOME/skills/apd-session-delegate" "<project>/.claude/skills/apd-session-delegate"
```

**Why a link and not a copy.** The skill names every command and flag of the CLIs, and those change with this code.
A link keeps the project on the commands of the code its hooks run (`AGENT_PLANNER_HOME`), with nothing to copy again after an update; a copy goes stale without any sign.
Claude Code loads a linked skill folder like a real one (checked with Claude Code 2.1.319: the skill is listed, and its `SKILL.md` and references load through the link).
Once the folder is there, the `SessionStart` hook adds one line at every session start naming the skill and the work it is for, so sessions load it without being asked; while an add-on is off on that dashboard, a second line names the off ones, so the session skips the skill's sections marked for them ([`../addons/README.md`](../addons/README.md), "The switch").
The link holds this machine's absolute path, like `.claude/settings.local.json`: keep it out of the project's history (`init.ts` adds each link, `.claude/skills/agent-planner` and the others, to `.git/info/exclude`; by hand, add them yourself) and make it on each machine.
Copy the folder instead (`cp -R "$AGENT_PLANNER_HOME/skills/agent-planner" "<project>/.claude/skills/"`) only when the harness does not follow links or the project must commit its skills, and copy it again after every update of this code.

**The chat-visuals skill (optional).** `$AGENT_PLANNER_HOME/skills/chat-visuals/` tells the main session how to show a diagram, chart, image or mockup in the dashboard's chat (`::visual`, `chat-visual.ts add`, the `mermaid`, `svg` and `html preview` fences; see "Rich content in replies" in [`terminal-and-chat.md`](../core/terminal-and-chat.md)). `init.ts` does not link it: link it by hand the same way, with the same reasons and the same `.git/info/exclude` line:

```
ln -s "$AGENT_PLANNER_HOME/skills/chat-visuals" "<project>/.claude/skills/chat-visuals"
```

**A project set up before the skill was a folder** has a real `<project>/.claude/skills/agent-planner/` folder holding one copied `SKILL.md`.
`ln -s` onto an existing folder would put the link inside it, so look first: if that folder holds only the old `SKILL.md` (front matter `name: agent-planner`), remove it, then run the two commands above.
A different skill of the same name belongs to someone else: ask the user before touching it.

Nothing inside the skill needs editing: it only refers to `$AGENT_PLANNER_HOME` and `$AGENT_PLANNER_DATA`, both set by the `env` block above.

