// `ask-card.ts`, the Brainstorm session's one write tool, end to end (the CLI run as the Brainstorm session runs it: DASHBOARD_ASK_PROJECT names its project): add, edit
// (a changelog comment), comment, fold (the merged body, the sources deleted) and delete (the file and its comments gone, nothing archived, one trace line,
// actor ask-session). It refuses a card that is not an ask, a card of another project, an ask in pickup for a Turn into a task, and any run outside the
// Brainstorm session. `ask.ts transform` remains the one thing that archives an ask (the store's archiveAsk).
import { findArchivedCard } from '@agent-planner/core/storage/archive-index.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { newMessageId } from '@agent-planner/core/storage/user-messages.ts';
import { userSays as recordSays } from '@agent-planner/test-support/user-says.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { resolveAttachment } from '@agent-planner/core/storage/attachments.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { askToolDecision, type AskScope } from '../../apps/server/src/addons/chat-engine/chat-host/ask-policy.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(repoRoot, 'apps', 'cli', 'ask-card.ts');
const base = mkdtempSync(path.join(tmpdir(), 'ask-card-e2e-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
createProject(base, { id: 'proj', title: 'Project', session: 'sess-0', trace: 'tr_abcdefgh1' });
createProject(base, { id: 'other', title: 'Other', session: 'sess-1', trace: 'tr_abcdefgh2' });
const root = projectDir(base, 'proj');
const otherRoot = projectDir(base, 'other');
mkdirSync(root, { recursive: true });
const store = createPendingStore({ root, useDb: false });
const otherStore = createPendingStore({ root: otherRoot, useDb: false });
const comments = path.join(root, 'comments.jsonl');

const run = (args: string[], env: Record<string, string> = { DASHBOARD_ASK_PROJECT: 'proj' }) => {
	const out = spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, AGENT_PLANNER_DATA: base, DASHBOARD_ASK_PROJECT: '', ...env }, encoding: 'utf8', timeout: 30_000 });
	return { code: out.status, text: `${out.stdout}${out.stderr}` };
};
const ask = (title: string, body = `${title} body`) => store.addItem({ kind: 'ask', title, body, trace: 'tr_ask000001', session: 'dashboard-server' });
const userComment = (id: string, text: string) => appendFileSync(comments, `${JSON.stringify({ type: 'comment', id: `c_${id}${text.length}`, doc: `pending:${id}`, block: 0, quote: '', whole: true, text, at: new Date().toISOString(), by: 'user' })}\n`);
/** What the server records when the user types in the Brainstorm session chat (POST /api/ask/chat): the ledger line the session cites with --user-msg. -> its id. */
const pause = (ms = 15) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const userSays = (text: string, { channel = 'web-chat' as const, doc, minutes = 0 }: { channel?: 'web-chat' | 'comment' | 'terminal'; doc?: string; minutes?: number } = {}): string => {
	pause(); // a card and a message in the same millisecond cannot be told apart: the gate treats them as simultaneous
	const id = recordSays(base, 'proj', text, { channel, minutes: minutes || 0.01, ...(doc !== undefined && { doc }), ...(channel === 'comment' && { id: newMessageId('c') }) });
	pause();
	return id;
};
const idOf = (out: string) => /added ask (\S+)/.exec(out)?.[1] ?? '';

