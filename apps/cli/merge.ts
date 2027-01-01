// An autopilot merge into main in one command (specs/core/data-and-inbox.md, "Autopilot: a merge into main"), run by the main session while the
// hooks say AUTOPILOT IS ON:
//   bun $AGENT_PLANNER_HOME/apps/cli/merge.ts <task> --branch <branch> (--plan <id> | --project <id>) --title "<card title>"
//       (--summary "<what it brings>" | --summary-file <path>) --eval "<compare line>"|"not needed"|"deferred" --stop-kinds none|<kinds> --beyond "<list>"|none (--trace <id|new> [--from <trace> | --root] | --follows <item>)
//       [--proof <png|jpg|webp> [--proof-caption "<text>"]]... [--proof-dir <folder>] [--no-proof "<why>"] [--approved <card>] [--session <id>] [--repo-dir <path>]
// --proof (repeatable) embeds screenshots in the record card under ## Proof, with pending.ts's checks on a body image, run before git is touched (an existing png/jpg/webp
// file, no symlink, at most 5 MB); the session summary shows them as the task's proof.
// --proof-dir <folder> attaches every png/jpg/webp in it (sorted, at most 8; captions.txt or CAPTION.txt, one `file: caption` per line). A branch that changes the pages
// (apps/web/ui/**, apps/web/public/style.css, apps/web/public/*.html) is refused before git without --proof, --proof-dir or --no-proof "<why>" (written as `no screenshot: <why>`).
// The record's trace takes every form pending.ts add review takes (--trace new, --trace new --from <trace>, --trace new --root, --trace <a pickup
// item's trace>, --follows <item>) and passes it on unchanged; before git merge, recordTraceCheck applies pending.ts's rule to it and to --task,
// so a record pending.ts would refuse (say --trace new alone while a pickup item waits) stops with main unchanged.
// --stop-kinds is none or a comma list of security, destructive, direction (merged, and recorded as given); outward (the work runs a command that acts outside this machine),
// or any other value exits 2 before git; the title and summary are never scanned for words: a merge waits only for outward work, declared by --stop-kinds or the task's kind.
// --beyond "<list>"|none is required (exit 2 without it): what the change does beyond the user's request, from the worker's "Beyond the request" report and the diff against the task's quoted
// request. none is as before. Anything else is written at the top of the record as ## Beyond the request and as the check `- beyond: <list>`; the gate then waits with the rule
// beyond-request (the user's decision of 2026-12-22, imp-59), so the merge is reverted like any non-kept one and the record stays in Pending review for the user.
// In order, stopping at the first failure with what to run: the record check; the repo is on main and clean and the branch is not merged yet; the merge left
// uncommitted (git merge --no-ff --no-commit); bun run typecheck, bun run test:changed --since <the first parent> (the tests the merge reaches; the full run is not on this path) and bun run build on that tree; the eval line (the compare line
// harness-eval.ts printed, which must move no rule down, "not needed", or "deferred" (only while autopilot is on; recorded as "deferred to the session wrap-up eval": the next Complete session wrap-up runs it): the eval is never run here); the signed merge commit (git commit -S,
// --title as its subject, the summary as its body); the record card (pending.ts add review --merged, with the ## Checks section the decision
// reads); then, only when it answers "autopilot kept the merge <sha>", daemon.ts restart (again with --force when it asks: tell the user in chat).
// A restart that made the merge live is a trace event (merge.restart, target task:<task>, "<sha> forced|plain") for the task's trail.
// The commands are bun's unless the project's `merge.<repo>` settings or the tree's lockfile and scripts say otherwise (a pnpm repo with only a `test` script runs it in full and the
// record says so; specs/addons/autopilot.md, "The commands of a merge").
// A failure before the commit runs git merge --abort: main is unchanged and the same branch is merged again after the fix. Any other answer from
// the record reverts the merge with git revert -S -m 1 --no-edit <sha> and leaves the card to the user; the change then comes back only through a
// revert of that revert on a fresh branch, never by merging the old branch again.
// With autopilot off for the task's owner it refuses before touching git: the merge waits for the user, unless --approved <card> names a review card of the same
// owner that the user completed (outcome user-complete or user-closed, with their click confirmed by the running dashboard server, never read from the trace file), that names --branch and declares its head in its commits field (--commits <base>..<head>; the merge runs on that commit) and that no merge used before (a merge.approved trace line); the record
// then says the merge ran on the user's answer (a review card for the user, no --merged) and the restart follows it. With autopilot on --approved is not needed.
// --repo-dir is the checkout of main to merge in (default: the git top folder of the current directory). Exit 0 merged and live, 1 stopped
// at a step, 2 bad usage.
// The body is the autopilot add-on's (src/addons/autopilot/merge-cli.ts): with the add-on off, merge.ts exits 3 before it loads any of it, so
// nothing is merged, and the merge waits for the user as it does with the user's own autopilot switch off.

import { offRefusal, runAutopilotMergeCli } from './src/addons/installed.ts';

const refusal = offRefusal('autopilot', 'merge.ts');
if (refusal) {
	console.error(refusal);
	process.exit(3);
}
await runAutopilotMergeCli();
