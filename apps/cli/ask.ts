// Brainstorm asks: a question that is answered read only and becomes work only through the user's words (specs/core/data-and-inbox.md, "Brainstorm").
//   bun $AGENT_PLANNER_HOME/apps/cli/ask.ts add "<question>" (--body-file <path> | --body "<markdown>") --trace new [--from <trace> | --root] [--session <id>]
//       a question for the user's Brainstorm section (the body needs ## Question and ## Context; no Options or Recommendation). It is a card with its own
//       trace, discussed in place like any card (comments, Send to agent now, Complete) and listed in Brainstorm, not in Pending review.
//   bun $AGENT_PLANNER_HOME/apps/cli/ask.ts answer <id> --body-file <path> [--session <id>]   (inherits the ask's trace: no --trace)
//       appends one answer block to the ask (earlier answers are never rewritten; `pending.ts edit --note` changes the ask's own content). Refused when the repo changed since the ask was added (HEAD and a
//       working-tree digest are recorded then; `pending.ts pickup` refuses the same), when its repo is missing, or when a plan.ts or merge.ts write ran under the ask's trace.
//   bun $AGENT_PLANNER_HOME/apps/cli/ask.ts transform <id> --task <new id> --phase <phase> --title "<title>" [--user-msg <id>] [--owner <owner>] [--session <id>]
//       the one way an ask becomes work: the user's Turn into a task button (the card carries the server's request stamp and its user trace line: no --user-msg), or else the user's recorded message (--user-msg <id>: the one that says `turn <ask id> into a task`, read back from the ledger; while their autopilot switch is on, any plain message of theirs that says task: an `ask-transform` autopilot take), checked fail-closed against the transcript of $CLAUDE_CODE_SESSION_ID (as `pending.ts answered`; cooperative, the agent controls its environment), the
//       project's task is created ON THE ASK'S TRACE with the question, the answers and the resolved comments as its spec, the ask is archived as
//       "transformed -> <task>", and plan.ts and merge.ts work under that trace from then on (a plan with no project gets a plan task).
//   bun $AGENT_PLANNER_HOME/apps/cli/ask.ts close <id> ["<note>"] [--session <id>]   (archived as "answered, no task"; needs an answer or the user's Complete,
//       and no open comment; the same as `close.ts done <id>`)
//   bun $AGENT_PLANNER_HOME/apps/cli/ask.ts ready <id> --user-msg <id> [--session <id>]   (the discussion is settled: open -> ready to task; it transforms nothing by itself.
//       ONLY the user's click (the page's Mark ready) or recorded message allows it: --user-msg <id> names a message of theirs (a chat message, a comment on the card, a terminal prompt) that says `ready <id>` or `mark <id> ready`; one message allows one action on one card; else refused)
//   bun $AGENT_PLANNER_HOME/apps/cli/ask.ts reopen <id> [--session <id>]   (ready to task -> open, still discussed; anyone may: it only makes the card stricter)
//   bun $AGENT_PLANNER_HOME/apps/cli/ask.ts idea <id> --user-msg <id> [--session <id>]   (open -> idea: a wishlist idea, parked, not discussed and never a task; a ready card is reopened first)
//   bun $AGENT_PLANNER_HOME/apps/cli/ask.ts open <id> --user-msg <id> [--session <id>]   (idea -> open: discussed again)
//       idea and open need the user's words as ready does. Every gated action (idea, open, ready, transform, delete) is allowed by the user's own typed words, cited by message id (--user-msg <id>):
//       the exact phrase (`mark <id> idea`, `ready <id>`, `turn <id> into a task`, `delete <id>`; the SHORT id, the full id without `YYYYMMDD-ask-`, or a `-`-bounded prefix of it that fits one live card, works as well;
//       `mark w1 w2 w3 idea` orders several), or plain typed words that ask for it. Only idea and open let the session pick the cards (reversible); ready, transform and delete in plain words must name
//       the card (delete and transform: the full id or the whole short id; ready: also a short name or the title). A delete that is not clear leaves the Delete requested on the card for the user's Confirm delete click, an
//       unclear transform waits for their Turn into a task button, an unclear ready for Mark ready;
//       an idea card is refused by ready and transform until it is open again. All of these refuse a card that is not a live ask, that is archived, or that waits in pickup; each is a trace line
//       (ask.ready, ask.reopen, ask.idea, ask.open) and a history note on the card.
//   bun $AGENT_PLANNER_HOME/apps/cli/ask.ts delete <id> --user-msg <id> [--session <id>]   (the user's words delete the ask for good: no archive, its comments go with it)
//   bun $AGENT_PLANNER_HOME/apps/cli/ask.ts list   (the live asks with their status: open, ready or idea)
// Scope: --plan <id> | --project <id> | --global, as the other inbox CLIs. While an ask is live, plan.ts (all writes but log and note) and merge.ts refuse under its
// trace (apps/cli/src/ask-guard.ts).

