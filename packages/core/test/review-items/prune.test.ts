// Prune, the words gate and the resume doc fold (specs/core/data-lifecycle.md, "Prune" and "Docs").
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { ledgerRuntimeOf, userSays } from '@agent-planner/test-support/user-says.ts';
import { claimPruneWords, pruneWordsAllow } from '@agent-planner/core/domain/prune-gate.ts';
import { appendArchiveEntry, readArchiveIndex } from '@agent-planner/core/storage/archive-index.ts';
import { pruneFolder } from '@agent-planner/core/storage/data-prune.ts';
import { migrateLogMonths, rolledLogFiles } from '@agent-planner/core/storage/log-roll.ts';
import { foldResumeDocs } from '@agent-planner/core/storage/resume-fold.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-prune-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let counter = 0;
const NOW = new Date('2026-12-09T12:00:00Z');

/** A folder with archived cards (id, archivedAt as the index should hold it), an attachment folder each, and rolled log months. */
function fixture(entries: [string, string][]): string {
	counter += 1;
	const root = path.join(tmp, `p-${counter}`);
	mkdirSync(path.join(root, 'done'), { recursive: true });
	for (const [id, archivedAt] of entries) {
		const month = /^\d{4}-\d{2}/.test(archivedAt) ? archivedAt.slice(0, 7) : '2026-01';
		mkdirSync(path.join(root, 'done', month), { recursive: true });
		writeFileSync(path.join(root, 'done', month, `${id}.md`), `---\nkind: question\ntitle: ${id}\n---\nbody\n`);
		mkdirSync(path.join(root, 'attachments', id), { recursive: true });
		writeFileSync(path.join(root, 'attachments', id, 'pic.png'), 'x'.repeat(100));
		appendArchiveEntry(path.join(root, 'done'), { id, title: id, kind: 'question', archivedAt, trace: '', task: '', outcome: 'resolved', scope: 'p', month });
	}
	const traceFile = path.join(root, 'trace.jsonl');
	writeFileSync(traceFile, ['2026-04-10', '2026-11-10', '2026-12-08'].map((day) => JSON.stringify({ at: `${day}T00:00:00.000Z`, trace: 'tr_prune000001' })).join('\n') + '\n');
	migrateLogMonths(traceFile, NOW);
	return root;
}

describe('what a prune removes', () => {
	test('a dry run reports count and size and removes nothing; a real run removes cards, their pictures and old log months, and nothing newer', () => {
		const root = fixture([['card-old-one', '2026-05-01T00:00:00.000Z'], ['card-new-one', '2026-11-20T00:00:00.000Z']]);
		const dry = pruneFolder({ root, months: 3, dryRun: true, now: NOW });
		assert.deepEqual([dry.cards.count, dry.attachments.count, dry.attachments.bytes, dry.logs.count, dry.dryRun], [1, 1, 100, 1, true]);
		assert.ok(dry.totalBytes > 100);
		assert.ok(existsSync(path.join(root, 'attachments', 'card-old-one')) && rolledLogFiles(path.join(root, 'trace.jsonl')).length === 2);
		const real = pruneFolder({ root, months: 3, dryRun: false, now: NOW });
		assert.deepEqual([real.cards.count, real.attachments.count, real.logs.count], [1, 1, 1]);
		assert.ok(!existsSync(path.join(root, 'attachments', 'card-old-one')) && existsSync(path.join(root, 'attachments', 'card-new-one')));
		assert.deepEqual(readArchiveIndex(path.join(root, 'done')).map((entry) => entry.id), ['card-new-one']);
		assert.deepEqual(rolledLogFiles(path.join(root, 'trace.jsonl')).map((entry) => entry.month), ['2026-11'], 'April went, November stays; the current file is never touched');
		assert.ok(existsSync(path.join(root, 'trace.jsonl')));
	});

	test('pictures only keeps every card\'s text and the logs', () => {
		const root = fixture([['card-old-one', '2026-05-01T00:00:00.000Z']]);
		const report = pruneFolder({ root, months: 3, picturesOnly: true, dryRun: false, now: NOW });
		assert.deepEqual([report.cards.count, report.attachments.count, report.logs.count], [0, 1, 0]);
		assert.ok(!existsSync(path.join(root, 'attachments', 'card-old-one')));
		assert.equal(readArchiveIndex(path.join(root, 'done')).length, 1);
		assert.ok(existsSync(path.join(root, 'done', '2026-05', 'card-old-one.md')));
		assert.equal(rolledLogFiles(path.join(root, 'trace.jsonl')).length, 2);
	});

	test('fails closed on a time it cannot trust: garbage, another offset that is not before the cutoff, and a future date are never pruned', () => {
		const root = fixture([['card-garbage', 'not a time'], ['card-future', '2027-03-01T00:00:00.000Z'], ['card-offset', '2026-10-01T00:00:00+14:00'], ['card-empty', ''], ['card-loose1', '1'], ['card-loose2', '2020'], ['card-loose3', 'Jan 5'], ['card-old-one', '2026-05-01T00:00:00.000Z']]);
		const report = pruneFolder({ root, months: 3, dryRun: false, now: NOW });
		assert.deepEqual(report.ids, ['card-old-one']);
		for (const id of ['card-garbage', 'card-future', 'card-offset', 'card-empty', 'card-loose1', 'card-loose2', 'card-loose3']) {
			assert.ok(existsSync(path.join(root, 'attachments', id)), `${id} keeps its pictures`);
			assert.ok(readArchiveIndex(path.join(root, 'done')).some((entry) => entry.id === id) || id === 'card-garbage' || id === 'card-empty' || id === 'card-future' || id === 'card-offset', id);
		}
	});

	test('the number of months must be a whole number in range', () => {
		const root = fixture([]);
		for (const months of [0, -1, 1.5, 121, Number.NaN]) assert.throws(() => pruneFolder({ root, months, now: NOW }), RangeError);
	});
});

