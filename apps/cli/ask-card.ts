// The Brainstorm session's one write tool (the user's choice, 2026-12-09: "allow Brainstorm session have full right on the ask card"): it makes, edits, comments on, folds
// and deletes Brainstorm ASK cards of its own project, and nothing else (specs/addons/chat-engine.md, "The Brainstorm session"). The dashboard starts the Brainstorm session
// with DASHBOARD_ASK_PROJECT=<project id>, which is the only project this works on; run by anyone else without it, it stops.
//   bun $AGENT_PLANNER_HOME/apps/cli/ask-card.ts add "<title>" (--body "<text>" | --body-file <path>)
//   bun $AGENT_PLANNER_HOME/apps/cli/ask-card.ts edit <id> (--body "<text>" | --body-file <path> | --title "<title>") --note "<what changed>" [--drop-images]
//   bun $AGENT_PLANNER_HOME/apps/cli/ask-card.ts comment <id> "<text>"
//   bun $AGENT_PLANNER_HOME/apps/cli/ask-card.ts fold <from id>... --into <id> [--user-msg <id>[,<id>]]   (each source is deleted only on the user's message that says `delete <source id>`)
//   bun $AGENT_PLANNER_HOME/apps/cli/ask-card.ts ready <id> --user-msg <id> | reopen <id>   (the card's status: ready to task on the user's message `ready <id>`, back to open; it transforms nothing)
//   bun $AGENT_PLANNER_HOME/apps/cli/ask-card.ts delete <id> [--user-msg <id>] [--reason "<why>"]   (only on the user's recorded message that says `delete <id>`, else a request for their click: see `gate`)
// `--user-msg` is the id of a message of the user's the dashboard recorded (a Brainstorm chat message: the line `[your message id m_...]` that comes with it; a comment on the card: its c_ id);
// the gate reads the message back from the ledger (packages/core/src/domain/user-words.ts); `--user-said` is the deprecated spelling that resolves quoted words to such a message.
// A body line `![caption](<path of a png, jpg or webp in the Brainstorm workspace, or relative to the --body-file>)` copies that picture into the card (any other path is refused); `![caption](attachments/<name>)` must name a picture the card already has
// (never another card's or a file outside). An edit replaces the question part of the body, so one that leaves out a picture the card shows is refused, naming
// them, unless `--drop-images` says so (then the dropped pictures are removed from the card).
// A text may write a line break as [[nl]] (the Brainstorm session's command line holds no newline). Limits, each refused before anything is written: a card that
// is not kind `ask`; a card outside the project (only its own store is opened); a card that is not waiting in Pending review (an ask in pickup, where a Turn into
// a task request waits, is never touched); no plan.ts, no merge, no other kind, no message to any session. `delete` removes the card and its comments for
// good (only `ask.ts transform` archives an ask), and `fold` appends each source's question and comments to the target (an edit with a changelog note), then
// deletes the sources. Every write leaves one trace line, actor `ask-session`, with the id, the title and the reason.