import { delegateRefusal } from '@agent-planner/core/domain/delegate-guard.ts';
import './src/dashboard-flag.ts';
import { activeCommentsPath, activePlanDir, activePlanId, activeProjectId, activeRepoRoot } from './src/plan-arg.ts';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASK_ANSWER_MAX, ASK_IDEA_ACTION, ASK_OPEN_ACTION, ASK_READY_ACTION, ASK_REOPEN_ACTION, askIdeaRefusal, askIsIdeaRefusal, askReadyRefusal, askTransformPhrase, ASK_TRANSFORMED_OUTCOME, answerBlock, askState, questionOf, transformRequestBacked } from '@agent-planner/core/domain/ask.ts';
import { waitingTaskLine } from './src/task-link.ts';
import { userWordsAllow } from '@agent-planner/core/domain/user-words.ts';
import { askBecameAt, askRoots, planWriteOnTrace } from '@agent-planner/core/domain/ask-guard.ts';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { commentsOfItem } from '@agent-planner/core/domain/comment-groups.ts';
import { flagValue } from '@agent-planner/core/domain/cli-args.ts';
import { askCardProblems } from '@agent-planner/core/domain/question-card.ts';
import { appendTraceEvent, parseCaller, readTraceEvents, resolveParent, waitingPickupTraces } from '@agent-planner/core/domain/trace.ts';
import { changelogRecord, outcomeOf } from '@agent-planner/core/storage/comments-core.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { projectOf } from '@agent-planner/core/storage/membership.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { GLOBAL_ID } from '@agent-planner/core/storage/plans.ts';
import type { LocatedItem } from '@agent-planner/core/types/review-items.ts';
import { askRepoFolder, baselineProblem, currentBaseline } from '@agent-planner/core/integrations/ask-baseline.ts';
import { askTransformTaken, autopilotOnForScope, recordAskTransformTake } from './src/addons/installed.ts';
import { CliError, finishItem, loadComments } from './src/comment-close.ts';
import { requireCaller } from './src/cli-caller.ts';
import { citedMessageIds, ledgerRuntime, otherAsks } from './src/user-msg.ts';
import { copyEmbedded, embedLocalImages } from '@agent-planner/core/storage/attachments.ts';
import { deleteAskCard } from '@agent-planner/core/storage/ask-delete.ts';
import { takenReason } from '@agent-planner/core/domain/autopilot-wait.ts';

const planDir = activePlanDir;
const planId = activePlanId;
const store = createPendingStore({ root: planDir, useDb: false });
const [command, ...rawArgs] = process.argv.slice(2);
const caller = parseCaller(rawArgs);
const args = caller.args;
const flag = (name: string): string | undefined => flagValue(args, name);
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const USAGE = 'usage: ask.ts add "<question>" (--body-file <path> | --body "<markdown>") --trace new [--from <trace> | --root] | answer <id> --body-file <path> | transform <id> --task <new id> --phase <phase> --title "<title>" [--user-msg <id>] | ready <id> --user-msg <id> | reopen <id> | idea <id> --user-msg <id> | open <id> --user-msg <id> | delete <id> --user-msg <id> | close <id> ["<note>"] | list';

function usage(message: string): never {
	throw new CliError(message, 2);
}

/** The live ask an id names (pending or picked up), or a refusal that says what it is instead. */
function liveAskOf(id: string | undefined): LocatedItem {
	if (!id) return usage(USAGE);
	const item = store.readItem(id);
	if (!item) throw new CliError(`no item "${id}" (ask.ts list)`);
	if (item.kind !== 'ask') throw new CliError(`${item.id} is a ${item.kind}, not an ask: ask.ts works on Brainstorm asks only`);
	if (item.status === 'done') throw new CliError(`${item.id} is already archived${item.outcome ? ` (${item.outcome})` : ''}`);
	return item;
}

