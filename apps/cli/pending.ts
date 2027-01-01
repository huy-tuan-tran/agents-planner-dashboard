// Coordinator CLI for the dashboard's pending-review inbox.
//   bun $AGENT_PLANNER_HOME/apps/cli/pending.ts add question "<title>" [--body-file <path> | --body "<markdown>"]
//   bun $AGENT_PLANNER_HOME/apps/cli/pending.ts add review   "<title>" --body-file <path>   (finished work for the user to look at;
//                                                           `add report` still works as an alias. To STORE a result
//                                                           without asking for review use reports.ts add.)
//   bun $AGENT_PLANNER_HOME/apps/cli/pending.ts add summary  "<title>" --body-file <path>   (a session summary to read: its own Summary tag, never taken by
//                                                           autopilot, and the user's Complete archives it as read. Normally the autopilot add-on writes it:
//                                                           title "Session summary: <plans> (<done|paused|switch off>)")
//   (add) --follows <item id>: this item follows up that item (one in Picked up; refused for an item still in Pending review: use `edit`): it continues that item's trace, stores a link
//         that both detail pages show ("Follows up" / "Follow-ups"), and needs no --trace
//   (add, edit) --repo <name>: the project repo the item's code is in (one of the project's repos; --commits and --worktree are read there; an add defaults to
//         the session's repo when the project lists repos)
//   (add question) --kind <kind>: what the question is about. With autopilot on for the plan's project (or for the project, with --project), a card of
//         kind design | implementation | naming | scope | testing | docs | process | cap | verify | ticket | review that passes the checks is archived
//         at once as "taken by autopilot" and the session carries on with its recommended option; security, destructive, outward, direction, merge and
//         a loop wait for the user, and the CLI prints why (specs/core/data-and-inbox.md, "Autopilot"). Without --kind the card waits.
//   (add question) --failing "<check>": the check still failing ('none' when none is); a cap card needs it, and the same failing check twice waits.
//   (add review) --kind <kind>: with autopilot on, a review is kept as a record (archived at once) unless it is of a stop kind (its words are not scanned).
//   (add review) --merge-repo <absolute path>: with --merged or --commits only, not with --repo: the top level of a git checkout the project does not list (merge.ts names
//         the repo it merged in); the commits are read there and the card stores no repo name, so its code view may show nothing
//   (add review) --merged <merge commit>: the card records a merge into main the session made while autopilot is on. When the merge commit is a signed,
//         clean merge on main of a plain --task and the body's ## Checks records typecheck, tests, build and eval passing and no stop kind, the card is
//         archived at once as "merged by autopilot"; otherwise it waits and the CLI says to revert the merge (same spec, "Autopilot: a merge into main").
//   (add review, edit) --commits <sha>..<sha> | <sha>,<sha>,...: the commits the item is about (checked in the project root, stored as full shas);
//         the item's page then shows a Changes view with their diffs. --worktree: also save the uncommitted diff of tracked files as it is now
//         (attachments/<item id>/worktree.diff, refused past 512 KB: commit and use --commits instead). `edit` accepts either one alone.
//   IMAGES go in the body: a line of its own `![caption](/path/to/shot.png)`; the CLI copies the file into the item (the rules and limits:
//         specs/core/data-and-inbox.md, "Images in review items").
//   bun $AGENT_PLANNER_HOME/apps/cli/pending.ts list
//   bun $AGENT_PLANNER_HOME/apps/cli/pending.ts list --all   (every repo on the machine's list of dashboards: its plans', projects' and global items, read
//                                                           only, each line starting with [<repo name>]; needs no --plan)
//   (list) --dashboard <name>: read another dashboard on the machine's list instead (src/dashboard-flag.ts; refused on a command that changes something)
//   bun $AGENT_PLANNER_HOME/apps/cli/pending.ts pickup <id> --note "<what I am doing>"   (say you took a pickup item and are working on it:
//                                                           it moves to "Picked up (in progress)" and is no longer nudged)
//   bun $AGENT_PLANNER_HOME/apps/cli/pending.ts edit <id> [--title "..."] [--body-file x.md] --trace <id|new>
//                                                           (change an item YOU created while it is still in Pending review:
//                                                           same id, deep link, comments and trace; it shows "edited <time>";
//                                                           images the new body no longer shows are removed.
//                                                           An ASK can be edited by any session, with --note "<what changed and why>" (required):
//                                                           each edit adds a changelog comment to the ask, a record that waits on nothing)
//   bun $AGENT_PLANNER_HOME/apps/cli/pending.ts withdraw <id> --reason "<why>"   (an item YOU created is no longer
//                                                           needed and the user has not moved it yet: it goes to Archived
//                                                           as "withdrawn" with the reason, nothing is deleted)
//   bun $AGENT_PLANNER_HOME/apps/cli/pending.ts answered <id> --user-msg <id>   (the user answered the card in chat, or in a comment on the card,
//                                                           not with the page's Complete: their recorded message m_... or their comment c_... ON THIS CARD
//                                                           (cited by its id) is read back from the ledger, then the card goes to Archived as "answered in
//                                                           chat" with them and the comment ends resolved; pending, or pickup with no other open comment.
//                                                           An agent's comment, another card's comment or an unknown id is refused)
//   bun $AGENT_PLANNER_HOME/apps/cli/pending.ts review <id> --note "<why>"   (the "Move back to review" button, for the main session: an item in
//                                                           pickup/ (picked up or not) goes back to Pending review, e.g. it needs the
//                                                           user's answer first; the note is kept in the trace)
//   bun $AGENT_PLANNER_HOME/apps/cli/pending.ts done <id>      (after acting on an item in pickup/)
// Every command that changes something needs a session id and a trace id; `pickup`, `review`, `withdraw`, `answered` and `done` inherit the item's
// trace (specs/core/plans-and-sessions.md, "Session id and trace id"). `--plan <id>` names the plan; DASHBOARD_ROOT overrides the inbox
// folder (tests). The inbox in full: specs/core/data-and-inbox.md, "Pending review".

