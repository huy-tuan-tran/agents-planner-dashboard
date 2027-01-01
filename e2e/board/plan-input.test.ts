// plan.ts refuses input it cannot store as given: a log kind outside iteration | decision | event, an apply or --into field that is not
// one the operation takes (Object.prototype names included) or has another type than plan.json holds. Each refusal exits 2 and
// changes no file. The checks themselves run in apps/cli/test/board/plan-input.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import type { ManifestTask, PlanState } from '@agent-planner/core/types/plans.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-planinput-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const task = (id: string, extra: Partial<ManifestTask> = {}): ManifestTask => ({ id, wave: null, phase: 'Phase 5', title: `Task ${id}`, owner: 'MAIN', depends_on: [], owned_paths: [], acceptance_gates: [], status: 'pending', outcome: '', evidence: '', verified_by_coordinator: false, updatedAt: '2026-01-01T00:00:00.000Z', ...extra });

describe('plan.ts input checks', () => {
	let dir: string;
	let base: string;
	const env = () => {
		const e: NodeJS.ProcessEnv = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_REPO_ROOT: base, CLAUDE_CODE_SESSION_ID: 'input-session' };
		for (const key of ['DASHBOARD_ROOT', 'DASHBOARD_COMMENTS_PATH', 'DASHBOARD_PLAN']) delete e[key];
		return e;
	};
	const run = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plan.ts'), '--plan', 'alpha', ...args, '--trace', 'new'], { encoding: 'utf8', env: env() });
	const read = (file: string) => (existsSync(path.join(dir, file)) ? readFileSync(path.join(dir, file), 'utf8') : '(none)');
	const snapshot = () => ['plan.json', 'state.json', 'history.jsonl', 'verify-log.md'].map(read).join('\u0000');

	beforeEach(() => {
		base = mkdtempSync(path.join(tmp, 'base-'));
		dir = createPlan(base, { id: 'alpha', title: 'Alpha' });
		writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [task('5-1', { status: 'done' }), task('5-2', { depends_on: ['5-1'] })] }, null, 2));
		writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: [], findings: [], log: [] }, null, 2));
	});

	test('log and note take only the kinds iteration, decision and event', () => {
		const before = snapshot();
		for (const command of ['log', 'note']) {
			const refused = run(command, 'bogus', 'some text');
			assert.equal(refused.status, 2, `${command}: ${refused.stdout}`);
			assert.match(refused.stderr, /invalid kind "bogus"; expected one of iteration, decision, event/);
		}
		assert.equal(snapshot(), before, 'a refused kind writes nothing');

		const logged = run('log', 'decision', 'we chose x');
		assert.equal(logged.status, 0, logged.stderr);
		assert.deepEqual(parseJson<PlanState>(read('state.json')).log.map((entry) => entry.kind), ['decision']);
	});

	test('apply: an Object.prototype name is an unknown field, and nothing is written', () => {
		const file = path.join(base, 'ops.json');
		writeFileSync(file, JSON.stringify({ ops: [{ op: 'edit', id: '5-2', constructor: 'x' }] }));
		const before = snapshot();
		const refused = run('apply', file);
		assert.equal(refused.status, 2, refused.stdout);
		assert.match(refused.stderr, /task edit: unknown field "constructor"/);
		assert.equal(snapshot(), before);
	});

	test('apply: a value of another type than plan.json holds is refused, and nothing is written', () => {
		const file = path.join(base, 'ops.json');
		writeFileSync(file, JSON.stringify({ ops: [{ op: 'edit', id: '5-2', owner: 'me' }, { op: 'add', id: '5-3', phase: 'Phase 5', title: 'T', note: 5, wave: { n: 1 } }] }));
		const before = snapshot();
		const refused = run('apply', file);
		assert.equal(refused.status, 2, refused.stdout);
		assert.match(refused.stderr, /operation 2 \(add 5-3\): task add 5-3: note must be a string \(got a number\)/);
		assert.equal(snapshot(), before);
	});

	test('task split --into: a sub-task field of another type is refused, and nothing is written', () => {
		const before = snapshot();
		const refused = run('task', 'split', '5-2', '--into', '[{"title":"a","note":5},{"id":"5-2b","title":"b"}]');
		assert.equal(refused.status, 2, refused.stdout);
		assert.match(refused.stderr, /task split 5-2: sub-task 1: note must be a string \(got a number\)/);
		assert.equal(snapshot(), before);
	});
});