function readBody(): string | undefined {
	const file = flag('--body-file');
	return file ? readFileSync(file, 'utf8') : flag('--body');
}

function runAdd(): void {
	const [title] = args;
	const body = readBody();
	if (!title || !body) usage(USAGE);
	const problems = askCardProblems(body ?? '');
	if (problems.length) {
		usage(`an ask must explain itself, so the user can read it from the page without this conversation:\n${problems.map((problem) => `  - ${problem}`).join('\n')}\nThe shape:\n  ## Question  one question, in plain words\n  ## Context   what you looked at and why you ask now\n(no Options or Recommendation: an ask is discussed, not decided). Nothing was written.`);
	}
	// A new ask starts its own trace; while items wait in pickup, the choice of continuing one or starting apart is explicit, as for pending.ts add.
	const waiting = waitingPickupTraces(planDir);
	const waitingList = waiting.map((item) => `  - ${item.trace}  (${item.id}: ${item.title})`).join('\n');
	if (caller.trace !== undefined && caller.trace !== 'new') usage(`an ask starts a new trace: use --trace new${waiting.length ? ' --from <trace> | --root' : ''}`);
	if (waiting.length > 0 && caller.from === undefined && !caller.root) usage(`item(s) are in pickup: say whether this ask follows that work (--trace new --from <trace>) or not (--trace new --root):\n${waitingList}`);
	let parent: string;
	try {
		parent = resolveParent({ from: caller.from, root: caller.root, pickup: waiting });
	} catch (err) {
		return usage(errorMessage(err));
	}
	const { session, trace } = requireCaller(caller, undefined);
	// Local images in the body are checked now, before the card exists, and copied into attachments/<id>/ once it does (as pending.ts add).
	const embedded = embedLocalImages({ body: body ?? '', baseDir: flag('--body-file') ? path.dirname(path.resolve(flag('--body-file') ?? '')) : process.cwd(), folder: path.join(planDir, 'attachments', '_new') });
	if (!embedded.ok) usage(`${embedded.error}\nNothing was written.`);
	const id = store.addItem({ kind: 'ask', title, body: embedded.body, trace, session, from: parent });
	copyEmbedded({ folder: path.join(planDir, 'attachments', id), copies: embedded.copies });
	store.recordAsk(id, { baseline: currentBaseline(askRepoFolder({ base: dataDir(), scope: planId, fallback: activeRepoRoot }), dataDir()) });
	appendTraceEvent(planDir, { trace, plan: planId, actor: 'agent', session, action: 'item.add', target: `pending:${id}`, detail: `ask: ${title}`, ...(parent ? { from: parent } : {}) });
	console.log(`added ask ${id}  (trace ${trace})${embedded.copies.length ? `  ${embedded.copies.length} image(s) embedded` : ''}  it waits in Brainstorm; to answer it read only: pending.ts pickup ${id}, then ask.ts answer ${id} --body-file <path>`);
}

function runAnswer(): void {
	const item = liveAskOf(args[0]);
	const file = flag('--body-file');
	if (!file) usage('usage: ask.ts answer <id> --body-file <path> [--session <id>]   (inherits the trace of the ask: no --trace)');
	const text = readFileSync(file ?? '', 'utf8').trim();
	if (!text) usage('the answer is empty');
	if (text.length > ASK_ANSWER_MAX) usage(`the answer is longer than ${ASK_ANSWER_MAX} characters: shorten it, or put the long part in a doc (docs.ts add) and link it`);
	const { session, trace } = requireCaller(caller, item.trace || undefined, item.id);
	const baseline = baselineProblem({ recorded: item.askBaseline, now: currentBaseline(askRepoFolder({ base: dataDir(), scope: planId, repo: item.repo, fallback: activeRepoRoot }), dataDir()) });
	if (baseline) throw new CliError(`${item.id}: ${baseline.replace('<id>', item.id)}`);
	const roots = askRoots(dataDir(), planId, planDir);
	const written = planWriteOnTrace(roots, item.trace, askBecameAt(roots, item));
	if (written) throw new CliError(`${item.id}: a plan write ran under this ask's trace (${written}): an ask is answered read only. Turn it into a task with ask.ts transform instead`);
	const number = (item.answers ?? 0) + 1;
	const result = store.appendAskAnswer(item.id, answerBlock({ number, at: new Date().toISOString(), session, text }));
	if (!result.ok) throw new CliError(result.error);
	appendTraceEvent(planDir, { trace, plan: planId, actor: 'agent', session, action: 'ask.answer', target: `pending:${item.id}`, detail: text.replace(/\s+/g, ' ').slice(0, 190) });
	console.log(`answered ${item.id}  (answer ${result.answers}, trace ${trace})  it stays in Brainstorm; a new comment from the user gets a new answer, nothing is edited`);
}