import './src/dashboard-flag.ts';
import { DASHBOARD_REPO_FLAG, dashboardHome } from './src/dashboard-repo.ts';
import { activeCommentsPath, activePlanDir, activePlanId, activeRepoRoot } from './src/plan-arg.ts';
import { runAutopilotGate, runAutopilotMergeGate, runAutopilotRecordGate } from './src/addons/installed.ts';
import { handedOverLine as handedOver, proposeCommandFor, takenReason, doneByReason, mergedReason } from '@agent-planner/core/domain/autopilot-wait.ts';
import type { HandedOver } from '@agent-planner/core/domain/autopilot-wait.ts';
import { readWorktreeDiff, resolveCommits, saveWorktreeDiff } from './src/review-code-link.ts';
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { copyEmbedded, droppedImages, embedLocalImages, pruneUnreferenced } from '@agent-planner/core/storage/attachments.ts';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { invisibleAgentPaths } from './src/docs-import.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { WORKING_ACTION, workingByItem } from '@agent-planner/core/domain/working.ts';
import { commentsOfItem } from '@agent-planner/core/domain/comment-groups.ts';
import { closeItem, delegatedAnswerRefusal, finishItem, loadComments } from './src/comment-close.ts';
import { changelogRecord } from '@agent-planner/core/storage/comments-core.ts';
import { deleteAskCard } from '@agent-planner/core/storage/ask-delete.ts';
import { answerInChat } from './src/pending-answered.ts';
import { mergeRecordEditRefusal } from './src/merge-record-guard.ts';
import { askRepoFolder, currentBaseline, pickupBaseline } from '@agent-planner/core/integrations/ask-baseline.ts';
import { flagValue } from '@agent-planner/core/domain/cli-args.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import type { EmbeddedCopy } from '@agent-planner/core/types/docs.ts';
import { requireCaller } from './src/cli-caller.ts';
import { handoverVerdict } from './src/item-handover.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { readRegistry, planIsDone } from '@agent-planner/core/storage/sessions.ts';
import { rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import { projectOf } from '@agent-planner/core/storage/membership.ts';
import { capQuestionMarker } from '@agent-planner/core/domain/plan-cap.ts';
import { questionCardProblems, recommendedRounds, withHowToAnswer } from '@agent-planner/core/domain/question-card.ts';
import { taskStatus, waitingTaskLine } from './src/task-link.ts';
import { printEveryRepoItems } from './src/every-repo.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { repoPath, resolveRepoFlag } from '@agent-planner/core/storage/project-repos.ts';
import { appendTraceEvent, parseCaller, readTraceEvents, resolveParent, waitingPickupTraces } from '@agent-planner/core/domain/trace.ts';

// `list --all`: every repo's items, read only (no store, no folder created), before anything opens this plan's store.
if (process.argv.includes('--all')) {
	if (process.argv[2] !== 'list') {
		console.error('--all goes with list only: pending.ts list --all');
		process.exit(2);
	}
	printEveryRepoItems();
	process.exit(0);
}

const CAP_QUESTION_MARKERS = [capQuestionMarker('eval'), capQuestionMarker('verify')];
const store = createPendingStore({
	root: activePlanDir,
	dbPath: '',
	useDb: false,
});
const [command, ...rawArgs] = process.argv.slice(2);
const caller = parseCaller(rawArgs);
const args = caller.args;
const traceRoot = activePlanDir;
const planIdForTrace = activePlanId;

// Commands that change something need a session id and a trace id (see packages/core/src/domain/trace.ts).
const callerOrExit = (derivedTrace: string | undefined, inheritedFrom?: string) => requireCaller(caller, derivedTrace, inheritedFrom);

const flag = (name: string): string | undefined => flagValue(args, name);

/**
 * The session the store checks as the item's creator. The creator itself passes as is; the current main session of the item's plan or project
 * passes as the creator once the creator has ended (a resume, /clear or restart gives the work a new session id); every other caller is refused,
 * with the reason and what to do instead. Returns the session to check and, on a handover, the earlier creator for the trace.
 */
function sessionForCreatorCheck(item: { session: string }, caller: string, verb: 'edit' | 'withdraw'): { session: string; handedOverFrom?: string } {
	if (item.session === caller) return { session: caller };
	const base = dataDir();
	const verdict = handoverVerdict({ registry: readRegistry(runtimeDir()), scope: planIdForTrace, caller, creator: item.session, lookup: { rootOf: (id) => rootPlanOf(base, id), projectOf: (id) => projectOf(base, id), isDone: (id) => planIsDone(base, id) } });
	if (verdict.ok) return { session: item.session, handedOverFrom: item.session };
	console.error(`this item was created by another session (${item.session.slice(0, 8)}) and you cannot ${verb} it: ${verdict.why}; only its creator, or this ${planIdForTrace.startsWith('project:') ? 'project' : 'plan'}'s main session once the creator has ended, can. Add your own review instead: ${cliCommand('pending', planIdForTrace)} add review "<title>" --body-file <path> --trace new --root (do not ask the user first)`);
	process.exit(1);
}

// A CliError with code 2 (bad usage) exits 2, anything else 1.
const exitCodeOf = (err: unknown): number => (typeof err === 'object' && err !== null && 'code' in err && err.code === 2 ? 2 : 1);

if ((command === 'add' || command === 'edit') && args.some((arg) => arg === '--attach' || arg === '--detach')) {
	console.error('--attach and --detach were removed: put the image in the body, on a line of its own: ![caption](/path/to/shot.png) (png, jpg, jpeg or webp; a relative path is relative to the --body-file folder, or to the current directory with --body). The CLI copies the file into the item and rewrites the line. On edit, images the new body no longer shows are removed.');
	process.exit(2);
}

/**
 * A question card the user cannot answer without the conversation: refused, with what it lacks and the shape it needs. A cap question
 * (`task` cap:eval|cap:verify) must also name, in its recommended option, the round count a Complete gives (plans.ts cap --item).
 */
function refuseThinQuestion(body: string, task: string): void {
	const recommended = CAP_QUESTION_MARKERS.includes(task) ? recommendedRounds(body) : null;
	const problems = [...questionCardProblems(body), ...(recommended && !recommended.ok ? [recommended.problem] : [])];
	if (!problems.length) return;
	console.error(`a question card must explain itself and carry your best choice, so the user can answer it from the page without this conversation:\n${problems.map((problem) => `  - ${problem}`).join('\n')}\nThe shape:\n  ## Question        one decision, in plain words\n  ## Context         what happened and why you ask now\n  ## Options         2 to 4 bullets, each: what happens and what it costs; your pick in bold with "(recommended)"\n  ## Recommendation  which option you would pick, and why\n(specs/core/data-and-inbox.md, "Pending review"). Nothing was written.`);
	process.exit(2);
}

/** --commits and --worktree, checked before anything is written: a refused one leaves the item as it was. */
function readCodeLink({ allowed, folder, repo }: { allowed: boolean; folder: string | null; repo: string | undefined }): { commits: string; worktreeDiff: Buffer | null } {
	const rawCommits = flag('--commits');
	const wantsWorktree = args.includes('--worktree');
	if (rawCommits === undefined && !wantsWorktree) return { commits: '', worktreeDiff: null };
	if (!allowed) {
		console.error('--commits and --worktree go with a review: a question has no code to look at');
		process.exit(2);
	}
	// Never fall back to the home: the commits would be checked in a repo the item is not about.
	if (folder === null) {
		console.error(`--commits and --worktree: repo ${repo} is not one of this project's repos any more (or is no longer a git checkout): name a listed repo with --repo`);
		process.exit(2);
	}
	let commits = '';
	if (rawCommits !== undefined) {
		const resolved = resolveCommits(folder, rawCommits);
		if (!resolved.ok) {
			console.error(`--commits: ${resolved.error}`);
			process.exit(2);
		}
		commits = resolved.commits;
	}
	let worktreeDiff: Buffer | null = null;
	if (wantsWorktree) {
		const read = readWorktreeDiff(folder);
		if (!read.ok) {
			console.error(`--worktree: ${read.error}`);
			process.exit(1);
		}
		worktreeDiff = read.diff;
	}
	return { commits, worktreeDiff };
}

/**
 * `--repo <name>`: the repo a review item's code is in, checked against the plan's project, and the folder its commits and uncommitted diff are read
 * in (the home without one). With no flag the session's repo is the default for an add when the project lists repos; an edit keeps the item's repo.
 */
function repoOf(kept?: string): { name: string | undefined; folder: string | null } {
	const given = flag('--repo');
	const base = dataDir();
	// '' clears the repo, as plan.ts task edit --repo "" does.
	if (given === '') return { name: undefined, folder: activeRepoRoot };
	// The dashboard's own checkout (merge.ts's record of a harness improvement merged there): read git in it, store no repo name (it is not one of the project's repos).
	if (given === DASHBOARD_REPO_FLAG && command === 'add') return { name: undefined, folder: dashboardHome() };
	const flagged = resolveRepoFlag(base, activePlanId, given);
	if (!flagged.ok) {
		console.error(`--repo: ${flagged.message}`);
		process.exit(2);
	}
	const name = given === undefined && kept !== undefined ? kept || undefined : flagged.repo;
	return { name, folder: name ? repoPath(base, activePlanId, name) : activeRepoRoot };
}

/**
 * `--merge-repo <absolute path>` (add review, with --merged or --commits, no --repo): a repo the project does not list, which merge.ts merged in. Git for the
 * card (its commit link and the merge gate's facts) is read in that folder, and the card stores no repo name, so its code view may show nothing.
 */
function mergeRepoOf(repo: { name: string | undefined; folder: string | null }): { name: string | undefined; folder: string | null } {
	const given = flag('--merge-repo');
	if (given === undefined) return repo;
	const refuse = (why: string): never => {
		console.error(`--merge-repo: ${why}`);
		return process.exit(2);
	};
	if (command !== 'add' || args[0] !== 'review' && args[0] !== 'report') refuse('goes with  add review  only');
	if (flag('--merged') === undefined && flag('--commits') === undefined) refuse('needs --merged <commit> or --commits <range>: it says where those commits are read');
	if (flag('--repo') !== undefined) refuse('cannot go with --repo: name a listed repo or a folder, not both');
	if (!path.isAbsolute(given)) refuse(`${given} is not an absolute path`);
	let real = given;
	try {
		real = realpathSync(given);
	} catch {
		refuse(`${given} does not exist`);
	}
	const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: real, encoding: 'utf8' });
	const topReal = top.status === 0 ? realpathSync(top.stdout.trim()) : '';
	if (topReal !== real) refuse(`${given} is not the top level of a git checkout`);
	return { name: undefined, folder: real };
}

