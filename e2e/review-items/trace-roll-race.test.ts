// An independent tester's e2e attacks on the trace roll and `data.ts repair-roll`: a second process appends while the roll runs, and the CLI's dry run, apply, rerun and line-count check.
import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rolledLogFiles } from '@agent-planner/core/storage/log-roll.ts';
import { rebalanceTraceLog } from '@agent-planner/core/storage/trace-roll.ts';

const REPO = path.resolve(import.meta.dir, '../..');
const made: string[] = [];
const scratch = (): string => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'dl-race-'));
	made.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const ev = (trace: string, at: string, n: number): string => JSON.stringify({ at, trace, plan: 'p', actor: 'agent', session: 's', action: 'x', target: 't', n });
const readAll = (file: string): string => [file, `${file}.migrating`, ...rolledLogFiles(file).map((e) => e.file)].map((f) => (existsSync(f) ? readFileSync(f, 'utf8') : '')).join('\n');

describe('a roll while another process appends (appendLogLine, what appendTraceEvent uses)', () => {
	test('no appended line is lost across repeated rolls', async () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		const total = 4000;
		const appender = Bun.spawn(
			[
				'bun',
				'-e',
				`import { appendLogLine } from ${JSON.stringify(path.join(REPO, 'packages/core/src/storage/log-roll.ts'))};
for (let i = 0; i < ${total}; i += 1) appendLogLine(${JSON.stringify(live)}, JSON.stringify({ at: new Date().toISOString(), trace: 'tr_race' + String(i % 7).padStart(6, '0') + 'xx', actor: 'agent', session: 's', action: 'x', target: 't', seq: i }));`,
			],
			{ stdout: 'ignore', stderr: 'pipe' },
		);
		let round = 0;
		let exited = false;
		void appender.exited.then(() => {
			exited = true;
		});
		while (!exited && round < 150) {
			// Old finished traces come in each round, so every roll has real work and renames the live file.
			appendFileSync(live, `${Array.from({ length: 5 }, (_, i) => ev(`tr_old${String(round).padStart(5, '0')}${i % 3}`, '2020-01-01T00:00:00.000Z', round * 100 + i)).join('\n')}\n`);
			rebalanceTraceLog(live, new Date());
			round += 1;
			await Bun.sleep(0);
		}
		await appender.exited;
		rebalanceTraceLog(live, new Date());
		const seen = new Set<number>();
		for (const line of readAll(live).split('\n')) {
			const match = /"seq":(\d+)/.exec(line);
			if (match) seen.add(Number(match[1]));
		}
		const missing = Array.from({ length: total }, (_, i) => i).filter((i) => !seen.has(i));
		expect({ missing: missing.length, first: missing.slice(0, 5) }).toEqual({ missing: 0, first: [] });
	}, 60_000);
});

describe('data.ts repair-roll', () => {
	const run = (data: string, ...args: string[]) => Bun.spawnSync(['bun', path.join(REPO, 'apps/cli/data.ts'), ...args], { env: { ...process.env, DASHBOARD_PLANS_BASE: data, CLAUDE_CODE_SESSION_ID: 'sess-test' }, cwd: data });
	const seed = (): { data: string; folder: string; live: string } => {
		const data = scratch();
		const folder = path.join(data, 'projects', 'demo');
		mkdirSync(path.join(folder, 'trace'), { recursive: true });
		return { data, folder, live: path.join(folder, 'trace.jsonl') };
	};
	const count = (file: string): number => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).length : 0);

	test('dry run is the default and changes nothing; --apply twice is idempotent and keeps a backup', () => {
		const { data, folder, live } = seed();
		const month = path.join(folder, 'trace', '2026-11.jsonl');
		const nov = Array.from({ length: 5 }, (_, i) => ev(`tr_nov0000${i}`, '2026-11-05T00:00:00.000Z', i));
		const now = Array.from({ length: 7 }, (_, i) => ev(`tr_now0000${i}`, new Date().toISOString(), i));
		writeFileSync(month, `${[...nov, ...now].join('\n')}\n`);
		const dry = run(data, 'repair-roll', '--project', 'demo');
		expect(dry.exitCode).toBe(0);
		expect(count(month)).toBe(12);
		expect(existsSync(live)).toBe(false);
		const applied = run(data, 'repair-roll', '--project', 'demo', '--apply', '--trace', 'new');
		expect({ code: applied.exitCode, err: applied.stderr.toString() }).toEqual({ code: 0, err: '' });
		expect(count(month)).toBe(5);
		expect(count(live)).toBeGreaterThanOrEqual(7);
		expect(readdirSync(folder).some((name) => name.startsWith('trace.bak-'))).toBe(true);
		const total = count(live) + count(month);
		const again = run(data, 'repair-roll', '--project', 'demo', '--apply', '--trace', 'new');
		expect(again.exitCode).toBe(0);
		expect(count(month)).toBe(5);
		expect(count(live) + count(month)).toBeLessThanOrEqual(total + 1); // only the repair's own trace line is new
	});

	test('--apply with a stale trace.jsonl.migrating (a stopped roll) does not abort with a false "line count changed"', () => {
		const { data, live } = seed();
		writeFileSync(`${live}.migrating`, `${ev('tr_stale0001', '2020-02-01T00:00:00.000Z', 1)}\n${ev('tr_stale0002', new Date().toISOString(), 2)}\n`);
		writeFileSync(live, `${ev('tr_fresh0001', new Date().toISOString(), 3)}\n`);
		const applied = run(data, 'repair-roll', '--project', 'demo', '--apply', '--trace', 'new');
		expect({ code: applied.exitCode, err: applied.stderr.toString() }).toEqual({ code: 0, err: '' });
		expect(readAll(live).includes('tr_stale0001')).toBe(true);
	});

	test('--apply without --trace is refused and changes nothing', () => {
		const { data, live } = seed();
		writeFileSync(live, `${ev('tr_old000001', '2020-01-01T00:00:00.000Z', 1)}\n`);
		const refused = run(data, 'repair-roll', '--project', 'demo', '--apply');
		expect(refused.exitCode).not.toBe(0);
		expect(count(live)).toBe(1);
	});
});