import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ASK_LIVE_MAX, ASK_QUESTION_MAX, ASK_READY_ACTION, ASK_REOPEN_ACTION, askIsIdeaRefusal, askReadyRefusalStrict, askTitle, frameReply, questionOf } from '@agent-planner/core/domain/ask.ts';
import { flagValue } from '@agent-planner/core/domain/cli-args.ts';
import { commentsOfItem } from '@agent-planner/core/domain/comment-groups.ts';
import { userWordsAllow } from '@agent-planner/core/domain/user-words.ts';
import { citedMessageIds, ledgerRuntime, otherAsks } from './src/user-msg.ts';
import { appendTraceEvent, newTraceId } from '@agent-planner/core/domain/trace.ts';
import { askRepoFolder, currentBaseline, isFingerprint } from '@agent-planner/core/integrations/ask-baseline.ts';
import { changelogRecord, foldComments } from '@agent-planner/core/storage/comments-core.ts';
import { deleteAskCard } from '@agent-planner/core/storage/ask-delete.ts';
import { ensureBrainstormWorkspace, insideBrainstormWorkspace } from '@agent-planner/core/storage/brainstorm-workspace.ts';
import { copyEmbedded, droppedImages, embedLocalImages, pruneUnreferenced } from '@agent-planner/core/storage/attachments.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { brainstormWorkspace, dataDir, projectDir, projectScope } from '@agent-planner/core/storage/locations.ts';
import { projectExists } from '@agent-planner/core/storage/membership.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { homeRepo } from '@agent-planner/core/storage/project-repos.ts';
import { PLAN_ID_RE } from '@agent-planner/core/storage/plans.ts';
import { ITEM_MAX_BYTES } from '@agent-planner/core/storage/pending-core.ts';
import type { LocatedItem } from '@agent-planner/core/types/review-items.ts';

const USAGE = 'usage: ask-card.ts add "<title>" (--body "<text>" | --body-file <path>) | edit <id> (--body "<text>" | --body-file <path> | --title "<title>") --note "<what changed>" [--drop-images] | comment <id> "<text>" | fold <from id>... --into <id> | ready <id> | reopen <id> | delete <id> [--reason "<why>"]';
const TEXT_MAX = 20000;
const NOTE_MAX = 300;

class Refusal extends Error {}


const [command = '', ...args] = process.argv.slice(2);
const flag = (name: string): string | undefined => flagValue(args, name);
const FLAGS_WITH_VALUE = ['--body', '--body-file', '--title', '--note', '--reason', '--into', '--user-msg', '--user-said'];

/** The positional words: everything that is neither a flag nor a flag's value. */
function positionals(): string[] {
	const words: string[] = [];
	for (let at = 0; at < args.length; at++) {
		const word = args[at] ?? '';
		if (FLAGS_WITH_VALUE.includes(word)) at++;
		else if (word === '--drop-images') continue;
		else if (word.startsWith('--')) throw new Refusal(`unknown option ${word}\n${USAGE}`);
		else words.push(word);
	}
	return words;
}