/** The ledger scope of this command: the ask's project, else the project of its plan, else the plan itself. */
const ledgerScope = (): string => activeProjectId || projectOf(dataDir(), planId) || planId;

/** What a command tells the session to do when the user's words do not allow an action: their typed words are enough when they ask for it and (for ready, transform, delete) name the card; else the card's buttons are the way. */
function wordsFix(item: LocatedItem, action: 'ready' | 'transform' | 'idea' | 'open' | 'delete'): string {
	const verb = { idea: 'mark cards idea', open: 'open cards', ready: 'mark cards ready', transform: 'turn a card into a task', delete: 'delete a card' }[action];
	const sure = action === 'transform' || action === 'delete' ? `the user's typed words that ${verb} and name ${item.id} (its full id or its whole short id), or ` : `the user's own typed words that ask to ${verb}, or `;
	const confirm = action === 'delete' ? '; if their words do not name the card clearly the Delete requested now waits on the card for the user\'s Confirm delete click' : action === 'transform' ? '; if their words do not name the card clearly, the user\'s Turn into a task button on the card is the way' : action === 'ready' ? '; if their words do not name the card, the user\'s Mark ready button is the way' : '; if you are not sure which cards they meant, ask the user in chat first';
	return `needs ${sure}the exact phrase (\`${action === 'transform' ? askTransformPhrase(item.id) : action === 'ready' ? `ready ${shortOf(item.id)}` : action === 'delete' ? `delete ${shortOf(item.id)}` : `mark ${shortOf(item.id)} ${action}`}\`, the short id or the full id; \`mark w1 w2 ${action === 'ready' || action === 'open' || action === 'idea' ? action : 'idea'}\` orders several cards), typed in the chat, as a comment on the card, or in this session; pass the id of their message with --user-msg <id>${confirm}`;
}
const shortOf = (id: string): string => id.replace(/^\d{8}-ask-/, '');

/**
 * Whether a recorded message of the user's, cited with --user-msg (or the deprecated --user-said), orders `action` on the ask (packages/core/src/domain/user-words.ts): the exact phrase
 * or, since the user's rule of 2026-12-09, their plain typed words (idea and open: the session picked the cards; ready, transform, delete: the words name the card).
 * -> the message, or throws the refusal with what is missing. `claim` false only checks: the claim is made later, once the other checks of the command passed.
 */
function userMessageOrders(item: LocatedItem, action: 'ready' | 'transform' | 'idea' | 'open' | 'delete', { claim, loose = false, plain = true }: { claim: boolean; loose?: boolean; plain?: boolean }): { text: string; id: string; via: string; claim: () => void } {
	const cited = citedMessageIds({ msg: flag('--user-msg'), said: flag('--user-said') }, ledgerScope());
	const fix = wordsFix(item, action);
	if ('error' in cited && action === 'transform' && !flag('--user-msg') && !flag('--user-said')) {
		throw new CliError(`ask ${item.id} is open: it becomes a task only once the user marks it ready (they press Mark ready, or say so) or turns it into a task: the user presses Turn into a task on the ask's card or page, or types words that ask for the task (in the chat, as a comment on the card, or in this session) and you pass the id of their message with --user-msg <id>`, 2);
	}
	// Nothing cited is a usage error (2); a message cited that does not allow it is a refusal (1).
	if ('error' in cited) throw new CliError(`${cited.error}\n${action} ${fix}`, flag('--user-msg') !== undefined || flag('--user-said') !== undefined ? 1 : 2);
	const request = (msgId: string, rest: { dryRun?: boolean }) => ({ runtime: ledgerRuntime(planDir), scope: ledgerScope(), action, cardId: item.id, msgId, after: item.edited > item.created ? item.edited : item.created, otherIds: otherAsks(store, item), commentDoc: `pending:${item.id}`, looseTransform: loose, plain, title: item.title, ...rest });
	let reason = '';
	for (const msgId of cited.ids) {
		const result = userWordsAllow(request(msgId, { dryRun: true }));
		if (!result.ok) {
			reason = result.reason;
			continue;
		}
		const claimIt = (): void => {
			const claimed = userWordsAllow(request(msgId, {}));
			if (!claimed.ok) throw new CliError(`${claimed.reason}\n${action} ${fix}`, 1);
		};
		if (claim) claimIt();
		return { text: result.message.text.replace(/\s+/g, ' ').trim(), id: msgId, via: result.via ?? 'phrase', claim: claimIt };
	}
	throw new CliError(`${reason}\n${action} ${fix}`, 1);
}