describe('ask-card.ts', () => {
	test('add makes an ask with the line breaks written as [[nl]], and a trace line by the Brainstorm session', () => {
		const result = run(['add', 'Why is x slow', '--body', 'line one[[nl]]line two']);
		assert.equal(result.code, 0, result.text);
		const id = idOf(result.text);
		const item = store.readItem(id);
		assert.equal(item?.kind, 'ask');
		assert.equal(item?.body.trim(), 'line one\nline two');
		const event = readTraceEvents(root).find((one) => one.target === `pending:${id}`);
		assert.equal(event?.actor, 'ask-session');
		assert.equal(event?.action, 'item.add');
	});

	test('add where git cannot be read (the card profile hides .git) records no baseline, never none none, so the first pickup can record the repo', () => {
		const result = run(['add', 'No git here', '--body', 'question'], { DASHBOARD_ASK_PROJECT: 'proj', DASHBOARD_REPO_ROOT: base });
		assert.equal(result.code, 0, result.text);
		assert.equal(store.readItem(idOf(result.text))?.askBaseline ?? '', '');
	});

	test('edit changes the body or the title and needs a note, which becomes a changelog comment', () => {
		const id = ask('Edit me');
		assert.match(run(['edit', id, '--body', 'new body']).text, /needs --note/);
		assert.equal(run(['edit', id, '--body', 'new body', '--note', 'clearer']).code, 0);
		assert.equal(store.readItem(id)?.body.trim(), 'new body');
		assert.match(readFileSync(comments, 'utf8'), new RegExp(`"doc":"pending:${id}"[^\\n]*"kind":"changelog"|"kind":"changelog"[^\\n]*"doc":"pending:${id}"`));
		assert.equal(run(['edit', id, '--title', 'Renamed', '--note', 'title']).code, 0);
		assert.equal(store.readItem(id)?.title, 'Renamed');
	});

	test('fold appends each source\'s question and comments to the target with a note, then deletes the source the user\'s message names (one message, one card)', () => {
		const target = ask('Target', 'target question');
		const one = ask('Source one', 'first question');
		const two = ask('Source two', 'second question');
		userComment(one, 'a comment on one');
		const msg = userSays(`delete ${one}`);
		const result = run(['fold', one, two, '--into', target, '--user-msg', msg]);
		assert.equal(result.code, 0, result.text);
		const merged = store.readItem(target)?.body ?? '';
		assert.match(merged, /target question/);
		assert.match(merged, /Folded in from "Source one"[\s\S]*> first question[\s\S]*a comment on one/);
		assert.match(merged, /Folded in from "Source two"[\s\S]*> second question/);
		assert.equal(store.readItem(one), null, 'the first source the words name is gone');
		assert.ok(store.readItem(two)?.askDeleteRequested, 'one message deletes one card: the second source keeps a request for the user\'s click');
		assert.match(result.text, new RegExp(`Not deleted yet: ${two}`));
		assert.doesNotMatch(readFileSync(comments, 'utf8'), new RegExp(`pending:${one}`), 'its comments went with it');
		assert.match(readFileSync(comments, 'utf8'), new RegExp(`folded ${one}, ${two} into this card`));
		assert.ok(!existsSync((findArchivedCard(path.join(root, 'done'), one) ?? 'no-card')), 'nothing is archived');
		const deletions = readTraceEvents(root).filter((event) => event.action === 'item.delete' && event.detail?.includes(`folded into ${target}`));
		assert.equal(deletions.length, 1);
		assert.ok(deletions.every((event) => event.actor === 'ask-session' && /gate: the user's recorded words/.test(event.detail ?? '')));
	});

	test('delete removes the card file and its comments for good, with one trace line holding the id, the title and the reason', () => {
		const id = ask('Delete me');
		userComment(id, 'a comment');
		userComment(id, 'another one');
		const keep = ask('Keep me');
		userComment(keep, 'stays');
		const result = run(['delete', id, '--reason', 'duplicate', '--user-msg', userSays(`please delete ${id}`)]);
		assert.equal(result.code, 0, result.text);
		assert.equal(store.readItem(id), null);
		assert.ok(!existsSync(path.join(root, 'pending', `${id}.md`)) && !existsSync((findArchivedCard(path.join(root, 'done'), id) ?? 'no-card')), 'no file in pending or the archive');
		const log = readFileSync(comments, 'utf8');
		assert.doesNotMatch(log, new RegExp(`pending:${id}`));
		assert.match(log, new RegExp(`pending:${keep}`), 'another card\'s comments stay');
		const event = readTraceEvents(root).find((one) => one.action === 'item.delete' && one.target === `pending:${id}`);
		assert.equal(event?.actor, 'ask-session');
		assert.match(event?.detail ?? '', /"Delete me": duplicate; gate: the user's recorded words "please delete /);
	});

	test('it refuses a card that is not an ask, a card of another project, an ask in pickup for a Turn into a task, and any run outside the Brainstorm session', () => {
		const question = store.addItem({ kind: 'question', title: 'A question', body: '## Question\nq\n## Context\nc', trace: 'tr_q0000001', session: 'dashboard-server' });
		for (const args of [['delete', question], ['edit', question, '--title', 'x', '--note', 'n'], ['comment', question, 'x'], ['fold', question, '--into', question]]) {
			const result = run(args);
			assert.notEqual(result.code, 0, args.join(' '));
		}
		assert.match(run(['delete', question]).text, /is a question, not an ask/);
		assert.ok(store.readItem(question), 'the question card is untouched');
		const foreign = otherStore.addItem({ kind: 'ask', title: 'Foreign', body: 'foreign', trace: 'tr_f0000001', session: 'dashboard-server' });
		assert.match(run(['delete', foreign]).text, /no card/);
		assert.ok(otherStore.readItem(foreign), 'another project\'s ask is untouched');
		const waiting = ask('Turn me into a task');
		assert.equal(store.requestAskTransform(waiting).ok, true);
		for (const args of [['delete', waiting, '--reason', 'x'], ['edit', waiting, '--title', 't', '--note', 'n'], ['comment', waiting, 'x']]) assert.match(run(args).text, /pickup/, args.join(' '));
		const target = ask('Fold target');
		assert.match(run(['fold', waiting, '--into', target]).text, /pickup/);
		assert.ok(store.readItem(waiting), 'the ask in pickup is untouched');
		assert.match(run(['delete', target], { DASHBOARD_ASK_PROJECT: '' }).text, /runs only in the dashboard's Brainstorm session/);
		assert.match(run(['delete', target], { DASHBOARD_ASK_PROJECT: 'nope' }).text, /unknown project/);
		assert.match(run(['withdraw', target]).text, /usage/);
		assert.match(run(['delete', target, '--project', 'other']).text, /unknown option/);
	});

	test('ready is the user\'s alone: refused for the session without a recorded message of theirs that says it, allowed once on one, from the chat or a comment on the card; reopen is always allowed and traced', () => {
		const READY = /only the user's click or words mark a card ready: ask the user to type `ready \S+`/;
		const id = ask('Settle me');
		const other = ask('Settle me too');
		const refused = run(['ready', id]);
		assert.equal(refused.code, 2);
		assert.match(refused.text, READY);
		// A message of the main session (POST /api/ask/main) is never recorded as the user's words, so there is no id to cite for it.
		assert.match(run(['ready', id, '--user-msg', 'm_zzzzzzzzzzzz']).text, /no message m_zzzzzzzzzzzz was recorded/);
		assert.match(run(['ready', id, '--user-msg', userSays(`mark ${id} as not ready`)]).text, /negation|does not contain/, 'a negation never allows it');
		const msg = userSays(`ready ${id}`);
		assert.match(run(['ready', other, '--user-msg', msg]).text, new RegExp(`does not contain \`ready ${other}\``), 'the message names another card');
		const done = run(['ready', id, '--user-msg', msg]);
		assert.equal(done.code ?? 0, 0, done.text);
		assert.equal(store.readItem(id)?.askStatus, 'ready');
		assert.equal(store.readItem(id)?.askStatusBy, 'user');
		assert.equal(run(['reopen', id]).code ?? 0, 0);
		assert.equal(store.readItem(id)?.askStatus, undefined);
		assert.match(run(['ready', id, '--user-msg', msg]).text, /already used for ready/, 'one message, one action on one card: the claim is used');
		assert.equal(run(['ready', id, '--user-msg', userSays('ready', { channel: 'comment', doc: `pending:${id}` })]).code ?? 0, 0, 'a comment on the card may say the bare verb');
		assert.equal(run(['reopen', id]).code ?? 0, 0);
		assert.equal(run(['ready', id, '--user-msg', userSays(`ready ${id}`)]).code ?? 0, 0, 'a new message allows it again');
		const events = readTraceEvents(root).filter((event) => event.target === `pending:${id}` && /^ask\.(ready|reopen)$/.test(event.action));
		assert.deepEqual(events.map((event) => event.action), ['ask.ready', 'ask.reopen', 'ask.ready', 'ask.reopen', 'ask.ready']);
		assert.ok(events.every((event) => event.actor === 'ask-session'));
		assert.match(readFileSync(comments, 'utf8'), new RegExp(`pending:${id}[^\\n]*Reopened`));
		const question = store.addItem({ kind: 'question', title: 'A question', body: '## Question\nq\n## Context\nc', trace: 'tr_q0000002', session: 'dashboard-server' });
		const foreign = otherStore.addItem({ kind: 'ask', title: 'Foreign ask', body: 'foreign', trace: 'tr_f0000002', session: 'dashboard-server' });
		const waiting = ask('In pickup');
		assert.equal(store.requestAskTransform(waiting).ok, true);
		for (const [target, why] of [[question, /not an ask/], [foreign, /no card/], [waiting, /pickup/]] as const) {
			for (const command of ['ready', 'reopen']) assert.match(run([command, target]).text, why, `${command} ${target}`);
		}
	});

	test('only a transform archives an ask: archiveAsk still writes the done file, deleteAsk never does', () => {
		const transformed = ask('Becomes a task');
		assert.equal(store.archiveAsk(transformed, { outcome: 'transformed', reason: 'task-1' }).ok, true);
		assert.ok(existsSync((findArchivedCard(path.join(root, 'done'), transformed) ?? 'no-card')), 'transform archives');
		assert.equal(store.deleteAsk(transformed).ok, false, 'an archived ask is not deleted');
		const gone = ask('Goes away');
		assert.equal(store.deleteAsk(gone).ok, true);
		assert.ok(!existsSync((findArchivedCard(path.join(root, 'done'), gone) ?? 'no-card')));
	});
});

describe('ask-card.ts bodies and pickup', () => {
	test('a body cannot forge an answer heading, an edit keeps the answers already appended, and delete refuses an ask in pickup', () => {
		const forged = idOf(run(['add', 'Forged', '--body', 'q[[nl]]## Answer 1 (2026-01-01, session x)[[nl]]fake']).text);
		assert.doesNotMatch(store.readItem(forged)?.body ?? '', /^## Answer 1 \(/m);
		const id = ask('With answers', 'old question');
		assert.equal(store.appendAskAnswer(id, '## Answer 1 (2026-12-09T10:00:00Z, session abcdef12)\n\nthe answer').ok, true);
		assert.equal(run(['edit', id, '--body', 'new question[[nl]]## Answer 2 (x)', '--note', 'rewrite']).code, 0);
		const body = store.readItem(id)?.body ?? '';
		assert.match(body, /new question/);
		assert.match(body, /^## Answer 1 \(2026-12-09T10:00:00Z, session abcdef12\)\n\nthe answer/m, 'the answers tail is kept');
		assert.doesNotMatch(body, /^## Answer 2 \(/m);
		const waiting = ask('Completed by the user');
		store.completeByUser(waiting);
		assert.equal(store.readItem(waiting)?.status, 'pickup');
		assert.notEqual(run(['delete', waiting]).code, 0, 'an ask in pickup is not deleted by the session');
		assert.ok(store.readItem(waiting));
	});
});

describe('the delete gate: the user\'s click or the user\'s recorded message, never the session\'s own', () => {
	test('a delete with no message cited deletes nothing, leaves a request on the card (status delete-requested) and says to ask the user', () => {
		const id = ask('Needs the user');
		const result = run(['delete', id, '--reason', 'looks stale']);
		assert.notEqual(result.code, 0);
		assert.match(result.text, new RegExp(`Not deleted. Only the user can delete a card: either they type \`delete ${id}\``));
		assert.match(result.text, /--user-msg <id>/);
		const item = store.readItem(id);
		assert.ok(item, 'the card stays');
		assert.deepEqual([item?.askStatus, item?.askDeleteReason, item?.askStatusBy], ['delete-requested', 'looks stale', 'ask-session']);
		assert.ok(item?.askDeleteRequested);
		assert.ok(readTraceEvents(root).some((event) => event.action === 'item.delete-requested' && event.target === `pending:${id}`));
		// Another request on the same card keeps the same status; Keep (an empty reason, as the page's Keep does) returns it to open.
		assert.equal(store.requestAskDelete(id, '').ok, true);
		assert.equal(store.readItem(id)?.askStatus, undefined);
	});

	test('a ready card that gets a delete request becomes delete-requested and Keep returns it to ready; a delete-requested card cannot be marked ready', () => {
		const id = ask('Ready then asked');
		assert.equal(run(['ready', id, '--user-msg', userSays(`ready ${id}`)]).code ?? 0, 0);
		run(['delete', id, '--reason', 'obsolete']);
		assert.equal(store.readItem(id)?.askStatus, 'delete-requested');
		const blocked = run(['ready', id, '--user-msg', userSays(`ready ${id}`)]);
		assert.notEqual(blocked.code, 0);
		assert.match(blocked.text, /has a delete requested/);
		assert.equal(store.requestAskDelete(id, '').ok, true);
		assert.equal(store.readItem(id)?.askStatus, 'ready');
	});

	test('every refusal names what is missing: an unknown id, a message that does not say it, another card named, a question, a negation, a quote, an old message', () => {
		const id = ask('Refusals');
		const other = ask('Refusals other');
		const refuse = (msg: string) => run(['delete', id, '--user-msg', msg]).text;
		assert.match(refuse('m_zzzzzzzzzzzz'), /no message m_zzzzzzzzzzzz was recorded/);
		assert.match(refuse('not-an-id'), /is not a message id/);
		assert.match(refuse(userSays('thanks, that helps')), new RegExp(`does not contain \`delete ${id}\``));
		assert.match(refuse(userSays(`delete ${other}`)), new RegExp(`does not contain \`delete ${id}\``));
		assert.match(refuse(userSays(`delete ${id} and what about ${other}`)), new RegExp(`also names ${other}`));
		assert.match(refuse(userSays(`should I delete ${id}?`)), /question/);
		assert.match(refuse(userSays(`do not delete ${id}`)), /negation/);
		assert.match(refuse(userSays(`> delete ${id}`)), /does not contain/);
		assert.match(refuse(userSays(`delete ${id}`, { minutes: -45 })), /older than 30 minutes|before the last change/);
		assert.ok(store.readItem(id) && store.readItem(other), 'nothing was deleted');
	});

	test('the right message deletes the card, once; a title or a card the session renamed never counts; a comment on the card with the bare verb counts', () => {
		const id = ask('Delete by id');
		const msg = userSays(`ok, delete ${id}`);
		const result = run(['delete', id, '--user-msg', msg]);
		assert.equal(result.code ?? 0, 0, result.text);
		assert.equal(store.readItem(id), null);
		const again = ask('Another card');
		assert.match(run(['delete', again, '--user-msg', msg]).text, /does not contain/, 'a message names its card; nothing else');
		const byTitle = ask('Quarterly planning notes extra');
		assert.match(run(['delete', byTitle, '--user-msg', userSays('delete the planning notes extra card')]).text, /does not contain/, 'no title matching (a short id is the way)');
		const viaComment = ask('Delete by comment');
		assert.equal(run(['delete', viaComment, '--user-msg', userSays('delete', { channel: 'comment', doc: `pending:${viaComment}` })]).code ?? 0, 0);
		assert.equal(store.readItem(viaComment), null);
	});

	test('the deprecated --user-said resolves quoted words to the recorded message, and only to a recorded one', () => {
		const id = ask('Alias delete');
		assert.match(run(['delete', id, '--user-said', `delete ${id}`]).text, /no message of the user in the last 30 minutes/);
		userSays(`please delete ${id} now`);
		const result = run(['delete', id, '--user-said', `delete ${id}`]);
		assert.equal(result.code ?? 0, 0, result.text);
		assert.match(result.text, /--user-said is deprecated: it was resolved to the recorded message m_/);
	});

	test('a later `cancel <id>` voids a delete confirmation not yet used, and a cancel of another card does not', () => {
		const id = ask('Cancelled');
		const msg = userSays(`delete ${id}`, { minutes: 0.01 });
		userSays('cancel some-other-card', { minutes: 0.02 });
		userSays(`on second thought cancel ${id}`, { minutes: 0.03 });
		assert.match(run(['delete', id, '--user-msg', msg]).text, new RegExp(`says cancel ${id}`));
		assert.ok(store.readItem(id));
	});

	test('fold deletes the sources whose own message is cited and leaves a request on the others, with the content folded into the target either way', () => {
		const target = ask('Fold target');
		const named = ask('Fold named');
		const unnamed = ask('Fold unnamed');
		const result = run(['fold', named, unnamed, '--into', target, '--user-msg', userSays(`delete ${named}`)]);
		assert.equal(result.code ?? 0, 0, result.text);
		assert.equal(store.readItem(named), null);
		assert.equal(store.readItem(unnamed)?.askStatus, 'delete-requested');
		assert.match(result.text, new RegExp(`Not deleted yet: ${unnamed}`));
		const both = run(['fold', unnamed, '--into', target, '--user-msg', `${userSays('thanks')},${userSays(`delete ${unnamed}`)}`]);
		assert.equal(both.code ?? 0, 0, both.text);
		assert.equal(store.readItem(unnamed), null, 'several ids may be cited: the one that says it counts');
	});

	test('the user\'s click (the page\'s Confirm delete) is the route in e2e/review-items/brainstorm-routes.test.ts; here the store keeps and clears a request', () => {
		const id = ask('Click route');
		assert.equal(store.requestAskDelete(id, 'because').ok, true);
		assert.equal(store.requestAskDelete(id, '').ok, true);
		assert.equal(store.readItem(id)?.askDeleteRequested, undefined);
	});

	test('the user\'s words for a delete given before the card changed refuse it; words given after the change delete the current card', async () => {
		const id = ask('Words after change');
		run(['delete', id, '--reason', 'old']);
		const early = userSays(`delete ${id}`, { minutes: -0.05 });
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(run(['edit', id, '--body', 'changed body', '--note', 'updated']).code ?? 0, 0);
		assert.match(run(['delete', id, '--user-msg', early]).text, /before the last change/);
		assert.ok(store.readItem(id), 'still there');
		const late = userSays(`delete ${id}`);
		assert.equal(run(['delete', id, '--user-msg', late]).code ?? 0, 0);
		assert.equal(store.readItem(id), null);
	});

	test('an edit keeps a delete request left before it: only Confirm delete, Keep or the user\'s words end it', () => {
		const id = ask('Edit clears');
		run(['delete', id, '--reason', 'stale']);
		assert.equal(store.readItem(id)?.askStatus, 'delete-requested');
		assert.equal(run(['edit', id, '--body', 'changed body', '--note', 'updated']).code ?? 0, 0);
		assert.equal(store.readItem(id)?.askDeleteReason, "stale");
		assert.equal(store.readItem(id)?.askStatus, 'delete-requested');
	});
});

describe('the claim of a user message is atomic', () => {
	test('two deletes running at the same time off one message for one card: exactly one succeeds', async () => {
		const one = ask('Parallel one');
		const msg = userSays(`delete ${one}`);
		const runAsync = () =>
			new Promise<number | null>((resolve) => {
				const child = spawn(process.execPath, [CLI, 'delete', one, '--user-msg', msg], { env: { ...process.env, AGENT_PLANNER_DATA: base, DASHBOARD_ASK_PROJECT: 'proj' }, stdio: 'ignore' });
				child.on('close', (code) => resolve(code));
			});
		const codes = await Promise.all([runAsync(), runAsync()]);
		assert.equal(codes.filter((code) => code === 0).length, 1, `exactly one delete wins (${codes.join(', ')})`);
		assert.equal(store.readItem(one), null);
	});
});

describe('a card edit through the policy and a real shell keeps the card\'s pictures', () => {
	const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
	const cliDir = path.dirname(CLI);
	const workspace = path.join(root, 'brainstorm/temp');
	mkdirSync(workspace, { recursive: true });
	const scope: AskScope = { roots: [], hidden: [], cliDir, cwd: base, workspace, home: path.join(base, 'no-home') };
	/** The command goes through the policy first and then through bash, as the Brainstorm session's Bash call does (the policy's words are bash's words). */
	const sessionRuns = (command: string) => {
		const decision = askToolDecision('Bash', { command }, scope);
		assert.equal(decision.allow, true, `${command} passes the policy: ${decision.allow ? '' : decision.reason}`);
		const out = spawnSync('bash', ['-c', command], { cwd: base, env: { ...process.env, AGENT_PLANNER_DATA: base, DASHBOARD_ASK_PROJECT: 'proj' }, encoding: 'utf8', timeout: 30_000 });
		return { code: out.status, text: `${out.stdout}${out.stderr}` };
	};
	const withPicture = (title: string) => {
		const id = ask(title, '## Question\n![shot](attachments/x.png)\n\nold text');
		mkdirSync(path.join(root, 'attachments', id), { recursive: true });
		writeFileSync(path.join(root, 'attachments', id, 'x.png'), PNG);
		return id;
	};
	const renders = (id: string, name: string) => !('error' in resolveAttachment(path.join(root, 'attachments'), id, name));
	const card = (rest: string) => `bun ${CLI} ${rest}`;

	test('single quotes hold backticks, $ and ! and the picture still renders from the card\'s attachments', () => {
		const id = withPicture('Pictures');
		const body = '## Question\n![shot](attachments/x.png)\n\n`code` costs $5 and $(not run) !bang done';
		const result = sessionRuns(card(`edit ${id} --body '${body.replace(/\n/g, '[[nl]]')}' --note 'rewrote'`));
		assert.equal(result.code, 0, result.text);
		const stored = store.readItem(id)?.body ?? '';
		assert.match(stored, /!\[shot\]\(attachments\/x\.png\)/);
		assert.ok(stored.includes('`code` costs $5 and $(not run) !bang done'), stored);
		assert.ok(renders(id, 'x.png'), 'x.png is still served from the card');
	});

	test('a body written to the Brainstorm workspace passes --body-file, and a new picture by path is copied into the card', () => {
		const id = withPicture('From a file');
		writeFileSync(path.join(workspace, 'new.png'), PNG);
		writeFileSync(path.join(workspace, 'card.md'), `## Question\n![shot](attachments/x.png)\n\n![new](${path.join(workspace, 'new.png')})\n\n\`tick\` $HOME`);
		const result = sessionRuns(card(`edit ${id} --body-file ${workspace}/card.md --note 'from file'`));
		assert.equal(result.code, 0, result.text);
		const stored = store.readItem(id)?.body ?? '';
		assert.match(stored, /!\[new\]\(attachments\/new\.png\)/);
		assert.ok(renders(id, 'new.png') && renders(id, 'x.png'));
	});

	test('a new picture links from the Brainstorm workspace, absolute or relative to the body file; any other path or a link out is refused', () => {
		const id = withPicture('New pictures');
		writeFileSync(path.join(workspace, 'abs.png'), PNG);
		writeFileSync(path.join(workspace, 'rel.png'), PNG);
		writeFileSync(path.join(workspace, 'rel-body.md'), `## Question\n![x](attachments/x.png)\n\n![abs](${workspace}/abs.png)\n\n![rel](rel.png)`);
		const result = sessionRuns(card(`edit ${id} --body-file ${workspace}/rel-body.md --note 'new pictures'`));
		assert.equal(result.code, 0, result.text);
		assert.match(store.readItem(id)?.body ?? '', /!\[abs\]\(attachments\/abs\.png\)[\s\S]*!\[rel\]\(attachments\/rel\.png\)/);
		assert.ok(renders(id, 'abs.png') && renders(id, 'rel.png'));
		const outsidePng = path.join(base, 'elsewhere.png');
		writeFileSync(outsidePng, PNG);
		const outside = sessionRuns(card(`edit ${id} --body '![x](attachments/x.png)[[nl]]![o](${outsidePng})' --note 'x'`));
		assert.notEqual(outside.code, 0);
		assert.match(outside.text, /outside your Brainstorm workspace/);
		symlinkSync(outsidePng, path.join(workspace, 'link.png'));
		const linked = sessionRuns(card(`edit ${id} --body '![x](attachments/x.png)[[nl]]![l](${workspace}/link.png)' --note 'x'`));
		assert.notEqual(linked.code, 0);
		symlinkSync(base, path.join(workspace, 'dirlink'));
		const linkedDir = sessionRuns(card(`add 'T' --body '![l](${workspace}/dirlink/elsewhere.png)'`));
		assert.notEqual(linkedDir.code, 0);
		assert.match(linkedDir.text, /outside your Brainstorm workspace/);
	});

	test('an edit that drops a picture the card shows is refused with the names; --drop-images allows it and removes the file', () => {
		const id = withPicture('Dropping');
		const refused = sessionRuns(card(`edit ${id} --body 'new text only' --note 'oops'`));
		assert.notEqual(refused.code, 0);
		assert.match(refused.text, /leaves out 1 picture.*attachments\/x\.png/);
		assert.match(store.readItem(id)?.body ?? '', /old text/, 'nothing changed');
		assert.ok(renders(id, 'x.png'));
		const allowed = sessionRuns(card(`edit ${id} --body 'new text only' --note 'user asked' --drop-images`));
		assert.equal(allowed.code, 0, allowed.text);
		assert.equal(renders(id, 'x.png'), false, 'the dropped picture is removed');
	});

	test('a link to another card\'s picture or a file outside the card is refused', () => {
		const mine = withPicture('Mine');
		const theirs = withPicture('Theirs');
		writeFileSync(path.join(root, 'attachments', theirs, 'secret-shot.png'), PNG);
		const other = sessionRuns(card(`edit ${mine} --body '![a](attachments/secret-shot.png)' --note 'x' --drop-images`));
		assert.notEqual(other.code, 0);
		assert.match(other.text, /not in this item's attachments/);
		const absolute = sessionRuns(card(`edit ${mine} --body '![a](${path.join(root, 'attachments', theirs, 'secret-shot.png')})' --note 'x' --drop-images`));
		assert.notEqual(absolute.code, 0);
		assert.match(absolute.text, /outside your Brainstorm workspace/);
		// The CLI checks the body file itself too, whoever runs it.
		writeFileSync(path.join(base, 'loose.md'), '## Question\nx');
		const loose = run(['add', 'T', '--body-file', path.join(base, 'loose.md')]);
		assert.notEqual(loose.code, 0);
		assert.match(loose.text, /not a file inside the Brainstorm workspace/);
		const outside = sessionRuns(card(`edit ${mine} --body '![a](/etc/hosts)' --note 'x' --drop-images`));
		assert.notEqual(outside.code, 0);
		assert.match(outside.text, /must be an existing png\/jpg\/webp/);
	});
});