const handedOverLine = (id: string, why: HandedOver): string => handedOver(id, why, cliCommand('pending', planIdForTrace));

/** Writes the rule and verdict on the card and one trace line with the same fields. */
function recordHandedOver(id: string, why: HandedOver, trace = '', session = ''): void {
	if (!store.recordWaited(id, why.reason, new Date(), { rule: why.rule, verdict: why.verdict, matched: why.matched })) return;
	const suffix = ` (rule: ${why.rule}, ${why.verdict}${why.matched ? `, matched: ${why.matched}` : ''})`;
	if (trace) appendTraceEvent(traceRoot, { trace, plan: planIdForTrace, actor: 'agent', session, action: 'autopilot.waited', target: `item:${id}`, detail: `${why.reason.slice(0, 190 - suffix.length)}${suffix}`.slice(0, 190) });
}

// A handoff card is moved, written and closed by its own command and the dashboard only (handoff.ts).
if (command && ['pickup', 'review', 'withdraw', 'answered', 'edit', 'done'].includes(command) && store.readItem(args[0])?.kind === 'handoff') {
	console.error(`${args[0]} is a handoff card: pending.ts does not move or close it. The fresh session closes it with  handoff.ts done ${args[0]}  once everything is picked up; handoff.ts show ${args[0]} says where it is.`);
	process.exit(1);
}

