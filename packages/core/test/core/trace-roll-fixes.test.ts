// The fixes after the independent attack on the trace roll (specs/core/data-lifecycle.md, "Logs"): the size cap never drops the user's own event, and the autopilot
// proof is found however many months back its turn-on is, at every state of a roll.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TRACE_FILE_CEILING_BYTES, TRACE_FILE_MAX_BYTES, appendTraceEvent, readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { TRACE_READ_MAX_BYTES, autopilotState, autopilotSwitchPath } from '@agent-planner/core/storage/autopilot-switch.ts';
import { rebalanceTraceLog } from '@agent-planner/core/storage/trace-roll.ts';

const made: string[] = [];
const scratch = (): string => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'dl-fixes-'));
	made.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the append size cap', () => {
	const base = { trace: 'tr_cap000001', plan: 'p', session: 's', target: 't' } as const;
	const fill = (dir: string, bytes: number): void => writeFileSync(path.join(dir, 'trace.jsonl'), `${'x'.repeat(bytes)}\n`);

	test('over the cap an ordinary event is dropped; only the actions that prove the user\'s consent are still written', () => {
		const dir = scratch();
		fill(dir, TRACE_FILE_MAX_BYTES + 1);
		expect(appendTraceEvent(dir, { ...base, actor: 'agent', action: 'x' })).toBe(false);
		expect(appendTraceEvent(dir, { ...base, actor: 'user', action: 'network.request' })).toBe(false); // the user's actor, but request driven
		expect(appendTraceEvent(dir, { ...base, actor: 'agent', action: 'autopilot.on' })).toBe(false); // a consent action, but not the user's
		expect(appendTraceEvent(dir, { ...base, actor: 'user', action: 'autopilot.on' })).toBe(true);
		expect(appendTraceEvent(dir, { ...base, actor: 'user', action: 'ask.transform.request' })).toBe(true);
		expect(readTraceEvents(dir).map((event) => event.action)).toEqual(['autopilot.on', 'ask.transform.request']);
	});

	test('past the ceiling even a consent event is dropped, and the reader cap of the autopilot proof is above the ceiling', () => {
		const dir = scratch();
		fill(dir, TRACE_FILE_CEILING_BYTES + 1);
		expect(appendTraceEvent(dir, { ...base, actor: 'user', action: 'autopilot.on' })).toBe(false);
		expect(TRACE_FILE_CEILING_BYTES).toBe(4 * TRACE_FILE_MAX_BYTES);
		expect(TRACE_READ_MAX_BYTES).toBeGreaterThan(TRACE_FILE_CEILING_BYTES + 1024);
	});
});