const text = (value: string | undefined): string => (value ?? '').replace(/\[\[nl\]\]/g, '\n').trim();
const oneLine = (value: string | undefined, max = NOTE_MAX): string => (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const projectId = process.env.DASHBOARD_ASK_PROJECT ?? '';
const session = (process.env.CLAUDE_CODE_SESSION_ID ?? '').slice(0, 64) || 'ask-session';

function open(): { base: string; root: string; commentsPath: string; scope: string; store: ReturnType<typeof createPendingStore> } {
	if (!PLAN_ID_RE.test(projectId)) throw new Refusal('ask-card.ts runs only in the dashboard\'s Brainstorm session (DASHBOARD_ASK_PROJECT names its project)');
	const base = dataDir();
	if (!projectExists(base, projectId)) throw new Refusal(`unknown project "${projectId}"`);
	const root = projectDir(base, projectId);
	ensureBrainstormWorkspace(base, projectId);
	return { base, root, commentsPath: path.join(root, 'comments.jsonl'), scope: projectScope(projectId), store: createPendingStore({ root, useDb: false }) };
}

/** The ask an id names in the project's own Pending review, or the reason it is refused (not an ask, not waiting there, or no such card). */
function waitingAsk(store: ReturnType<typeof open>['store'], id: string | undefined, orPickup = false): LocatedItem {
	if (!id) throw new Refusal(USAGE);
	const item = store.readItem(id);
	if (!item) throw new Refusal(`no card "${id}" in this project`);
	if (item.kind !== 'ask') throw new Refusal(`${item.id} is a ${item.kind}, not an ask: ask-card.ts works on Brainstorm asks only`);
	if (item.status !== 'pending' && !(orPickup && item.status === 'pickup' && !item.askTransformRequested)) throw new Refusal(`${item.id} is ${item.status === 'done' ? 'archived' : `in ${item.status}`}: only an ask waiting in Pending review can be changed here (an ask in pickup waits for a Turn into a task)`);
	return item;
}

function readBody(): string {
	const file = flag('--body-file');
	if (file) requireWorkspaceFile(file);
	return file ? readFileSync(file, 'utf8').trim() : text(flag('--body'));
}

/** The Brainstorm session's own check, whoever runs this: a body file is read only when its real path is a regular file inside the session's Brainstorm workspace. */
function requireWorkspaceFile(file: string): void {
	const workspace = brainstormWorkspace(dataDir(), projectId);
	if (!insideBrainstormWorkspace(file, workspace)) throw new Refusal(`--body-file ${file} is not a file inside the Brainstorm workspace ${workspace} (no link on the way): write the body there first`);
}

/** A body's picture lines, checked now and copied once the card is written: a new local picture is copied in, an `attachments/<name>` line must be one the card already has. */
function embedPictures(body: string, folder: string): ReturnType<typeof embedLocalImages> & { ok: true } {
	const file = flag('--body-file');
	const embedded = embedLocalImages({ body, baseDir: file ? path.dirname(path.resolve(file)) : process.cwd(), folder });
	if (!embedded.ok) throw new Refusal(embedded.error);
	// A new picture comes only from the session's Brainstorm workspace (its real path, so no link leads out): any other path is refused, whatever it is.
	const workspace = brainstormWorkspace(dataDir(), projectId);
	for (const copy of embedded.copies) {
		if (!insideBrainstormWorkspace(copy.from, workspace)) throw new Refusal(`the picture ${copy.from} is outside your Brainstorm workspace ${workspace}: copy it there (Read, then Write) or screenshot into it, then link that file`);
	}
	return embedded;
}

const trace = (root: string, item: { trace: string }, action: string, target: string, detail: string): void => {
	appendTraceEvent(root, { trace: item.trace || newTraceId(), plan: projectScope(projectId), actor: 'ask-session', session, action, target, detail: detail.slice(0, 190) });
};

function runAdd(): void {
	const { base, root, scope, store } = open();
	const [title] = positionals();
	const body = readBody();
	if (!title || !body) throw new Refusal(USAGE);
	if (body.length > ASK_QUESTION_MAX * 5) throw new Refusal(`the body is longer than ${ASK_QUESTION_MAX * 5} characters`);
	if (store.scan().filter((item) => item.kind === 'ask' && item.status !== 'done').length >= ASK_LIVE_MAX) throw new Refusal(`too many open asks (${ASK_LIVE_MAX}): delete some first`);
	const newTrace = newTraceId();
	const pictures = embedPictures(body, path.join(root, 'attachments', '_new'));
	// A body cannot forge an answer heading (frameReply), as no reply can.
	const id = store.addItem({ kind: 'ask', title: askTitle(title) || oneLine(title, 100), body: frameReply(pictures.body), trace: newTrace, session });
	copyEmbedded({ folder: path.join(root, 'attachments', id), copies: pictures.copies });
	// Under the card profile git cannot read `.git` (specs/addons/chat-engine.md, "The Brainstorm workspace"), so the state read here is often `none none`: a card then records no baseline and its first `pending.ts pickup` records the repo as it is.
	const baseline = currentBaseline(askRepoFolder({ base, scope, fallback: homeRepo() }), base);
	if (isFingerprint(baseline)) store.recordAsk(id, { baseline });
	trace(root, { trace: newTrace }, 'item.add', `pending:${id}`, `ask: ${oneLine(title, 100)}`);
	console.log(`added ask ${id}  deep link: #review/${id}`);
}

function runEdit(): void {
	const { root, commentsPath, store } = open();
	const item = waitingAsk(store, positionals()[0]);
	const note = oneLine(flag('--note'));
	if (!note) throw new Refusal(`an edit needs --note "<what changed and why>" (it becomes a changelog comment on the ask)\n${USAGE}`);
	const title = flag('--title') === undefined ? undefined : oneLine(flag('--title'), 100);
	const body = flag('--body') === undefined && flag('--body-file') === undefined ? undefined : readBody();
	if (title === undefined && body === undefined) throw new Refusal(USAGE);
	if (title === '' || body === '') throw new Refusal('the title and the body cannot be empty');
	// The answers already appended stay as they are: a new body replaces only the question part, framed so it cannot forge an answer heading.
	const answersAt = item.body.search(/^## Answer 1 \(/m);
	const folder = path.join(root, 'attachments', item.id);
	const pictures = body === undefined ? null : embedPictures(body, folder);
	const dropImages = args.includes('--drop-images');
	const dropped = pictures ? droppedImages(answersAt === -1 ? item.body : item.body.slice(0, answersAt), pictures.body) : [];
	if (dropped.length > 0 && !dropImages) throw new Refusal(`this edit leaves out ${dropped.length} picture(s) the card shows: ${dropped.map((name) => `![..](attachments/${name})`).join(', ')}. An edit replaces the whole question part, so keep those lines in the new body (read the card first), or pass --drop-images only when the user asked to remove them`);
	const tail = answersAt === -1 ? '' : item.body.slice(answersAt).replace(/\s+$/, '');
	const edited = store.editPending(item.id, { title, body: pictures === null ? undefined : `${frameReply(pictures.body)}${tail ? `\n\n${tail}` : ''}` });
	if (!edited.ok) throw new Refusal(edited.error);
	if (pictures) {
		copyEmbedded({ folder, copies: pictures.copies });
		if (dropImages) pruneUnreferenced({ folder, referenced: pictures.referenced });
	}
	const parts = [title !== undefined ? `title "${item.title}" -> "${title}"` : '', body !== undefined ? 'body changed' : '', pictures?.copies.length ? `+${pictures.copies.length} picture(s)` : '', dropped.length ? `-${dropped.length} picture(s)` : ''].filter(Boolean);
	appendFileSync(commentsPath, `${JSON.stringify(changelogRecord({ item: item.id, trace: item.trace, session, at: edited.edited, parts, note }))}\n`);
	trace(root, item, 'item.edit', `pending:${item.id}`, `${parts.join(', ')}: ${note}`);
	console.log(`edited ${item.id}`);
}

function runStatus(status: 'open' | 'ready'): void {
	const { root, commentsPath, store } = open();
	const item = waitingAsk(store, positionals()[0]);
	// Ready is the user's alone (their click, or their recorded message `ready <id>`, claimed once); reopen only makes the card stricter, so anyone may.
	if (status === 'ready' && item.askStatus === 'idea') throw new Refusal(askIsIdeaRefusal(item.id));
	if (status === 'ready' && item.askStatus === 'delete-requested') throw new Refusal(`${item.id} has a delete requested: it cannot be marked ready until the user keeps it (Keep on the card)`);
	if (status === 'ready' && item.askStatus !== 'ready') {
		const allowed = allowedBy(store, item, 'ready', root);
		if (!allowed.ok) throw new Refusal(`${askReadyRefusalStrict(item.id)} (${allowed.reason})`);
	}
	const result = store.setAskStatus(item.id, { status, by: status === 'ready' ? 'user' : 'ask-session' });
	if (!result.ok) throw new Refusal(`${item.id}: ${result.error}`);
	const label = status === 'ready' ? 'ready to task' : 'open';
	if (!result.changed) {
		console.log(`${item.id} is already ${label}`);
		return;
	}
	const note = status === 'ready' ? "Marked ready to task on the user's words: the discussion is settled." : 'Reopened: still being discussed.';
	appendFileSync(commentsPath, `${JSON.stringify(changelogRecord({ item: item.id, trace: item.trace, session, at: new Date().toISOString(), parts: [label], note }))}\n`);
	trace(root, item, status === 'ready' ? ASK_READY_ACTION : ASK_REOPEN_ACTION, `pending:${item.id}`, note);
	console.log(`${item.id} is now ${label}; it becomes a task only by the user's Turn into a task or their words`);
}

function runComment(): void {
	const { root, commentsPath, store } = open();
	const [id, ...words] = positionals();
	const item = waitingAsk(store, id);
	const note = text(words.join(' '));
	if (!note) throw new Refusal(USAGE);
	// A note, never an open comment: nothing waits on it (a changelog record, born closed).
	appendFileSync(commentsPath, `${JSON.stringify(changelogRecord({ item: item.id, trace: item.trace, session, at: new Date().toISOString(), parts: ['Brainstorm session note'], note: note.slice(0, 1800) }))}\n`);
	trace(root, item, 'item.comment', `pending:${item.id}`, oneLine(note, 120));
	console.log(`commented on ${item.id}`);
}

/** Whether a message of the user's, cited with --user-msg, orders `action` on this card (the gate, packages/core/src/domain/user-words.ts); the message is claimed when it does. */
function allowedBy(store: ReturnType<typeof open>['store'], item: LocatedItem, action: 'delete' | 'ready', root: string): { ok: true; text: string } | { ok: false; reason: string } {
	const cited = citedMessageIds({ msg: flag('--user-msg'), said: flag('--user-said') }, projectId);
	if ('error' in cited) return { ok: false, reason: cited.error };
	let reason = '';
	for (const msgId of cited.ids) {
		const result = userWordsAllow({ runtime: ledgerRuntime(root), scope: projectId, action, cardId: item.id, msgId, after: item.edited > item.created ? item.edited : item.created, otherIds: otherAsks(store, item), commentDoc: `pending:${item.id}` });
		if (result.ok) return { ok: true, text: result.message.text };
		reason = result.reason;
	}
	return { ok: false, reason };
}

let lastRefusal = '';

/**
 * The gate on deleting (the user, 2026-12-09: "gate delete in code, require my click or my words", then "record my words with an id"): the card is deleted only on the
 * user's own recorded message that says `delete <id>` (a chat message or a comment on the card, cited with --user-msg and read back from the ledger, never text the
 * session or a card wrote), else a delete request is left on the card for the user's click (Confirm delete or Keep on the page) and nothing is deleted.
 * -> the words that allowed it, or null with the request recorded.
 */
function gate(store: ReturnType<typeof open>['store'], root: string, item: LocatedItem, reason: string): { text: string } | null {
	const allowed = allowedBy(store, item, 'delete', root);
	if (allowed.ok) return { text: allowed.text };
	lastRefusal = allowed.reason;
	const requested = store.requestAskDelete(item.id, reason);
	if (!requested.ok) throw new Refusal(requested.error);
	trace(root, item, 'item.delete-requested', `pending:${item.id}`, `"${item.title}": ${reason}`);
	return null;
}

const NOT_ALLOWED = (id: string): string => `Not deleted. Only the user can delete a card: either they type \`delete ${id}\` or \`delete <short id>\` (the id without its date and \`ask-\`, all of it, one card only) in this chat (or comment \`delete\` on the card) and you pass the id of that message with --user-msg <id>, or they press Confirm delete on the card, where your request now waits.${lastRefusal ? ` (${lastRefusal})` : ''}`;

function runDelete(): void {
	const { root, commentsPath, store } = open();
	const item = waitingAsk(store, positionals()[0]);
	const reason = oneLine(flag('--reason')) || 'deleted by the Brainstorm session';
	const words = gate(store, root, item, reason);
	if (!words) throw new Refusal(NOT_ALLOWED(item.id));
	const result = deleteAskCard({ store, root, commentsPath, id: item.id });
	if (!result.ok) throw new Refusal(`${result.error} (the user's message was claimed for this delete and cannot be used again: ask them to say it again)`);
	trace(root, item, 'item.delete', `pending:${item.id}`, `"${item.title}": ${reason}; gate: the user's recorded words "${oneLine(words.text, 60)}"`);
	console.log(`deleted ${item.id} and ${result.comments} comment(s)  (nothing is archived; the user's words allowed it)`);
}

function runFold(): void {
	const { root, commentsPath, store } = open();
	const sources = positionals();
	const intoId = flag('--into');
	if (sources.length === 0 || !intoId) throw new Refusal(USAGE);
	if (sources.includes(intoId)) throw new Refusal('a card cannot be folded into itself');
	// Everything is checked before anything is written.
	const target = waitingAsk(store, intoId);
	const cards = [...new Set(sources)].map((id) => waitingAsk(store, id));
	const comments = existsComments(commentsPath);
	let body = target.body.replace(/\s+$/, '');
	const folded: string[] = [];
	for (const card of cards) {
		const quote = (value: string): string => value.split('\n').map((line) => `> ${line}`.replace(/^> ## Answer/, '> \\## Answer')).join('\n');
		const own = commentsOfItem(comments, card).map((comment) => `- ${comment.text.replace(/\s+/g, ' ').trim()}`);
		body += `\n\n---\n\nFolded in from "${card.title}" (${card.id}):\n\n${quote(questionOf(card.body))}${own.length ? `\n\nComments there:\n${own.join('\n')}` : ''}`;
		folded.push(card.id);
	}
	if (Buffer.byteLength(body) > ITEM_MAX_BYTES / 2) throw new Refusal('the merged card would be too large: fold fewer cards');
	const edited = store.editPending(target.id, { body });
	if (!edited.ok) throw new Refusal(edited.error);
	const note = `folded ${folded.join(', ')} into this card`;
	appendFileSync(commentsPath, `${JSON.stringify(changelogRecord({ item: target.id, trace: target.trace, session, at: edited.edited, parts: ['body changed'], note }))}\n`);
	trace(root, target, 'item.edit', `pending:${target.id}`, `body changed: ${note}`);
	// Folding deletes the sources, so the same gate applies to each: those the user's words name are deleted, the others keep a delete request for the user's click.
	const waiting: string[] = [];
	for (const card of cards) {
		const words = gate(store, root, card, `folded into ${target.id}`);
		if (!words) {
			waiting.push(card.id);
			continue;
		}
		const result = deleteAskCard({ store, root, commentsPath, id: card.id });
		if (!result.ok) throw new Refusal(`${card.id} was folded but could not be deleted: ${result.error}`);
		trace(root, card, 'item.delete', `pending:${card.id}`, `"${card.title}": folded into ${target.id}; gate: the user's recorded words "${oneLine(words.text, 60)}"`);
	}
	console.log(`folded ${folded.join(', ')} into ${target.id}${waiting.length ? `. Not deleted yet: ${waiting.join(', ')}. Only the user can delete a card: their request now waits on each (Confirm delete or Keep), or they can type \`delete <id>\` in this chat and you pass their message id with --user-msg.` : ''}`);
}

function existsComments(file: string) {
	try {
		return foldComments(readFileSync(file, 'utf8'));
	} catch {
		return [];
	}
}

try {
	if (command === 'add') runAdd();
	else if (command === 'edit') runEdit();
	else if (command === 'comment') runComment();
	else if (command === 'fold') runFold();
	else if (command === 'delete') runDelete();
	else if (command === 'ready') runStatus('ready');
	else if (command === 'reopen') runStatus('open');
	else throw new Refusal(USAGE);
} catch (err) {
	console.error(err instanceof Refusal ? err.message : errorMessage(err));
	process.exitCode = err instanceof Refusal ? 2 : 1;
}