try {
	if (command === 'add') {
		const [rawKind, title] = args;
		if (rawKind === 'report') console.error('note: `add report` is now `add review`. To store a task result in the Reports tab use `reports.ts add`.');
		const kind = rawKind === 'report' ? 'review' : rawKind;
		const bodyFile = flag('--body-file');
		const body = bodyFile ? readFileSync(bodyFile, 'utf8') : flag('--body');
		if (!kind || !title || !body) {
			console.error('usage: add <question|review|summary> "<title>" (--body-file <path> | --body "<markdown>") --trace new [--from <trace> | --root] [--session <id>]');
			process.exit(2);
		}
		if (kind === 'ask') {
			console.error(`an ask is added with ask.ts: ${cliCommand('ask', planIdForTrace)} add "<question>" --body-file <path> --trace new --root`);
			process.exit(2);
		}
		if (kind === 'handoff') {
			console.error('a handoff card is filed by the dashboard when the user asks for a handoff; pending.ts does not make one');
			process.exit(2);
		}
		if (kind === 'ticket') {
			console.error('a ticket is made only by improve.ts propose, with the improvement tasks it asks about: bun "$AGENT_PLANNER_HOME/apps/cli/improve.ts" propose ...');
			process.exit(2);
		}
		// While items sit in pickup/ (picked up or not), a review that follows up that work continues ITS trace
		// (--trace <the item's trace>), so the whole workflow stays one trace. Starting a fresh trace instead needs
		// an explicit choice: --from <trace> (new trace, linked to that work) or --root (unrelated).
		// --follows <item id>: link to the item this one follows up, and continue its trace (the choice the pickup rule asks for).
		const followsId = flag('--follows');
		let follows = '';
		if (followsId !== undefined) {
			const target = store.readItem(followsId);
			if (!target) {
				console.error(`no item "${followsId}" to follow up`);
				process.exit(1);
			}
			if (caller.trace !== undefined && caller.trace !== 'new' && caller.trace !== target.trace) {
				console.error(`--follows ${target.id} continues its trace${target.trace ? ` ${target.trace}` : ''}; drop --trace or pass that one`);
				process.exit(2);
			}
			// An item still in Pending review is not worked on yet: new content for it replaces its body (edit), it is not a follow-up.
			if (target.status === 'pending') {
				console.error(`${target.id} is still in Pending review: do not add a follow-up. Change it in place:\n  ${cliCommand('pending', planIdForTrace)} edit ${target.id} --body-file <path> --trace new\n(only the session that created it can edit it; if that is not you, add a separate item with --trace new --root.) --follows is for an item in Picked up that you finished working on.`);
				process.exit(2);
			}
			// closeItem would turn every open comment into a follow-up of the new item without anyone answering it.
			const openComments = commentsOfItem(loadComments(activeCommentsPath), target).filter((comment) => comment.status === 'open');
			if (openComments.length) {
				const closeCommand = cliCommand('close', planIdForTrace);
				console.error(`${target.id} still has ${openComments.length} open comment${openComments.length === 1 ? '' : 's'}: answer ${openComments.length === 1 ? 'it' : 'each'} before --follows, so none is closed as a follow-up unanswered:\n${openComments.map((comment) => `  ${comment.id}: ${closeCommand} resolve ${comment.id} "<what you did>" --evidence "<proof>"  |  ${closeCommand} reject ${comment.id} --reason "<why not>"  |  ${closeCommand} followup ${comment.id} --to <item id>`).join('\n')}`);
				process.exit(1);
			}
			// Before the new card is written: following up a picked-up card archives it.
			const refusal = delegatedAnswerRefusal(target);
			if (refusal) {
				console.error(refusal);
				process.exit(1);
			}
			follows = target.id;
			caller.trace = target.trace || 'new';
		}
		const waiting = waitingPickupTraces(traceRoot);
		const waitingList = waiting.map((item) => `  - ${item.trace}  (${item.id}: ${item.title})`).join('\n');
		if (!follows && caller.trace !== undefined && caller.trace !== 'new' && !waiting.some((item) => item.trace === caller.trace)) {
			console.error(`a new review starts a new trace: use --trace new${waiting.length ? `, or continue the trace of an item in pickup with --trace <one of these>:\n${waitingList}` : ''}`);
			process.exit(2);
		}
		if (!follows && caller.trace === 'new' && waiting.length > 0 && caller.from === undefined && !caller.root) {
			console.error(`item(s) are in pickup: a review that follows up that work continues its trace. Pass --trace <one of these>:\n${waitingList}\nOr start a separate trace: --trace new --from <trace> (linked to that work) or --trace new --root (unrelated).`);
			process.exit(2);
		}
		// Local images in the body are checked now, before the item exists, and copied into attachments/<id>/ once it does.
		const embedded = embedLocalImages({ body, baseDir: bodyFile ? path.dirname(path.resolve(bodyFile)) : process.cwd(), folder: path.join(traceRoot, 'attachments', '_new') });
		if (!embedded.ok) {
			console.error(embedded.error);
			process.exit(2);
		}
		const hidden = invisibleAgentPaths(embedded.body);
		if (hidden.length) {
			console.error(`warning: the body mentions .agents/ files the dashboard cannot show (only plans/<id>/docs/ is listed under Decision docs):\n${hidden.map((ref) => `  ${ref}  ->  ${cliCommand('docs', activePlanId)} add ${ref} --trace new`).join('\n')}`);
		}
		let parent: string;
		try {
			// Continuing a trace needs no parent link (it IS that trace); otherwise --from / --root decide.
			parent = follows || caller.trace !== 'new' ? '' : resolveParent({ from: caller.from, root: caller.root, pickup: waitingPickupTraces(traceRoot) });
		} catch (err) {
			console.error(errorMessage(err));
			process.exit(2);
		}
		const { session, trace } = callerOrExit(undefined);
		// --task <id>: the plan task this item is about. Only a link (shown on the item); the task's status is never changed.
		// --task cap:eval|cap:verify marks a question asked for the plan's cap (plans.ts cap --item accepts only such a question): no plan task.
		const taskId = flag('--task') ?? '';
		if (taskId && !CAP_QUESTION_MARKERS.includes(taskId) && taskStatus(traceRoot, taskId) === null) {
			console.error(`--task ${taskId}: the plan has no such task (plan.ts tasks lists them)`);
			process.exit(2);
		}
		const repo = mergeRepoOf(repoOf());
		const askedKind = flag('--kind');
		const failing = flag('--failing');
		if (failing !== undefined && kind !== 'question') {
			console.error('--failing goes with a question: it names the check still failing (a cap card needs it; the same failing check twice is a loop)');
			process.exit(2);
		}
		const mergedCommit = flag('--merged');
		if (mergedCommit !== undefined && kind !== 'review') {
			console.error('--merged goes with a review: pending.ts add review "<title>" --merged <merge commit> --task <task> --body-file <path with ## Checks>');
			process.exit(2);
		}
		const codeLink = readCodeLink({ allowed: kind === 'review', folder: repo.folder, repo: repo.name });
		if (kind === 'question') refuseThinQuestion(embedded.body, taskId);
		const id = store.addItem({ kind, title, body: kind === 'question' ? withHowToAnswer(embedded.body) : embedded.body, trace, session, from: parent, follows, task: taskId, commits: codeLink.commits, worktree: codeLink.worktreeDiff ? new Date().toISOString() : '', ...(repo.name ? { repo: repo.name } : {}), ...(kind === 'question' && askedKind ? { questionKind: askedKind } : {}) });
		copyEmbedded({ folder: path.join(traceRoot, 'attachments', id), copies: embedded.copies });
		if (codeLink.worktreeDiff) saveWorktreeDiff(path.join(traceRoot, 'attachments', id), codeLink.worktreeDiff);
		appendTraceEvent(traceRoot, { trace, plan: planIdForTrace, actor: 'agent', session, action: 'item.add', target: `pending:${id}`, detail: `${kind}: ${title}${follows ? ` (follows up item ${follows})` : parent ? ` (follows up ${parent})` : ''}`, ...(parent ? { from: parent } : {}) });
		console.log(`added ${id}  (trace ${trace})${embedded.copies.length ? `  ${embedded.copies.length} image(s) embedded` : ''}${taskId ? `  linked to task ${taskId}` : ''}${repo.name ? `  repo ${repo.name}` : ''}${codeLink.commits ? `  commits ${codeLink.commits}` : ''}${codeLink.worktreeDiff ? `  worktree diff saved (${codeLink.worktreeDiff.length} bytes)` : ''}`);
		// What every autopilot gate is told about the card just written, and how it archives it.
		const card = { dataBase: dataDir(), planId: activePlanId, planDir: traceRoot, commentsPath: activeCommentsPath, repoRoot: activeRepoRoot, repoFolder: repo.folder, itemId: id, title, body: embedded.body, task: taskId, now: new Date() };
		const archiveAs = (reason: string): { ok: true } | { ok: false; error: string } => {
			const archived = store.discard(id, { outcome: 'autopilot', reason, requireSession: session });
			return archived.ok ? { ok: true } : { ok: false, error: archived.error };
		};
		if (kind === 'question') {
			const gate = runAutopilotGate({
				...card,
				kind: askedKind,
				...(failing !== undefined ? { failing } : {}),
				archive: (option) => archiveAs(takenReason(option)),
			});
			if (gate.state === 'wait') {
				// Only a record of the gate's answer: the same reason goes on the card and into the trace (the Traces tab, the session summary's "Waited for you").
				recordHandedOver(id, gate, trace, session);
				console.log(`autopilot is on for project ${gate.project}: ${handedOverLine(id, gate)}. Carry on with other work and do not ask again.`);
			}
			if (gate.state === 'took') {
				appendTraceEvent(traceRoot, { trace, plan: planIdForTrace, actor: 'agent', session, action: 'item.autopilot', target: `pending:${id}`, detail: `taken by autopilot: option "${gate.option}" (kind ${gate.kind}): ${title}`.slice(0, 190) });
				const capStep = gate.kind === 'cap' ? ` Raise the cap by that option's rounds: ${cliCommand('plans')} cap ${activePlanId} --item ${id} --trace ${trace}.` : '';
				console.log(`autopilot took option "${gate.option}" for ${id} (kind ${gate.kind}) and archived it as taken by autopilot: go on with that option.${capStep} The user sees it in Archived and in the project's summary.`);
			}
		}
		if (kind === 'review' && mergedCommit === undefined) {
			const record = runAutopilotRecordGate({
				...card,
				kind: askedKind,
				archive: (option) => archiveAs(doneByReason(option)),
			});
			if (record.state === 'wait') {
				recordHandedOver(id, record, trace, session);
				console.log(`autopilot is on for project ${record.project}: review ${handedOverLine(id, record)}.`);
			}
			if (record.state === 'took') {
				appendTraceEvent(traceRoot, { trace, plan: planIdForTrace, actor: 'agent', session, action: 'item.autopilot', target: `pending:${id}`, detail: `kept as a record by autopilot: ${title}`.slice(0, 190) });
				console.log(`autopilot kept review ${id} as a record (archived, listed on the project's summary card): carry on. If the user moves it back to review, wait for their answer on it.`);
			}
		}
		if (mergedCommit !== undefined) {
			const merge = runAutopilotMergeGate({
				...card,
				commit: mergedCommit,
				archive: () => archiveAs(mergedReason(mergedCommit)),
			});
			const revert = `git revert -S -m 1 --no-edit ${mergedCommit}`;
			if (merge.state === 'kept') {
				appendTraceEvent(traceRoot, { trace, plan: planIdForTrace, actor: 'agent', session, action: 'item.autopilot', target: `pending:${id}`, detail: `merged by autopilot: ${mergedCommit}: ${title}`.slice(0, 190) });
				console.log(`autopilot kept the merge ${mergedCommit} for ${id} and archived the card as merged by autopilot: make it live (daemon.ts restart). While autopilot is on, a restart that asks for --force (it drops another project's open pages) runs with --force, and you tell the user in chat that you did. If the user reopens the card, revert with ${revert}.`);
			} else {
				if (merge.state === 'wait') recordHandedOver(id, merge, trace, session);
				const why = merge.state === 'off' ? 'autopilot is off for this plan: the merge waits for the user' : `autopilot is on for project ${merge.project}: ${handedOverLine(id, merge)}`;
				console.log(`${why}. Do not make it live; revert the merge now with ${revert} and leave the card for the user.`);
			}
		}
		if (follows) {
			// The follow-up replaces the item it follows: that item leaves "Picked up" (archived as superseded). The guard above ran first,
			// so no comment is open here and closeItem only archives the item.
			const followed = store.readItem(follows);
			if (followed?.status === 'pickup') {
				const commentsFile = activeCommentsPath;
				try {
					const closed = closeItem({ kind: 'followup', itemId: follows, note: `Superseded by "${title}"`, toItem: id, commentsPath: commentsFile, planDir: traceRoot, planId: planIdForTrace, caller, requireCaller });
					console.log(`superseded ${follows} (left Picked up, archived)${closed.closed.length ? `; closed ${closed.closed.length} open comment${closed.closed.length === 1 ? '' : 's'} as follow-up -> ${id}` : ''}`);
				} catch (err) {
					console.error(`warning: could not archive ${follows}: ${errorMessage(err)}`);
				}
			}
		}
	} else if (command === 'pickup') {
		// "I took this pickup item and am working on it": the item stays in pickup/ (done archives it), the
		// dashboard lists it under "Picked up (in progress)" and stops nudging for it. Run it again to change the note.
		const item = store.readItem(args[0]);
		if (!item) {
			console.error(`no item "${args[0] ?? ''}"`);
			process.exit(args[0] ? 1 : 2);
		}
		// An ask is worked on from Brainstorm too (no click needed): the pickup also records the repo as it is now, the state `ask.ts answer` holds the repo to.
		const askInBrainstorm = item.kind === 'ask' && item.status === 'pending';
		if (item.status !== 'pickup' && !askInBrainstorm) {
			console.error(`${item.id} is in ${item.status}: only an item the user moved to pickup (or an ask in Brainstorm) can be marked as picked up`);
			process.exit(1);
		}
		const { session, trace } = callerOrExit(item.trace || undefined, item.id);
		const note = (flag('--note') ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
		// An ask's baseline starts when it is added (HEAD only from the page); this first pickup completes it with the working tree, and a baseline that is
		// already complete is only confirmed. A repo that moved since the add refuses it (nothing is marked picked up).
		let baseline = '';
		if (item.kind === 'ask') {
			const folder = askRepoFolder({ base: dataDir(), scope: activePlanId, repo: item.repo, fallback: activeRepoRoot });
			const picked = pickupBaseline({ recorded: item.askBaseline, now: currentBaseline(folder, dataDir()) });
			if ('problem' in picked) {
				console.error(`${item.id}: ${picked.problem}`);
				process.exit(1);
			}
			baseline = picked.baseline;
		}
		appendTraceEvent(traceRoot, { trace, plan: planIdForTrace, actor: 'agent', session, action: WORKING_ACTION, target: `pending:${item.id}`, detail: note });
		if (baseline) store.recordAsk(item.id, { baseline });
		console.log(`picked up ${item.id}  (trace ${trace})${note ? `  note: ${note}` : ''}${baseline ? '  ask: read only, the repo state is recorded (ask.ts answer refuses once it changes)' : ''}`);
	} else if (command === 'review') {
		// The same move as the dashboard's "Move back to review" button: pickup/ -> pending/. Only a pickup item (the archive stays the user's to restore).
		const item = store.readItem(args[0]);
		if (!item) {
			console.error(`no item "${args[0] ?? ''}"`);
			process.exit(args[0] ? 1 : 2);
		}
		if (item.status !== 'pickup') {
			console.error(`${item.id} is in ${item.status}: only an item in pickup can be moved back to review`);
			process.exit(1);
		}
		// Back in Pending review its creator could withdraw it, which archives it.
		const refusal = delegatedAnswerRefusal(item, 'takes back a card the user answered');
		if (refusal) {
			console.error(refusal);
			process.exit(1);
		}
		const { session, trace } = callerOrExit(item.trace || undefined, item.id);
		const note = (flag('--note') ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
		const moved = store.moveToReview(item.id);
		if (!moved.ok) {
			console.error(moved.error);
			process.exit(1);
		}
		appendTraceEvent(traceRoot, { trace, plan: planIdForTrace, actor: 'agent', session, action: 'item.review', target: `pending:${item.id}`, detail: `${item.title}${note ? ` (${note})` : ''}` });
		console.log(`moved ${item.id} back to review  (trace ${trace})${note ? `  note: ${note}` : ''}`);
	} else if (command === 'withdraw') {
		const existing = store.readItem(args[0]);
		if (!existing) {
			console.error(`no item "${args[0] ?? ''}"`);
			process.exit(args[0] ? 1 : 2);
		}
		if (existing.status !== 'pending') {
			console.error(`${existing.id} is in ${existing.status}: only an item still waiting in Pending review can be withdrawn (the user has already moved or archived it)`);
			process.exit(1);
		}
		const reason = (flag('--reason') ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
		if (!reason) {
			console.error('usage: pending.ts withdraw <id> --reason "<why it is no longer needed>" [--session <id>]   (inherits the trace of the item: no --trace)');
			process.exit(2);
		}
		const { session, trace } = callerOrExit(existing.trace || undefined, existing.id);
		if (existing.kind === 'ask') {
			// An ask is never archived but by a transform: withdrawing one deletes it for good (its comments too), with one trace line as the record.
			const deleted = deleteAskCard({ store, root: traceRoot, commentsPath: activeCommentsPath, id: existing.id });
			if (!deleted.ok) {
				console.error(deleted.error);
				process.exit(1);
			}
			appendTraceEvent(traceRoot, { trace, plan: planIdForTrace, actor: 'agent', session, action: 'item.delete', target: `pending:${existing.id}`, detail: `"${existing.title}": ${reason}` });
			console.log(`deleted ${existing.id}  (trace ${trace})  reason: ${reason}  (an ask is deleted, not archived)`);
			const askWaiting = waitingTaskLine({ item: existing, planDir: traceRoot, planId: planIdForTrace, trace });
			if (askWaiting) console.log(askWaiting);
			process.exit(0);
		}
		const creator = sessionForCreatorCheck(existing, session, 'withdraw');
		const result = store.discard(existing.id, { outcome: 'withdrawn', reason, requireSession: creator.session });
		if (!result.ok) {
			console.error(result.error);
			process.exit(1);
		}
		appendTraceEvent(traceRoot, { trace, plan: planIdForTrace, actor: 'agent', session, action: 'item.withdraw', target: `pending:${existing.id}`, detail: creator.handedOverFrom ? `${reason} (handover: created by earlier session ${creator.handedOverFrom})` : reason });
		console.log(`withdrawn ${existing.id}  (trace ${trace})  reason: ${reason}`);
		const waiting = waitingTaskLine({ item: existing, planDir: traceRoot, planId: planIdForTrace, trace });
		if (waiting) console.log(waiting);
	} else if (command === 'answered') {
		// A card the user answered in chat: archived as answered (not withdrawn) once their recorded message is read back from the ledger.
		const result = answerInChat({ itemId: args[0], msg: flag('--user-msg'), said: flag('--user-said'), commentsPath: activeCommentsPath, planDir: traceRoot, planId: planIdForTrace, caller, requireCaller });
		console.log(`answered ${result.item.id} in ${result.comment ? `a comment on the card (${result.comment})` : 'chat'}  (trace ${result.trace})  the user said: "${result.words}"`);
		const waiting = waitingTaskLine({ item: result.item, planDir: traceRoot, planId: planIdForTrace, trace: result.trace });
		if (waiting) console.log(waiting);
	} else if (command === 'edit') {
		// Update an item you created instead of withdrawing it and adding a new one: same id, deep link, comments and trace.
		const existing = store.readItem(args[0]);
		if (!existing) {
			console.error(`no item "${args[0] ?? ''}"`);
			process.exit(args[0] ? 1 : 2);
		}
		if (existing.status !== 'pending') {
			console.error(`${existing.id} is in ${existing.status}: only an item still waiting in Pending review can be edited (once the user has moved it, add a new item or comment on it)`);
			process.exit(1);
		}
		const editNote = (flag('--note') ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
		if (existing.kind === 'ask' && !editNote) {
			console.error(`${existing.id} is an ask: an edit needs --note "<what changed and why>" (it becomes a changelog comment on the ask, so a reader can trace the change). Nothing was changed.`);
			process.exit(2);
		}
		const newTitle = flag('--title');
		const editBodyFile = flag('--body-file');
		const newBody = editBodyFile ? readFileSync(editBodyFile, 'utf8') : flag('--body');
		if (newTitle === undefined && newBody === undefined && flag('--commits') === undefined && flag('--repo') === undefined && !args.includes('--worktree')) {
			console.error('usage: pending.ts edit <id> [--title "<new title>"] [--body-file <path> | --body "<markdown>"] [--commits <sha>..<sha>|<sha>,<sha>] [--worktree] [--repo <name>] [--note "<what changed and why>": required for an ask] --trace <id|new> [--session <id>]   (images: a line `![caption](/path/to/shot.png)` in the body)');
			process.exit(2);
		}
		if (newTitle !== undefined && !newTitle.trim()) {
			console.error('the title cannot be empty');
			process.exit(2);
		}
		if (newBody !== undefined && !newBody.trim()) {
			console.error('the body cannot be empty');
			process.exit(2);
		}
		// An edit keeps the item's trace: `--trace new` (or none) just means "the item's own".
		const { session, trace } = requireCaller({ ...caller, trace: caller.trace === 'new' ? undefined : caller.trace }, existing.trace || undefined);
		const creator: { session: string; handedOverFrom?: string } = existing.kind === 'ask' ? { session: '' } : sessionForCreatorCheck(existing, session, 'edit');
		const repo = repoOf(existing.repo ?? '');
		// Commits and a saved diff were read in the old repo: a new repo needs them given again, read there.
		const repoChanges = flag('--repo') !== undefined && (repo.name ?? '') !== (existing.repo ?? '');
		const regiven = (flag('--commits') !== undefined || !existing.commits) && (args.includes('--worktree') || !existing.worktree);
		if (repoChanges && !regiven) {
			console.error(`--repo changes the item's repo: give --commits or --worktree again, read in ${repo.name ?? 'the home repo'}`);
			process.exit(2);
		}
		const codeLink = readCodeLink({ allowed: existing.kind === 'review', folder: repo.folder, repo: repo.name });
		const folder = path.join(traceRoot, 'attachments', existing.id);
		// Local images in the new body are checked first (nothing changes if one is wrong), copied after the text is saved.
		const embedded = newBody === undefined ? null : embedLocalImages({ body: newBody, baseDir: editBodyFile ? path.dirname(path.resolve(editBodyFile)) : process.cwd(), folder });
		if (embedded && !embedded.ok) {
			console.error(embedded.error);
			process.exit(2);
		}
		// An ask's edit replaces its whole body: leaving out a picture it shows would remove it, so that needs --drop-images (the same rule as ask-card.ts).
		if (embedded?.ok && existing.kind === 'ask' && !args.includes('--drop-images')) {
			const dropped = droppedImages(existing.body, embedded.body);
			if (dropped.length) {
				console.error(`this edit leaves out ${dropped.length} picture(s) the card shows: ${dropped.map((name) => `![..](attachments/${name})`).join(', ')}. Keep those lines in the new body, or pass --drop-images only when the user asked to remove them`);
				process.exit(2);
			}
		}
		if (embedded && existing.kind === 'question') refuseThinQuestion(embedded.body, existing.task);
		const beyondRefusal = embedded && existing.kind === 'review' ? mergeRecordEditRefusal(existing.body, embedded.body) : null;
		if (beyondRefusal) {
			console.error(beyondRefusal);
			process.exit(2);
		}
		const editedBody = embedded && existing.kind === 'question' ? withHowToAnswer(embedded.body) : embedded?.body;
		const edited = store.editPending(existing.id, { title: newTitle === undefined ? undefined : newTitle.replace(/\s+/g, ' ').trim(), body: editedBody, commits: codeLink.commits || undefined, worktree: codeLink.worktreeDiff ? new Date().toISOString() : undefined, ...(flag('--repo') !== undefined ? { repo: repo.name ?? '' } : {}), requireSession: creator.session });
		if (!edited.ok) {
			console.error(edited.error);
			process.exit(1);
		}
		if (codeLink.worktreeDiff) saveWorktreeDiff(folder, codeLink.worktreeDiff);
		let images: { added: EmbeddedCopy[]; removed: string[] } = { added: [], removed: [] };
		if (embedded) {
			copyEmbedded({ folder, copies: embedded.copies });
			images = { added: embedded.copies, removed: pruneUnreferenced({ folder, referenced: embedded.referenced }) };
		}
		const parts = [newTitle !== undefined ? 'title' : '', newBody !== undefined ? 'body' : '', flag('--repo') !== undefined ? (repo.name ? `repo ${repo.name}` : 'repo cleared') : '', codeLink.commits ? 'commits' : '', codeLink.worktreeDiff ? 'worktree diff' : '', images.added.length ? `+${images.added.length} image(s)` : '', images.removed.length ? `-${images.removed.length} image(s)` : ''].filter(Boolean);
		appendTraceEvent(traceRoot, { trace, plan: planIdForTrace, actor: 'agent', session, action: 'item.edit', target: `pending:${existing.id}`, detail: `${parts.join(', ')}${existing.kind === 'ask' ? `: ${editNote}` : ''}${creator.handedOverFrom ? ` (handover: created by earlier session ${creator.handedOverFrom})` : ''}` });
		// An ask's edit leaves a changelog comment: a record under the ask's trace (what changed, who, why), never open.
		if (existing.kind === 'ask') {
			const detail = [newTitle !== undefined ? `title "${existing.title}" -> "${newTitle.replace(/\s+/g, ' ').trim()}"` : '', newBody !== undefined ? 'body changed' : '', images.added.length ? `+${images.added.length} image(s) (${images.added.map((copy) => copy.name).join(', ')})` : '', images.removed.length ? `-${images.removed.length} image(s) (${images.removed.join(', ')})` : ''].filter(Boolean);
			appendFileSync(activeCommentsPath, `${JSON.stringify(changelogRecord({ item: existing.id, trace: existing.trace || trace, session, at: edited.edited, parts: detail.length ? detail : parts, note: editNote }))}\n`);
		}
		console.log(`edited ${existing.id}  (trace ${trace})  changed: ${parts.join(', ')}  deep link: #review/${existing.id}`);
	} else if (command === 'done') {
		// Closes an item in pickup once every comment nested in it was answered (close.ts resolve|reject|followup <comment id>): archived with a report of how they ended.
		const note = args[1] ?? '';
		const result = finishItem({ itemId: args[0], note, commentsPath: activeCommentsPath, planDir: traceRoot, planId: planIdForTrace, caller, requireCaller });
		console.log(`done ${result.item.id}: ${result.report}  (trace ${result.trace})`);
		const waiting = waitingTaskLine({ item: result.item, planDir: traceRoot, planId: planIdForTrace, trace: result.trace });
		if (waiting) console.log(waiting);
	} else if (command === 'verdict') {
		// Settles a card autopilot handed over on a needs-check rule: the session decides, never the user (specs/addons/autopilot.md, "Why a card was handed to the user").
		const [id, verdict] = args;
		const why = (flag('--why') ?? '').replace(/\s+/g, ' ').trim();
		const ticket = flag('--ticket');
		if (ticket !== undefined && (verdict !== 'harness-fail' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/.test(ticket))) {
			console.error('--ticket <id> goes with harness-fail only: the improvement ticket that improve.ts propose printed');
			process.exit(2);
		}
		if (!id || (verdict !== 'necessary' && verdict !== 'harness-fail') || !why) {
			console.error('usage: pending.ts verdict <card> necessary|harness-fail --why "<one line>" [--ticket <id>] --trace new (necessary: name the harness rule that requires the user; harness-fail: a false stop, then run the improve.ts propose command this prints and record its ticket with --ticket)');
			process.exit(2);
		}
		const item = store.readItem(id);
		if (!item || item.status !== 'pending') {
			console.error(`${id} is not a card waiting in Pending review`);
			process.exit(1);
		}
		if (!item.autopilotWaited) {
			console.error(`${id} was not handed over by autopilot: there is no recorded wait to settle`);
			process.exit(1);
		}
		if (item.autopilotWaitedVerdict === 'necessary') {
			console.error(`${id} is already necessary (rule ${item.autopilotWaitedRule ?? 'unrecorded'}): its rule requires the user, so nothing is left to settle`);
			process.exit(1);
		}
		if (verdict === 'necessary' && why.split(' ').length < 3) {
			console.error('--why for necessary names the harness rule that requires the user, in a few words (for example "specs/addons/autopilot.md: a stop word near delete")');
			process.exit(2);
		}
		const ids = callerOrExit(undefined);
		if (!store.recordVerdict(id, verdict, why, ticket !== undefined ? { ticket } : {})) {
			console.error(`${id}: the verdict could not be written`);
			process.exit(1);
		}
		appendTraceEvent(traceRoot, { trace: ids.trace, plan: planIdForTrace, actor: 'agent', session: ids.session, action: 'autopilot.verdict', target: `item:${id}`, detail: `${verdict} (rule: ${item.autopilotWaitedRule ?? 'unrecorded'}): ${why}`.slice(0, 190) });
		console.log(`recorded ${verdict} for ${id} (rule ${item.autopilotWaitedRule ?? 'unrecorded'}): ${why}`);
		if (verdict === 'harness-fail' && ticket !== undefined) console.log(`ticket ${ticket} recorded on ${id}`);
		else if (verdict === 'harness-fail') console.log(`This was a false stop of the harness: propose the ticket now, naming the card as its source:\n  ${proposeCommandFor(cliCommand('improve', planIdForTrace), id)}\nThe ticket's --source names this card, which is how the summary finds it; when it prints the ticket id, record it with: ${cliCommand('pending', planIdForTrace)} verdict ${id} harness-fail --why "<same line>" --ticket <ticket id> --trace new. The session summary lists it as an open item until a ticket names this card.`);
	} else if (command === 'autopilot-check') {
		// Re-runs autopilot's decision on a card waiting in Pending review under the current switch, without taking it, and records why it would wait.
		const [id] = args;
		if (!id) {
			console.error('usage: pending.ts autopilot-check <card> [--failing "<check>"] [--trace new]  (a ticket card: improve.ts autopilot-check <ticket>)');
			process.exit(2);
		}
		const item = store.readItem(id);
		if (!item || item.status !== 'pending') {
			console.error(`${id} is not a card waiting in Pending review`);
			process.exit(1);
		}
		const scope = { dataBase: dataDir(), planId: activePlanId, planDir: traceRoot, commentsPath: activeCommentsPath, repoRoot: activeRepoRoot, repoFolder: repoOf(item.repo || undefined).folder, itemId: id, task: item.task ?? '', now: new Date(), dryRun: true, archive: () => ({ ok: false as const, error: 'a check never archives' }) };
		const failing = flag('--failing');
		let gate: ReturnType<typeof runAutopilotGate>;
		if (item.kind === 'question' && item.questionKind === 'cap' && failing === undefined) {
			console.error(`${id} is a cap card: a cap card is checked with --failing "<the check still failing>" or --failing none; nothing decided`);
			process.exit(2);
		}
		if (item.kind === 'question') gate = runAutopilotGate({ ...scope, title: item.title, body: item.body, kind: item.questionKind, ...(failing !== undefined ? { failing } : {}) });
		else if (item.kind === 'review') gate = runAutopilotRecordGate({ ...scope, title: item.title, body: item.body, kind: undefined });
		else {
			console.error(item.kind === 'ticket' ? `${id} is a ticket: run  ${cliCommand('improve', planIdForTrace)} autopilot-check ${id}` : `${id} is a ${item.kind} card: autopilot decides question, review and ticket cards only`);
			process.exit(2);
		}
		if (gate.state === 'off') console.log(`autopilot is off for this plan (the add-on or the user's switch): ${id} waits for the user, and nothing was recorded`);
		else if (gate.state === 'takeable') console.log(`autopilot could take ${id}: option "${gate.option}" (kind ${gate.kind}). Nothing was taken or archived.`);
		else if (gate.state === 'wait') {
			recordHandedOver(id, gate, caller.trace && caller.trace !== 'new' ? caller.trace : '', caller.session ?? '');
			console.log(`autopilot is on for project ${gate.project}: ${handedOverLine(id, gate)}. Recorded on the card.`);
		}
	} else if (command === 'list') {
		const items = store.scan();
		const working = workingByItem(readTraceEvents(traceRoot, { limit: 10000 }));
		if (items.length === 0) console.log('No pending or pickup items.');
		for (const item of items) console.log(`[${item.status === 'pickup' && working.has(item.id) ? 'picked-up' : item.status}] ${item.id}  ${item.kind}  ${item.title}${item.repo ? `  repo ${item.repo}` : ''}${item.trace ? `  trace ${item.trace}` : ''}${item.session ? `  session ${item.session}` : ''}${item.movedAt ? `  moved ${item.movedAt}` : ''}`);
		// Archived cards are not listed (a refresh reads only what is live): they are searched with data.ts.
		const archived = store.archivedCount();
		if (archived > 0) console.log(`${archived} archived card(s) are not listed: search them with  bun "$AGENT_PLANNER_HOME/apps/cli/data.ts" archive --plan ${planIdForTrace} (or --project <id>) --search "<text>"`);
	} else {
		console.error('usage: pending.ts add <question|review> "<title>" (--body-file <path> | --body "<markdown>") [--kind <kind>] [--failing "<check>"] [--merged <merge commit>] [--task <id>] [--commits <sha>..<sha>] [--worktree] [--repo <name>] --trace new | list | pickup <id> [--note "..."] | edit <id> [--title ...] [--body-file ...] [--commits ...] [--worktree] | review <id> [--note "..."] | withdraw <id> --reason "..." | answered <id> --user-msg <id of the user message m_... or of their comment c_... on this card> | done <id> [--trace <id>] | verdict <card> necessary|harness-fail --why "<one line>" | autopilot-check <card>');
		process.exit(2);
	}
} catch (err) {
	console.error(errorMessage(err));
	process.exit(exitCodeOf(err));
} finally {
	store.close();
}