describe('autopilot proof with the turn-on many months back', () => {
	const click = (action: string, at: string, nonce: string): string => JSON.stringify({ at, trace: 'tr_autopilot', plan: 'project:demo', actor: 'user', session: null, action, target: 'autopilot', detail: `nonce ${nonce}` });
	const NONCE_ON = 'a'.repeat(32);
	const NONCE_LAST = 'e'.repeat(32);
	const stateAt = (data: string, state: string, iso: string) => autopilotState({ stateDir: state, dataDir: data, projectId: 'demo', now: new Date(iso) });

	test('on in October, extended each month: proved before the roll, mid roll and after it, however many month files it spans', () => {
		const data = scratch();
		const state = scratch();
		const project = path.join(data, 'projects', 'demo');
		mkdirSync(project, { recursive: true });
		const trace = path.join(project, 'trace.jsonl');
		writeFileSync(trace, `${[click('autopilot.on', '2026-10-30T10:00:00.000Z', NONCE_ON), click('autopilot.extend', '2026-11-29T10:00:00.000Z', 'b'.repeat(32)), click('autopilot.extend', '2026-12-30T10:00:00.000Z', NONCE_LAST)].join('\n')}\n`);
		const file = autopilotSwitchPath(state, 'demo');
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, JSON.stringify({ v: 1, on: true, since: '2026-10-30T10:00:00.000Z', nonce: NONCE_LAST, plan: '', takes: [] }));
		const at = '2026-12-31T08:00:00.000Z';
		expect(stateAt(data, state, at).on).toBe(true);
		// The three clicks are three traces' worth of months: the constant trace splits per line by month.
		rebalanceTraceLog(trace, new Date('2027-01-02T00:00:00.000Z'));
		expect(stateAt(data, state, at).on).toBe(true);
		// Mid roll: the whole original is still set aside next to the month files.
		writeFileSync(`${trace}.migrating`, `${[click('autopilot.on', '2026-10-30T10:00:00.000Z', NONCE_ON), click('autopilot.extend', '2026-12-30T10:00:00.000Z', NONCE_LAST)].join('\n')}\n`);
		expect(stateAt(data, state, at).on).toBe(true);
	});

	test('an off in a newer month after the turn-on switches it off', () => {
		const data = scratch();
		const state = scratch();
		const project = path.join(data, 'projects', 'demo');
		mkdirSync(path.join(project, 'trace'), { recursive: true });
		writeFileSync(path.join(project, 'trace', '2026-10.jsonl'), `${click('autopilot.on', '2026-10-30T10:00:00.000Z', NONCE_ON)}\n`);
		writeFileSync(path.join(project, 'trace', '2026-11.jsonl'), `${JSON.stringify({ at: '2026-11-02T10:00:00.000Z', trace: 'tr_autopilot', plan: 'project:demo', actor: 'user', session: null, action: 'autopilot.off', target: 'autopilot', detail: '' })}\n`);
		const file = autopilotSwitchPath(state, 'demo');
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, JSON.stringify({ v: 1, on: true, since: '2026-10-30T10:00:00.000Z', nonce: NONCE_ON, plan: '', takes: [] }));
		expect(stateAt(data, state, '2026-10-31T08:00:00.000Z').on).toBe(false);
	});

	test('a live file that cannot be read whole means not proven, even when an older month holds the turn-on', () => {
		const data = scratch();
		const state = scratch();
		const project = path.join(data, 'projects', 'demo');
		mkdirSync(path.join(project, 'trace'), { recursive: true });
		writeFileSync(path.join(project, 'trace', '2026-10.jsonl'), `${click('autopilot.on', '2026-10-30T10:00:00.000Z', NONCE_ON)}\n`);
		const file = autopilotSwitchPath(state, 'demo');
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, JSON.stringify({ v: 1, on: true, since: '2026-10-30T10:00:00.000Z', nonce: NONCE_ON, plan: '', takes: [] }));
		const at = '2026-10-31T08:00:00.000Z';
		expect(stateAt(data, state, at).on).toBe(true);
		// An oversize live file may hold a later off that is never read: the switch stays off.
		writeFileSync(path.join(project, 'trace.jsonl'), `${'x'.repeat(TRACE_READ_MAX_BYTES + 1)}\n`);
		expect(stateAt(data, state, at).on).toBe(false);
	});

	test('an unreadable month file that is scanned (a symlink) means not proven', () => {
		const data = scratch();
		const state = scratch();
		const project = path.join(data, 'projects', 'demo');
		mkdirSync(path.join(project, 'trace'), { recursive: true });
		writeFileSync(path.join(project, 'trace', '2026-09.jsonl'), `${click('autopilot.on', '2026-09-30T10:00:00.000Z', NONCE_ON)}\n`);
		writeFileSync(path.join(project, 'real.jsonl'), '');
		symlinkSync(path.join(project, 'real.jsonl'), path.join(project, 'trace', '2026-10.jsonl'));
		const file = autopilotSwitchPath(state, 'demo');
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, JSON.stringify({ v: 1, on: true, since: '2026-09-30T10:00:00.000Z', nonce: NONCE_ON, plan: '', takes: [] }));
		expect(stateAt(data, state, '2026-10-01T08:00:00.000Z').on).toBe(false);
	});
});
