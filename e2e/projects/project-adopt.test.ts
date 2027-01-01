// projects.ts adopt, run as a process on a fixture umbrella plan with 3 sub plans, docs and a registered main session: the dry run (nothing
// written), the adoption (sub plans unlinked and added, the umbrella moved to plans/_deleted/, its docs in the project recording where they came
// from, the registration moved, each step traced) and the refusals (a chat host from before projects among them). The core is packages/core/src/storage/project-adopt.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { findDoc, planDocsDir, projectDocsDir } from '@agent-planner/core/storage/doc-store.ts';
import { buildDoc } from '@agent-planner/core/storage/docs-core.ts';
import { createPlan, extraPlanDir, listDeletedPlans, readPlanMeta, updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import { plansOfProject, readProject } from '@agent-planner/core/storage/projects.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import type { PlanManifest } from '@agent-planner/core/types/plans.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-adopt-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const MAIN = 'abcdef12-1111-2222-3333-444444444444';
const SUBS = ['a-chat', 'b-peers', 'c-library'];

/** Umbrella "impl" (tasks a, b, c, each with a sub plan) with docs, a task doc of a sub plan, an archived doc and a registered main session. */
function umbrella(name: string) {
	const base = mkdtempSync(path.join(tmp, `${name}-`));
	const hooks = path.join(base, '.runtime');
	createPlan(base, { id: 'impl', title: 'Implementation umbrella' });
	const manifest: PlanManifest = { tasks: ['a', 'b', 'c'].map((id) => ({ id, status: 'running', title: id })) };
	writeFileSync(path.join(extraPlanDir(base, 'impl'), 'plan.json'), JSON.stringify(manifest));
	SUBS.forEach((sub, index) => {
		createPlan(base, { id: sub, title: sub, subplanOf: { plan: 'impl', task: ['a', 'b', 'c'][index] ?? 'a' } });
		writeFileSync(path.join(extraPlanDir(base, sub), 'plan.json'), JSON.stringify({ tasks: [{ id: '1', status: 'pending', title: 'One' }] }));
	});
	const docs = planDocsDir(base, 'impl');
	writeFileSync(path.join(docs, 'overview.md'), buildDoc({ title: 'Overview', body: 'The whole thing' }));
	mkdirSync(path.join(docs, 'overview.assets'), { recursive: true });
	writeFileSync(path.join(docs, 'overview.assets', 'map.png'), PNG);
	writeFileSync(path.join(docs, 'chat-spike.md'), buildDoc({ title: 'Chat spike', body: 'Findings', target: 'task', task: 'a-chat:1' }));
	writeFileSync(path.join(docs, 'task-a.md'), buildDoc({ title: 'Task a notes', body: 'Notes', target: 'task', task: 'impl:a' }));
	mkdirSync(path.join(docs, 'archive'), { recursive: true });
	writeFileSync(path.join(docs, 'archive', 'old.md'), buildDoc({ title: 'Old', body: 'Old body' }));
	writeFileSync(path.join(docs, 'plan-status.md'), '# Plan view');
	writeFileSync(path.join(planDocsDir(base, 'b-peers'), 'peers-own.md'), buildDoc({ title: 'Peers own doc', body: 'Own' }));
	writeTestRegistry(hooks, { plans: { impl: { sessionId: MAIN, terminal: 'term_00000000-0000-4000-8000-000000000001', registeredAt: '2026-11-01T00:00:00Z' } }, workers: [] });
	const run = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'projects.ts'), 'adopt', ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_CODE_SESSION_ID: 'sess-1' } });
	return { base, hooks, run };
}