describe('the words that allow a prune', () => {
	const ok = (text: string) => pruneWordsAllow(text, 'apd', 3);
	test('exactly the sentence for this project and this number, nothing hedged or asked', () => {
		assert.ok(ok('prune apd older than 3 months'));
		assert.ok(ok('Please prune APD older than 3 months.'));
		for (const text of ['prune apd older than 6 months', 'prune other older than 3 months', 'prune apd older than 3 months?', "don't prune apd older than 3 months", 'prune apd older than 3 months and delete everything', 'prune apd', '']) assert.equal(ok(text), false, text);
		assert.ok(pruneWordsAllow('prune apd older than 1 month', 'apd', 1));
	});

	test('a cited message counts once, only while fresh, only for its own sentence, and only if the user\'s own and recorded', () => {
		counter += 1;
		const base = path.join(tmp, `words-${counter}`);
		mkdirSync(base, { recursive: true });
		const runtime = ledgerRuntimeOf(base);
		const claim = (msgId: string, months = 3, now = new Date()) => claimPruneWords({ runtime, project: 'apd', months, msgId, now });
		assert.equal(claim('m_nothingrecorded').ok, false, 'no such message');
		const said = userSays(base, 'apd', 'prune apd older than 3 months');
		assert.equal(claim(said, 6).ok, false, 'another number');
		assert.equal(claim(said).ok, true);
		assert.equal(claim(said).ok, false, 'one message, one prune');
		const old = userSays(base, 'apd', 'prune apd older than 3 months', { minutes: -45 });
		assert.equal(claim(old).ok, false, 'an old message');
		const other = userSays(base, 'apd', 'prune other older than 3 months');
		assert.equal(claim(other).ok, false, 'another project\'s sentence');
		const hedged = userSays(base, 'apd', "please don't prune apd older than 3 months");
		assert.equal(claim(hedged).ok, false);
	});
});

describe('folding old auto resume docs', () => {
	test('docs older than 30 days become sections of a month doc with their text kept; newer docs and other docs stay; a rerun adds nothing', () => {
		counter += 1;
		const archive = path.join(tmp, `fold-${counter}`);
		mkdirSync(archive, { recursive: true });
		const old1 = '20261105-081000-resume-auto-project-apd.md';
		const old2 = '20261106-081000-resume-auto-project-apd.md';
		const fresh = '20261205-081000-resume-auto-project-apd.md';
		const decision = '20261101-0900-decision-something-important.md';
		for (const name of [old1, old2, fresh, decision]) writeFileSync(path.join(archive, name), `---\ntitle: ${name}\n---\n\nbody of ${name}\n`);
		const report = foldResumeDocs(archive, NOW);
		assert.deepEqual([report.folded, report.months], [[old1, old2], ['2026-11']]);
		const month = readFileSync(path.join(archive, 'resume-auto-2026-11.md'), 'utf8');
		assert.ok(month.includes(`body of ${old1}`) && month.includes(`body of ${old2}`), 'the content is kept');
		assert.ok(!existsSync(path.join(archive, old1)) && existsSync(path.join(archive, fresh)) && existsSync(path.join(archive, decision)), 'a decision doc and a recent resume doc are never touched');
		assert.deepEqual(foldResumeDocs(archive, NOW).folded, []);
		assert.equal(readFileSync(path.join(archive, 'resume-auto-2026-11.md'), 'utf8'), month);
	});
});