/** The words recorded for the user's Turn into a task button when the server stamped it on the card and wrote its user trace line, or null (the typed phrase is then the way). */
function clickedWords(item: LocatedItem): string | null {
	// A click counts only while the ask still waits in pickup and the stamp is newer than the card's last becoming an ask (a withdrawn click is cleared by the store; this is the second guard).
	if (!item.askTransformRequested || item.status !== 'pickup') return null;
	if (item.becameAskAt && Date.parse(item.askTransformRequested) < Date.parse(item.becameAskAt)) return null;
	const events = askRoots(dataDir(), planId, planDir).flatMap((root) => readTraceEvents(root, { limit: 10000 }));
	return transformRequestBacked(item, events) ? `pressed Turn into a task on the page at ${item.askTransformRequested}` : null;
}

/** The spec the new task starts from: the question, every answer and the closed comments, so the work needs nothing but the task. */
function transformSpec(item: LocatedItem, title: string): string {
	const answersAt = item.body.search(/^## Answer 1 \(/m);
	const answers = answersAt === -1 ? '' : item.body.slice(answersAt).trim();
	const closed = commentsOfItem(loadComments(activeCommentsPath), item).filter((comment) => comment.status !== 'open');
	const comments = closed.map((comment) => `- ${comment.id} (${new Date(comment.at).toISOString().slice(0, 10)}): ${comment.text.replace(/\s+/g, ' ')}\n  ${outcomeOf(comment)}${comment.resolution ? `: ${comment.resolution.replace(/\s+/g, ' ')}` : ''}`).join('\n');
	return `# ${title}\n\nTurned into a task from the ask \`${item.id}\` (${item.title}), trace ${item.trace}, by the user's words.\n\n## Question\n\n${questionOf(item.body)}\n\n## Answers\n\n${answers || 'No answer was given before the user asked for the task.'}\n\n## Resolved comments\n\n${comments || 'None.'}\n`;
}

function runTransform(): void {
	// Whatever unlocks it (the button, Mark ready, their words, autopilot) is the user's approval.
	const delegated = delegateRefusal('turns an ask into a task');
	if (delegated) throw new CliError(delegated);
	const item = liveAskOf(args[0]);
	if (item.askStatus === 'idea') throw new CliError(askIsIdeaRefusal(item.id));
	const task = flag('--task');
	const phase = flag('--phase');
	const title = flag('--title')?.replace(/\s+/g, ' ').trim();
	if (!task || !phase || !title) usage('usage: ask.ts transform <id> --task <new id> --phase <phase> --title "<title>" [--user-msg <id>] [--owner <owner>] [--session <id>]   (inherits the ask\'s trace: no --trace)');
	if (!TASK_ID_RE.test(task ?? '')) usage(`--task ${task}: a task id is letters, digits, . _ - (at most 40 characters)`);
	if (planId === GLOBAL_ID) throw new CliError('an ask in the global folder has no project or plan to hold a task: ask it on a plan or a project page');
	if (item.askStatus === 'delete-requested') throw new CliError(`${item.id} has a delete requested: it cannot become a task until the user keeps it (Keep on the card)`);
	const open = commentsOfItem(loadComments(activeCommentsPath), item).filter((comment) => comment.status === 'open');
	if (open.length) throw new CliError(`${open.length} comment${open.length === 1 ? ' is' : 's are'} still open on ${item.id}: ${open.map((comment) => comment.id).join(', ')}\nAnswer each first: close.ts resolve|reject|followup <comment id> ...`);
	const { session, trace } = requireCaller(caller, item.trace || undefined, item.id);
	const clicked = clickedWords(item);
	// With the user's autopilot switch on, their plain words count and the transform is an autopilot take (undone by Move back to review); the button and the phrase work as ever.
	// An ask autopilot already turned into a task once (the user then moved it back) is theirs again: only the button or the exact phrase transform it.
	const cites = flag('--user-msg') !== undefined || flag('--user-said') !== undefined;
	const byAutopilot = clicked === null && !(item.askStatus === 'ready' && !cites) && autopilotOnForScope(dataDir(), planId) && !askTransformTaken(dataDir(), planId, item.id);
	// An open ask becomes a task only on the user's direct request (their click or their own words); a ready one (the discussion is settled) needs neither.
	const readyAsk = item.askStatus === 'ready';
	const ordered = clicked === null && !(readyAsk && !cites) ? userMessageOrders(item, 'transform', { claim: false, loose: byAutopilot, plain: !askTransformTaken(dataDir(), planId, item.id) }) : null;
	const words = clicked ?? ordered?.text ?? `ready to task (marked ${item.askStatusBy ?? 'by a session'} at ${item.askStatusAt ?? 'an earlier time'})`;
	// The task goes to the project of the ask (or of its plan); a plan with no project holds it itself.
	const project = activeProjectId || projectOf(dataDir(), planId);
	const scope = project ? ['--project', project] : ['--plan', planId];
	const folder = mkdtempSync(path.join(os.tmpdir(), 'ask-transform-'));
	const specFile = path.join(folder, `${task}.md`);
	writeFileSync(specFile, transformSpec(item, title));
	// Fail closed: the take is written before the task, and when it cannot be written nothing is created and the ask stays as it is.
	if (byAutopilot && !recordAskTransformTake({ dataBase: dataDir(), planId, taskPlan: project || planId, item: item.id, task, words, now: new Date() })) {
		rmSync(folder, { recursive: true, force: true });
		throw new CliError('autopilot could not record this transform (the switch turned off, or the ask already has a take): no task was created. Ask the user to press Turn into a task, or to type the phrase.', 1);
	}
	// The user's message is used up here, once everything that could refuse has passed (a second run at once cannot have it).
	ordered?.claim();
	// The marker lifts the read-only rule for this ask's trace before the task is written; it is removed again when the task could not be made.
	if (!store.recordAsk(item.id, { transform: task })) throw new CliError(`${item.id} is no longer a live ask`);
	const cliDir = path.dirname(fileURLToPath(import.meta.url));
	const owner = flag('--owner');
	const ids = ['--trace', trace, '--session', session];
	const fail = (message: string): never => {
		store.recordAsk(item.id, { transform: null });
		rmSync(folder, { recursive: true, force: true });
		throw new CliError(`${message}\nThe ask is unchanged and still read only.`, 1);
	};
	// A plan task takes its spec as a file; a project's task has none, so the same text is a project doc the task's note names. The task is made
	// first and the doc written after it, without --force: an existing doc of that name is never overwritten.
	const docName = `ask-${task}.md`;
	const spec = project ? ['--note', `Question, answers and resolved comments of the ask ${item.id}: project doc ${docName}`] : ['--spec', specFile];
	const created = spawnSync(process.execPath, [path.join(cliDir, 'plan.ts'), ...scope, 'task', 'add', '--id', task, '--phase', phase, '--title', title, ...spec, ...(owner ? ['--owner', owner] : []), ...ids], { encoding: 'utf8', env: process.env });
	if (created.status !== 0) {
		rmSync(folder, { recursive: true, force: true });
		fail(created.stderr.trim() || created.stdout.trim() || 'plan.ts task add failed');
	}
	let docProblem = '';
	if (project) {
		const doc = spawnSync(process.execPath, [path.join(cliDir, 'docs.ts'), ...scope, 'add', '--body-file', specFile, '--title', `Ask ${item.id}: ${title}`, '--name', docName, '--kind', 'decision', ...ids], { encoding: 'utf8', env: process.env });
		if (doc.status !== 0) docProblem = doc.stderr.trim() || doc.stdout.trim() || 'docs.ts add failed';
	}
	rmSync(folder, { recursive: true, force: true });
	// An autopilot take is archived with outcome `autopilot`, so Move back to review (the user's undo) is offered and reopens the take.
	const taken = byAutopilot;
	const archived = taken ? store.archiveAsk(item.id, { outcome: 'autopilot', reason: takenReason(`turned into task ${task}`) }) : store.archiveAsk(item.id, { outcome: ASK_TRANSFORMED_OUTCOME, reason: task ?? '' });
	if (!archived.ok) throw new CliError(`the task ${task} was created, but ${item.id} could not be archived: ${archived.error}`);
	appendTraceEvent(planDir, taken
		? { trace, plan: planId, actor: 'agent', session, action: 'item.autopilot', target: `pending:${item.id}`, detail: `taken by autopilot: ask ${item.id} -> ${project ? `project ${project}` : `plan ${planId}`} task ${task} (kind ask-transform): the user said "${words}"`.slice(0, 190) }
		: { trace, plan: planId, actor: 'agent', session, action: 'ask.transform', target: `pending:${item.id}`, detail: `-> ${project ? `project ${project}` : `plan ${planId}`} task ${task}: the user said "${words}"`.slice(0, 190) });
	console.log(`transformed ${item.id} into task ${task} on ${project ? `project ${project}` : `plan ${planId}`}  (trace ${trace}, the ask's own)  the user said: "${words}"`);
	if (docProblem) console.log(`warning: the task ${task} was created, but its doc ${docName} was not written (${docProblem}): write the ask's question and answers into a doc yourself with docs.ts add`);
	console.log(`plan.ts and merge.ts work under trace ${trace} from now on: ${cliCommand('plan', project ? `project:${project}` : planId)} start ${task} --trace ${trace}`);
}

/** ready <id> | reopen <id> | idea <id> | open <id>: the card's status. A live ask waiting in Pending review only; each change is a trace line and a note in the card's history. */
const STATUS_WORDS = {
	ready: { label: 'ready to task', note: 'Marked ready to task on your words: the discussion is settled.', action: ASK_READY_ACTION },
	open: { label: 'open', note: 'Reopened: still being discussed.', action: ASK_REOPEN_ACTION },
	idea: { label: 'idea', note: 'Marked idea on your words: parked, not discussed and never a task until it is opened.', action: ASK_IDEA_ACTION },
	opened: { label: 'open', note: 'Opened from idea on your words: discussed again.', action: ASK_OPEN_ACTION },
} as const;

function runStatus(status: 'open' | 'ready' | 'idea', command: 'ready' | 'reopen' | 'idea' | 'open' = status === 'open' ? 'reopen' : status): void {
	const item = liveAskOf(args[0]);
	const { session, trace } = requireCaller(caller, item.trace || undefined, item.id);
	// `reopen` is for a ready card (anyone may); an idea card leaves idea only through `open`, on the user's words.
	if (command === 'reopen' && item.askStatus === 'idea') throw new CliError(askIdeaRefusal(item.id, 'open'));
	if (command === 'ready' && item.askStatus === 'idea') throw new CliError(askIsIdeaRefusal(item.id));
	if (status === 'idea' && item.askStatus === 'ready') throw new CliError(`${item.id} is ready to task: reopen it first (ask.ts reopen ${item.id}), then move it to idea`);
	if (item.status === 'pickup' && status !== 'open') throw new CliError(`${item.id}: this ask is in pickup: its status is not changed there`);
	const leavingIdea = command === 'open' && item.askStatus === 'idea';
	if (item.askStatus === 'delete-requested') throw new CliError(`${item.id} has a delete requested: it cannot change status until the user keeps it (Keep on the card)`);
	let said = '';
	const ordered = (action: 'ready' | 'idea' | 'open', refusal: string): void => {
		try {
			const words = userMessageOrders(item, action, { claim: true });
			said = ` Your words (${words.id}, ${words.via}): "${words.text.slice(0, 240)}"`;
		} catch (err) {
			throw new CliError(`${refusal}\n${errorMessage(err)}`, err instanceof CliError && err.code === 2 ? 2 : 1);
		}
	};
	if (status === 'ready' && item.askStatus !== 'ready') ordered('ready', askReadyRefusal(item.id));
	if (status === 'idea' && item.askStatus !== 'idea') ordered('idea', askIdeaRefusal(item.id, 'idea'));
	if (leavingIdea) ordered('open', askIdeaRefusal(item.id, 'open'));
	const result = store.setAskStatus(item.id, { status, by: status === 'open' && !leavingIdea ? 'main' : 'user', userWords: status === 'idea' || leavingIdea });
	if (!result.ok) throw new CliError(`${item.id}: ${result.error}`);
	const words = STATUS_WORDS[leavingIdea ? 'opened' : status];
	if (!result.changed) {
		console.log(`${item.id} is already ${words.label}`);
		return;
	}
	appendFileSync(activeCommentsPath, `${JSON.stringify(changelogRecord({ item: item.id, trace: item.trace, session, at: new Date().toISOString(), parts: [words.label], note: `${words.note}${said}` }))}\n`);
	appendTraceEvent(planDir, { trace, plan: planId, actor: 'agent', session, action: words.action, target: `pending:${item.id}`, detail: `${words.note}${said}`.slice(0, 190) });
	console.log(`${item.id} is now ${words.label}  (trace ${trace}); it becomes a task only through ask.ts transform`);
}

/** delete <id>: the user's words (the typed phrase, or plain words that name the card) delete an ask for good; nothing is archived. Words that do not allow it leave the Delete requested on the card. */
function runDelete(): void {
	const item = liveAskOf(args[0]);
	const { session, trace } = requireCaller(caller, item.trace || undefined, item.id);
	if (item.status === 'pickup') throw new CliError(`${item.id}: this ask is in pickup: finish or release it first`);
	let words: ReturnType<typeof userMessageOrders>;
	try {
		words = userMessageOrders(item, 'delete', { claim: true });
	} catch (err) {
		const requested = store.requestAskDelete(item.id, 'delete asked by the main session without words of the user that name the card');
		if (requested.ok) appendTraceEvent(planDir, { trace, plan: planId, actor: 'agent', session, action: 'item.delete-requested', target: `pending:${item.id}`, detail: `"${item.title}": the user's words did not allow the delete` });
		throw new CliError(`${errorMessage(err)}\nNot deleted: ${requested.ok ? 'the Delete requested now waits on the card for the user\'s Confirm delete click (or Keep)' : requested.error}`, err instanceof CliError ? err.code : 1);
	}
	const removed = deleteAskCard({ store, root: planDir, commentsPath: activeCommentsPath, id: item.id });
	if (!removed.ok) throw new CliError(`${removed.error} (the user's message was claimed for this delete and cannot be used again: ask them to say it again)`);
	appendTraceEvent(planDir, { trace, plan: planId, actor: 'agent', session, action: 'item.delete', target: `pending:${item.id}`, detail: `"${item.title}": on the user's words (${words.id}, ${words.via}): "${words.text.slice(0, 80)}"`.slice(0, 190) });
	console.log(`deleted ${item.id} and ${removed.comments} comment(s)  (nothing is archived; the user's words allowed it: ${words.via})`);
	printWaitingTask(item, trace);
}

// An ask that ends can leave a task waiting-user on it (its note names the ask): say which task and the plan.ts command that moves it.
function printWaitingTask(item: { id: string; task: string; improves?: readonly string[] }, trace: string): void {
	const waiting = waitingTaskLine({ item, planDir, planId, trace });
	if (waiting) console.log(waiting);
}

function runClose(): void {
	const result = finishItem({ itemId: args[0], note: args[1] ?? '', commentsPath: activeCommentsPath, planDir, planId, caller, requireCaller });
	console.log(`closed ${result.item.id}: ${result.report}  (trace ${result.trace})`);
	printWaitingTask(result.item, result.trace);
}

function runList(): void {
	const asks = store.scan().filter((item) => item.kind === 'ask' && item.status !== 'done');
	if (asks.length === 0) console.log('No asks in Brainstorm.');
	for (const item of asks) console.log(`[${askState(item)}] ${item.id}  ${item.title}${item.answers ? `  answers ${item.answers}` : ''}${item.askBaseline ? '  picked up' : ''}  ${item.status === 'pickup' ? 'in pickup  ' : ''}trace ${item.trace}`);
}

try {
	if (command === 'add') runAdd();
	else if (command === 'answer') runAnswer();
	else if (command === 'transform') runTransform();
	else if (command === 'ready') runStatus('ready');
	else if (command === 'reopen') runStatus('open', 'reopen');
	else if (command === 'idea') runStatus('idea');
	else if (command === 'open') runStatus('open', 'open');
	else if (command === 'close') runClose();
	else if (command === 'delete') runDelete();
	else if (command === 'list') runList();
	else usage(USAGE);
} catch (err) {
	if (err instanceof CliError) {
		console.error(err.message);
		process.exitCode = err.code;
	} else {
		console.error(errorMessage(err));
		process.exitCode = 1;
	}
} finally {
	store.close();
}