describe('projects.ts adopt', () => {
	test('--dry-run prints every step and writes nothing', () => {
		const w = umbrella('dry');
		const before = readdirSync(w.base).sort();
		const dry = w.run('impl', '--dry-run');
		assert.equal(dry.status, 0, dry.stderr);
		const lines = dry.stdout.trimEnd().split('\n');
		assert.equal(lines[0], 'adopt impl -> project impl "Implementation umbrella"  (dry run: nothing written)');
		assert.match(dry.stdout, /^1\. unlink the sub plans into plans of their own: a-chat \(was under impl:a\), b-peers \(was under impl:b\), c-library \(was under impl:c\)$/m);
		assert.match(dry.stdout, /^4\. move 4 docs of impl into projects\/impl\/docs\/ \(each records movedFrom impl\/<name>\)$/m);
		assert.match(dry.stdout, /^ {5}- archive\/old\.md \(project doc, or the task doc of a sub plan it was\)$/m);
		assert.match(dry.stdout, /^ {5}- peers-own\.md \(doc of b-peers\)$/m);
		assert.match(dry.stdout, /^6\. move the main session registration of impl to project impl: abcdef12$/m);
		assert.deepEqual(readdirSync(w.base).sort(), before, 'no folder made');
		assert.equal(readPlanMeta(extraPlanDir(w.base, 'a-chat')).parent, 'impl');
		assert.ok(existsSync(path.join(planDocsDir(w.base, 'impl'), 'overview.md')));
	});

	test('adopts: sub plans unlinked and added, docs moved with where they came from, the umbrella deleted, the registration moved, traced', () => {
		const w = umbrella('adopt');
		const adopted = w.run('impl', '--trace', 'new');
		assert.equal(adopted.status, 0, adopted.stderr);
		assert.match(adopted.stdout, /adopted impl as project impl {2}\(trace tr_\w+; the umbrella plan can come back with: plans\.ts restore impl-\d{14}\)/);
		assert.equal(readProject(w.base, 'impl')?.title, 'Implementation umbrella');
		assert.deepEqual(plansOfProject(w.base, 'impl'), SUBS);
		for (const sub of SUBS) assert.equal(readPlanMeta(extraPlanDir(w.base, sub)).parent, '', `${sub} is a root plan`);
		assert.ok(!existsSync(extraPlanDir(w.base, 'impl')));
		assert.equal(listDeletedPlans(w.base)[0]?.id, 'impl');
		const project = projectDocsDir(w.base, 'impl');
		const read = (name: string, dir = project) => findDoc(dir, name, { project: 'impl' });
		assert.deepEqual([read('overview')?.target, read('overview')?.movedFrom], ['project', 'impl/overview.md']);
		assert.ok(existsSync(path.join(project, 'overview.assets', 'map.png')), 'images kept');
		assert.deepEqual([read('chat-spike')?.target, read('chat-spike')?.task], ['task', 'a-chat:1'], 'a sub plan\'s task doc stays its');
		assert.equal(read('task-a')?.target, 'project', 'a task of the umbrella is gone: its doc is the project\'s');
		assert.equal(read('old', path.join(project, 'archive'))?.movedFrom, 'impl/old.md');
		assert.deepEqual([read('peers-own')?.target, read('peers-own')?.plan], ['plan', 'b-peers'], 'a sub plan\'s own doc, through projects.ts add');
		assert.ok(!existsSync(path.join(project, 'plan-status.md')), 'the Plan view stays with the deleted umbrella');
		const registry = readRegistry(w.hooks);
		assert.equal(registry.plans.impl, undefined);
		assert.deepEqual([registry.projects.impl?.sessionId, registry.projects.impl?.terminal, registry.projects.impl?.registeredAt], [MAIN, 'term_00000000-0000-4000-8000-000000000001', '2026-11-01T00:00:00Z']);
		const actions = readTraceEvents(path.join(w.base, 'projects', 'impl')).map((event) => event.action);
		assert.deepEqual([...new Set(actions)], ['project.create', 'project.adopt', 'project.add', 'project.docs-move']);
		assert.ok(readTraceEvents(extraPlanDir(w.base, 'a-chat')).some((event) => event.action === 'plan.unlink'));
		assert.match(readFileSync(path.join(w.base, 'projects', 'impl', 'history.jsonl'), 'utf8'), /"change":"add","plan":"c-library"/);
	});

	test('a sub plan carrying a project field refuses the adoption before any step, so nothing is written', () => {
		const w = umbrella('stray');
		updatePlanMeta(extraPlanDir(w.base, 'b-peers'), { project: 'ghost' });
		const refused = w.run('impl', '--trace', 'new');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /sub plan b-peers carries a project field \("ghost"\), which a sub plan never should: clear it first with {2}projects\.ts remove ghost b-peers/);
		assert.ok(existsSync(extraPlanDir(w.base, 'impl')), 'the umbrella is still there');
		assert.deepEqual(SUBS.map((sub) => readPlanMeta(extraPlanDir(w.base, sub)).parent), ['impl', 'impl', 'impl'], 'no sub plan unlinked');
		assert.ok(!existsSync(path.join(w.base, 'projects', 'impl')), 'no project made');
		assert.equal(readRegistry(w.hooks).plans.impl?.sessionId, MAIN);
		assert.ok(existsSync(path.join(planDocsDir(w.base, 'impl'), 'overview.md')));
	});

	test('a chat host from before projects (a socket keyed by a bare plan id) refuses the adoption before any step, naming the plan', async () => {
		const w = umbrella('legacy-host');
		mkdirSync(path.join(w.hooks, 'chat-hosts'), { recursive: true });
		const legacyHost = net.createServer();
		await new Promise<void>((resolve) => legacyHost.listen(path.join(w.hooks, 'chat-hosts', 'other.sock'), () => resolve()));
		try {
			const refused = w.run('impl', '--trace', 'new');
			assert.equal(refused.status, 1);
			assert.match(refused.stderr, /cannot adopt impl:\n {2}- plan "other" has a chat session started before projects existed: its host would drop every project's main session from the registry\. Stop that chat session first/);
			assert.ok(existsSync(extraPlanDir(w.base, 'impl')) && !existsSync(path.join(w.base, 'projects', 'impl')), 'nothing written');
			assert.equal(readRegistry(w.hooks).plans.impl?.sessionId, MAIN);
		} finally {
			legacyHost.close();
		}
		assert.equal(w.run('impl', '--dry-run').status, 0, 'once it stops');
	});

	test('--id names the project; refusals: a waiting item, an open comment, a sub plan, a taken id, a plan in a project', () => {
		const w = umbrella('refusals');
		writeFileSync(path.join(extraPlanDir(w.base, 'b-peers'), 'pickup', '20261123-review-x.md'), '---\nkind: review\ntitle: X\n---\nb');
		writeFileSync(path.join(extraPlanDir(w.base, 'impl'), 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_1', doc: 'overview.md', block: 0, quote: '', text: 'fix', at: '2026-11-23T00:00:00Z' })}\n`);
		const busy = w.run('impl', '--dry-run');
		assert.equal(busy.status, 1);
		assert.match(busy.stderr, /cannot adopt impl:\n {2}- plan impl has 1 open comment: answer them first\n {2}- plan b-peers has review items waiting: 20261123-review-x \(in pickup\)/);
		rmSync(path.join(extraPlanDir(w.base, 'b-peers'), 'pickup', '20261123-review-x.md'));
		rmSync(path.join(extraPlanDir(w.base, 'impl'), 'comments.jsonl'));
		assert.match(w.run('a-chat', '--dry-run').stderr, /is a sub plan of impl:a: adopt its root plan instead/);
		createPlan(w.base, { id: 'other', title: 'Other' });
		assert.match(w.run('impl', '--id', 'other', '--dry-run').stderr, /"other" is a plan id/);
		assert.equal(w.run('impl', '--id', '--dry-run').status, 2, '--id needs a value');
		assert.equal(w.run('nope', '--dry-run').status, 1);
		const named = w.run('impl', '--id', 'apd', '--trace', 'new');
		assert.equal(named.status, 0, named.stderr);
		assert.deepEqual(plansOfProject(w.base, 'apd'), SUBS);
		assert.equal(readRegistry(w.hooks).projects.apd?.sessionId, MAIN);
		createPlan(w.base, { id: 'later', title: 'Later' });
		const inProject = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'projects.ts'), 'add', 'apd', 'later', '--trace', 'new'], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: w.base, DASHBOARD_HOOK_STATE_DIR: w.hooks, CLAUDE_CODE_SESSION_ID: 'sess-1' } });
		assert.equal(inProject.status, 0, inProject.stderr);
		assert.match(w.run('later', '--dry-run').stderr, /plan "later" is in project "apd" already/);
		assert.match(w.run('a-chat', '--id', 'apd', '--dry-run').stderr, /in project "apd" already|project "apd" already exists/);
	});
});
