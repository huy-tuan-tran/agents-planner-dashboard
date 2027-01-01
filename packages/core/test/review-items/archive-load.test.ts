// A load test of the data lifecycle (specs/core/data-lifecycle.md, "What a refresh reads"): 10,000 archived cards and a year of logs, and what a refresh
// costs stays flat while the archive grows: the live scan, the archived count, the newest trace events and one page of the archive.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { rolledLogPath } from '@agent-planner/core/storage/log-roll.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-load-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function build(name: string, cards: number, logLinesPerMonth: number): string {
	const root = path.join(tmp, name);
	for (const dir of ['pending', 'pickup']) mkdirSync(path.join(root, dir), { recursive: true });
	const index: string[] = [];
	for (let n = 0; n < cards; n += 1) {
		const month = `2026-${String((n % 12) + 1).padStart(2, '0')}`;
		const id = `2026${month.slice(5)}01-question-card-${n}`;
		mkdirSync(path.join(root, 'done', month), { recursive: true });
		writeFileSync(path.join(root, 'done', month, `${id}.md`), `---\nkind: question\ntitle: Archived card ${n}\ntrace: tr_load${String(n).padStart(6, '0')}\noutcome: resolved\n---\nBody ${'x'.repeat(200)}\n`);
		index.push(JSON.stringify({ id, title: `Archived card ${n}`, kind: 'question', archivedAt: `${month}-${String((n % 27) + 1).padStart(2, '0')}T10:00:00.000Z`, trace: `tr_load${String(n).padStart(6, '0')}`, task: '', outcome: 'resolved', scope: name, month }));
	}
	writeFileSync(path.join(root, 'done', 'index.jsonl'), `${index.join('\n')}\n`);
	// A year of logs: eleven rolled months and the current one.
	for (let month = 1; month <= 12; month += 1) {
		const stamp = `2026-${String(month).padStart(2, '0')}-15T10:00:00.000Z`;
		const lines = Array.from({ length: logLinesPerMonth }, (_, n) => JSON.stringify({ at: stamp, trace: `tr_log${String(n).padStart(7, '0')}`, plan: name, actor: 'agent', session: 's', action: 'plan.set', target: 'state:tasks:t-1', detail: 'x'.repeat(80) }));
		const file = path.join(root, 'trace.jsonl');
		const target = month === 12 ? file : rolledLogPath(file, stamp.slice(0, 7));
		mkdirSync(path.dirname(target), { recursive: true });
		writeFileSync(target, `${lines.join('\n')}\n`);
	}
	// One live card, so the payload is not empty.
	createPendingStore({ root, useDb: false }).addItem({ kind: 'question', title: 'Live one', body: 'b' });
	return root;
}

const timeIt = (work: () => unknown, runs = 5): number => {
	const times: number[] = [];
	for (let run = 0; run < runs; run += 1) {
		const start = performance.now();
		work();
		times.push(performance.now() - start);
	}
	return Math.min(...times);
};

function measure(root: string) {
	const store = createPendingStore({ root, useDb: false });
	store.scan();
	const scanMs = timeIt(() => store.scan());
	const payloadBytes = JSON.stringify(store.scan()).length;
	const countMs = timeIt(() => store.archivedCount());
	const traceMs = timeIt(() => readTraceEvents(root, { limit: 3000 }));
	const pageMs = timeIt(() => store.archivePage({ limit: 50 }));
	const searchMs = timeIt(() => store.archivePage({ limit: 50, query: 'card 99' }), 3);
	store.close();
	return { scanMs, payloadBytes, countMs, traceMs, pageMs, searchMs, archived: store.archivedCount() };
}

test('a refresh costs the same with 10,000 archived cards and a year of logs as with 100 and one month', () => {
	const small = measure(build('small', 100, 300));
	const large = measure(build('large', 10_000, 3000));
	console.log(`refresh payload (live cards): small ${small.payloadBytes} bytes, large ${large.payloadBytes} bytes (${large.archived} archived cards, only the count rides along)`);
	console.log(`live scan:   small ${small.scanMs.toFixed(2)} ms, large ${large.scanMs.toFixed(2)} ms`);
	console.log(`archived count: small ${small.countMs.toFixed(2)} ms, large ${large.countMs.toFixed(2)} ms`);
	console.log(`newest 3000 trace events: small ${small.traceMs.toFixed(1)} ms, large ${large.traceMs.toFixed(1)} ms (a year of logs)`);
	console.log(`one archive page of 50: small ${small.pageMs.toFixed(2)} ms, large ${large.pageMs.toFixed(2)} ms; a search over the index: ${large.searchMs.toFixed(1)} ms`);
	assert.equal(large.archived, 10_000);
	assert.equal(large.payloadBytes, small.payloadBytes, 'the payload does not grow with the archive');
	assert.ok(large.scanMs < 20 + small.scanMs * 3, 'the live scan stays flat');
	assert.ok(large.countMs < 20, 'the archived count reads no card');
	assert.ok(large.traceMs < 250 + small.traceMs * 3, 'the newest trace events come from the newest months only');
	assert.ok(large.pageMs < 150, 'a page of 50 reads 50 cards');
});
