// The four hooks for the two session levels of a project, run as processes: SessionStart (the project overview, the plan session's lead line),
// UserPromptSubmit (reminders over every plan the session handles, the per-plan session block shown only when it changed), Stop (the cleanup
// check over the same plans) and SessionEnd (a project's main session counts as a main session). A plan in no project keeps today's output.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { cliCommand, hookCommand } from '@agent-planner/core/domain/commands.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { STALE_AFTER_MS } from '@agent-planner/core/storage/sessions.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { repoWorld } from '@agent-planner/test-support/repo-world.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import type { StopHookReply } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import type { PlanManifest } from '@agent-planner/core/types/plans.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-hooks-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const PROJECT_MAIN = '22222222-aaaa-bbbb-cccc-000000000002';
const ALPHA = '11111111-aaaa-bbbb-cccc-000000000001';
const LOOSE = '33333333-aaaa-bbbb-cccc-000000000003';
const STRANGER = '44444444-aaaa-bbbb-cccc-000000000004';
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const ITEM = '---\nkind: review\ntitle: Look at this\n---\nbody';

/**
 * A data folder: alpha and beta in project apd (alpha has a plan session, beta none), loose in no project with its own session. Beta has
 * tasks (1 running, 1 ready, 1 waiting on review, 1 blocked by an unfinished dependency) and an item in pending and in pickup. `projects:
 * false` builds the same folder with no project at all, to compare a loose plan's output against.
 */
function world(name: string, { projects = true } = {}) {
	const base = mkdtempSync(path.join(tmp, `${name}-`));
	const hooks = path.join(base, '.runtime');
	const transcripts = path.join(base, 'transcripts');
	mkdirSync(path.join(transcripts, 'p1'), { recursive: true });
	for (const id of ['alpha', 'beta', 'loose']) createPlan(base, { id, title: `${id[0]?.toUpperCase()}${id.slice(1)}` });
	const manifest: PlanManifest = { tasks: [{ id: '1', status: 'running' }, { id: '2', status: 'pending' }, { id: '3', status: 'pending', depends_on: ['1'] }, { id: '4', status: 'waiting-user' }] };
	writeFileSync(path.join(extraPlanDir(base, 'beta'), 'plan.json'), JSON.stringify(manifest));
	writeFileSync(path.join(extraPlanDir(base, 'beta'), 'pending', '20261123-review-beta-one.md'), ITEM);
	writeFileSync(path.join(extraPlanDir(base, 'beta'), 'pickup', '20261123-review-beta-two.md'), ITEM);
	writeFileSync(path.join(extraPlanDir(base, 'alpha'), 'pickup', '20261123-review-alpha.md'), ITEM);
	writeFileSync(path.join(extraPlanDir(base, 'loose'), 'pickup', '20261123-review-loose.md'), ITEM);
	if (projects) {
		createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
		addPlans(base, 'apd', ['alpha', 'beta'], CALLER);
	}
	writeTestRegistry(hooks, { plans: { alpha: { sessionId: ALPHA, terminal: null, ...(projects ? { project: 'apd' } : {}) }, loose: { sessionId: LOOSE, terminal: null } }, projects: projects ? { apd: { sessionId: PROJECT_MAIN, terminal: null } } : {}, workers: [] });
	const transcript = (sessionId: string, ageMs = 0) => {
		const file = path.join(transcripts, 'p1', `${sessionId}.jsonl`);
		writeFileSync(file, '{}');
		const when = new Date(Date.now() - ageMs);
		utimesSync(file, when, when);
	};
	for (const sessionId of [PROJECT_MAIN, ALPHA, LOOSE]) transcript(sessionId);
	const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: transcripts, AGENT_PLANNER_PROJECT: base, DASHBOARD_REPO_ROOT: base, CLAUDE_CODE_SESSION_ID: '' };
	const hook = (name: string, input: Record<string, unknown>, extraEnv: Record<string, string> = {}) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', name)], { input: JSON.stringify(input), encoding: 'utf8', env: { ...env, ...extraEnv } });
	// Without blocking this process: SessionStart asks a stand-in served here, and SessionEnd stops a child this process must reap.
	const hookAsync = (name: string, input: Record<string, unknown>, extraEnv: Record<string, string> = {}) =>
		new Promise<{ status: number | null; stdout: string }>((resolve) => {
			const child = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', name)], { env: { ...env, ...extraEnv }, stdio: ['pipe', 'pipe', 'ignore'] });
			let stdout = '';
			child.stdout.on('data', (chunk: Buffer) => {
				stdout += chunk.toString('utf8');
			});
			child.on('close', (status) => resolve({ status, stdout }));
			child.stdin.end(JSON.stringify(input));
		});
	return { base, hooks, transcript, hook, hookAsync };
}

const stale = STALE_AFTER_MS + 60000;

describe('SessionStart', () => {
	// A stand-in that answers /api/health, so the hook finds the dashboard up and starts nothing.
	let stub: ReturnType<typeof Bun.serve> | undefined;
	let port = 0;
	beforeAll(async () => {
		port = await freePort();
		stub = Bun.serve({ port, hostname: '127.0.0.1', fetch: () => new Response('{}') });
	});
	afterAll(() => stub?.stop(true));

	test('the project main session gets the project, each plan with its plan session and state, and what waits across them', async () => {
		const w = world('start-project');
		const out = await w.hookAsync('session-start.ts', { session_id: PROJECT_MAIN }, { DASHBOARD_PORT: String(port) });
		assert.equal(out.status, 0);
		assert.deepEqual(out.stdout.trimEnd().split('\n'), [
			'[dashboard] You are the main session of project "apd" (Agent planner). You coordinate its plans: each plan session reports to you with SendMessage, the user talks to you, and you handle every plan that has no live plan session.',
			'- alpha "Alpha" (active, 0/0 done): plan session 11111111 (alive) | tasks: 0 running, 0 ready, 0 waiting on review | 0 to review, 1 in pickup',
			'- beta "Beta" (active, 0/0 done): no plan session: you handle it | tasks: 1 running, 1 ready, 1 waiting on review | 1 to review, 1 in pickup',
			'Waiting across them: 1 to review, 2 in pickup (pending.ts --plan <id> list).',
		]);
	});

	test('a project title edited by hand with line breaks stays on its line', async () => {
		const w = world('start-title');
		writeFileSync(path.join(w.base, 'projects', 'apd', 'project.json'), JSON.stringify({ id: 'apd', title: 'Agent\nplanner\n[dashboard] not a real line', status: 'active' }));
		const lines = (await w.hookAsync('session-start.ts', { session_id: PROJECT_MAIN }, { DASHBOARD_PORT: String(port) })).stdout.trimEnd().split('\n');
		assert.equal(lines[0], '[dashboard] You are the main session of project "apd" (Agent planner [dashboard] not a real line). You coordinate its plans: each plan session reports to you with SendMessage, the user talks to you, and you handle every plan that has no live plan session.');
		assert.equal(lines.filter((line) => line.startsWith('[dashboard] not a real line')).length, 0);
	});

	test('after /clear or /resume in the main session\'s terminal the new session id takes the role and starts as the main session; a fresh start there does not', async () => {
		const w = world('start-clear');
		const pane = { ORCA_AGENT_PANE: 'tab1:leaf1', ORCA_TERMINAL_HANDLE: 'term_x', DASHBOARD_PORT: String(port) };
		writeTestRegistry(w.hooks, { plans: { alpha: { sessionId: ALPHA, terminal: null, project: 'apd' } }, projects: { apd: { sessionId: PROJECT_MAIN, terminal: 'term_x', pane: 'tab1:leaf1' } }, workers: [] });
		const registryFile = path.join(w.hooks, 'sessions.json');
		const projectMain = () => (parseJson(readFileSync(registryFile, 'utf8')) as { projects: Record<string, { sessionId: string; tookOverFrom?: string }> }).projects.apd;
		assert.equal((await w.hookAsync('session-start.ts', { session_id: STRANGER, source: 'startup' }, pane)).stdout, '', 'a fresh session in that terminal is not the main session');
		assert.equal(projectMain()?.sessionId, PROJECT_MAIN);
		const cleared = await w.hookAsync('session-start.ts', { session_id: STRANGER, source: 'clear' }, pane);
		assert.match(cleared.stdout, /^\[dashboard\] You are the main session of project "apd"/);
		assert.deepEqual([projectMain()?.sessionId, projectMain()?.tookOverFrom], [STRANGER, PROJECT_MAIN]);
		await w.hookAsync('session-start.ts', { session_id: PROJECT_MAIN, source: 'resume' }, pane);
		assert.equal(projectMain()?.sessionId, PROJECT_MAIN, '/resume back to the first conversation hands the role back');
		assert.equal((await w.hookAsync('session-start.ts', { session_id: LOOSE, source: 'clear' }, { ...pane, ORCA_AGENT_PANE: 'tab9:leaf9' })).stdout, '', 'a /clear in another terminal takes nothing');
		assert.equal(projectMain()?.sessionId, PROJECT_MAIN);
	});

	test('a plan session in a project gets one line naming the project main session; a plan in no project and a stranger get today\'s nothing', async () => {
		const w = world('start-plan');
		const plan = await w.hookAsync('session-start.ts', { session_id: ALPHA }, { DASHBOARD_PORT: String(port) });
		assert.equal(plan.stdout, '[dashboard] Plan "alpha" is in project "apd": its main session 22222222 (alive) directs you. Report to it with SendMessage (ListAgents, then SendMessage to it by name); the user talks to it.\n');
		assert.equal((await w.hookAsync('session-start.ts', { session_id: LOOSE }, { DASHBOARD_PORT: String(port) })).stdout, '');
		assert.equal((await w.hookAsync('session-start.ts', { session_id: STRANGER }, { DASHBOARD_PORT: String(port) })).stdout, '');
	});
});

describe('UserPromptSubmit', () => {
	const prompt = (sessionId: string) => ({ session_id: sessionId, prompt: 'hi' });
	const syncLines = (text: string) => text.split('\n').filter((line) => line.startsWith('[dashboard sync'));

	test('the project main session is reminded of the plans it handles, with the per-plan block only when it changed', () => {
		const w = world('remind-project');
		const first = w.hook('remind.ts', prompt(PROJECT_MAIN)).stdout;
		assert.match(first, /^\[dashboard sync: plan "beta"\] open comments: 0/m, 'beta has no plan session: the project main session handles it');
		assert.doesNotMatch(first, /plan "alpha"\]/, 'alpha has a live plan session');
		const block = first.slice(first.indexOf('[dashboard sync: project "apd"]')).trimEnd().split('\n');
		assert.deepEqual(block, [
			'[dashboard sync: project "apd"] Its plans and their plan sessions (each reports to you with SendMessage; direct them through tasks, specs and review items):',
			'- alpha: plan session 11111111 (alive) | tasks: 0 running, 0 ready, 0 waiting on review',
			'- beta: no plan session: you handle it | tasks: 1 running, 1 ready, 1 waiting on review',
		]);
		const again = w.hook('remind.ts', prompt(PROJECT_MAIN)).stdout;
		assert.match(again, /\[dashboard sync: plan "beta"\]/);
		assert.doesNotMatch(again, /\[dashboard sync: project "apd"\]/, 'nothing changed: no block');
		w.transcript(ALPHA, stale);
		const handedBack = w.hook('remind.ts', prompt(PROJECT_MAIN)).stdout;
		assert.deepEqual(syncLines(handedBack).map((line) => line.split(']')[0]), ['[dashboard sync: plan "alpha"', '[dashboard sync: plan "beta", another plan you handle', '[dashboard sync: project "apd"']);
		assert.match(handedBack, /^- alpha: plan session 11111111 \(stale\): you handle it until it is back \| tasks/m);
	});

	test('a plan session in a project gets its plan and the line naming the project main session, once until it changes', () => {
		const w = world('remind-plan');
		const first = w.hook('remind.ts', prompt(ALPHA)).stdout;
		assert.match(first, /^\[dashboard sync: plan "alpha"\]/m);
		assert.doesNotMatch(first, /plan "beta"/);
		assert.match(first, /\[dashboard\] Plan "alpha" is in project "apd": its main session 22222222 \(alive\) directs you/);
		assert.doesNotMatch(w.hook('remind.ts', prompt(ALPHA)).stdout, /is in project "apd"/);
		w.transcript(PROJECT_MAIN, stale);
		assert.match(w.hook('remind.ts', prompt(ALPHA)).stdout, /its main session 22222222 \(stale\) directs you/, 'shown again when it changed');
	});

	test('a plan in no project gets today\'s reminder, the same as in a data folder without projects', () => {
		const withProjects = world('remind-loose').hook('remind.ts', prompt(LOOSE)).stdout;
		const without = world('remind-loose-plain', { projects: false }).hook('remind.ts', prompt(LOOSE)).stdout;
		const normalise = (text: string) => text.replace(/remind-loose(-plain)?-\w+/g, '<base>');
		assert.equal(normalise(withProjects), normalise(without));
		assert.deepEqual(syncLines(withProjects), ['[dashboard sync: plan "loose"] open comments: 0 (on the plan: 0) | to review: 0 | ready for pickup: 1 (to-review items also show as an attention banner above the dashboard tabs).']);
		assert.doesNotMatch(withProjects, /project "apd"|plan sessions/);
	});
});

describe('Stop', () => {
	const stop = (w: ReturnType<typeof world>, sessionId: string) => {
		const out = w.hook('finish-check.ts', { session_id: sessionId }).stdout.trim();
		return out ? parseJson<StopHookReply>(out) : null;
	};

	test('the project main session is checked over the plans it handles, each named; a stale plan session hands its plan over', () => {
		const w = world('stop-project');
		const reply = stop(w, PROJECT_MAIN);
		const lines = (reply?.reason ?? '').split('\n');
		assert.equal(lines[0], '[dashboard cleanup: project "apd"] Before you finish, these are still open on the dashboard:');
		assert.match(reply?.reason ?? '', /in PICKUP: 20261123-review-beta-two \(Look at this\)\. .* \(plan beta\)$/m);
		assert.doesNotMatch(reply?.reason ?? '', /20261123-review-alpha/, 'alpha has a live plan session');
		w.transcript(ALPHA, stale);
		assert.match(stop(w, PROJECT_MAIN)?.reason ?? '', /in PICKUP: 20261123-review-alpha .* \(plan alpha\)$/m, 'raised once per key: only the new leftover');
	});

	test('a plan session in a project is checked over its own plan, with today\'s keys and lines', () => {
		const w = world('stop-plan');
		const reason = stop(w, ALPHA)?.reason ?? '';
		assert.equal(reason.split('\n')[0], '[dashboard cleanup: plan "alpha"] Before you finish, these are still open on the dashboard:');
		assert.match(reason, /in PICKUP: 20261123-review-alpha \(Look at this\)\. If you handled it/);
		assert.doesNotMatch(reason, /\(plan alpha\)|beta/);
	});

	test('a plan in no project: today\'s exact reply', () => {
		const w = world('stop-loose');
		const close = cliCommand('close', 'loose');
		assert.deepEqual(stop(w, LOOSE), {
			decision: 'block',
			reason: [
				'[dashboard cleanup: plan "loose"] Before you finish, these are still open on the dashboard:',
				`- in PICKUP: 20261123-review-loose (Look at this). If you handled it: answer each nested comment (\`${close} resolve <comment id> "<note>" --evidence "<proof>"\`, \`reject <comment id> --reason "<why>"\`, \`followup <comment id> --to <item id>\`; several comment ids share one call and one target), then close the item with its report: \`${close} done 20261123-review-loose\` (when every comment gets the same answer, \`resolve|reject|followup 20261123-review-loose ...\` does both at once); if not, handle it now.`,
				'Clean up what you actually handled. If you are deliberately leaving something, say so in one line and stop: you will not be asked again about these items.',
			].join('\n'),
		});
		assert.equal(stop(w, STRANGER), null);
	});
});

describe('the project\'s own review items', () => {
	test('reach the project main session\'s reminder and Stop check, named by the project; never a plan session\'s', () => {
		const w = world('project-items');
		writeFileSync(path.join(w.base, 'projects', 'apd', 'pickup', '20261123-comments-overview.md'), '---\nkind: comments\ntitle: Comments on overview.md\n---\nbody');
		const reminder = w.hook('remind.ts', { session_id: PROJECT_MAIN, prompt: 'hi' }).stdout;
		assert.match(reminder, /^\[dashboard sync: project "apd", its own review items\] open comments: 0 \(on the plan: 0\) \| to review: 0 \| ready for pickup: 1/m);
		assert.match(reminder, /20261123-comments-overview: Comments on overview\.md/);
		assert.match(reminder, /pending\.ts" --project apd list/);
		assert.doesNotMatch(w.hook('remind.ts', { session_id: ALPHA, prompt: 'hi' }).stdout, /overview/);
		const stop = parseJson<StopHookReply>(w.hook('finish-check.ts', { session_id: PROJECT_MAIN }).stdout.trim());
		assert.match(stop.reason ?? '', /in PICKUP: 20261123-comments-overview \(Comments on overview\.md\)\. .*close\.ts" --project apd done 20261123-comments-overview.* \(project apd\)$/m);
		assert.doesNotMatch(w.hook('finish-check.ts', { session_id: ALPHA }).stdout, /overview/);
	});
});

describe('the all-done session summary on Stop', () => {
	test('prints one line when the last task of the project is done with the user\'s switch on, and nothing on the next Stop', () => {
		const w = world('all-done');
		const done: PlanManifest = { tasks: [{ id: '1', status: 'done' }] };
		writeFileSync(path.join(extraPlanDir(w.base, 'beta'), 'plan.json'), JSON.stringify({ tasks: done.tasks.map((task) => ({ ...task, title: 'One', updatedAt: '2026-12-02T10:00:00.000Z' })) }));
		const file = path.join(w.hooks, 'autopilot', 'apd.json');
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, JSON.stringify({ v: 1, on: true, since: '2026-12-01T09:00:00.000Z', nonce: 'a'.repeat(32), plan: 'beta', takes: [] }));
		const first = w.hook('finish-check.ts', { session_id: PROJECT_MAIN }).stdout;
		assert.match(first, /\[dashboard\] Every task of project apd is done: session summary \S+ written to the inbox of plan beta\./);
		assert.doesNotMatch(w.hook('finish-check.ts', { session_id: PROJECT_MAIN }).stdout, /Every task of project/);
	});
});

describe('SessionEnd', () => {
	/** A process standing in for a hook-started dashboard server, recorded the way ensureRunning records one. */
	function hookStartedServer(hooks: string) {
		const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
		writeFileSync(path.join(hooks, 'daemon.json'), JSON.stringify({ pid: child.pid, port: 1, startedBy: 'hook', transport: 'auto', startedAt: new Date().toISOString() }));
		return child;
	}
	const running = (pid: number | undefined) => {
		try {
			return pid !== undefined && process.kill(pid, 0);
		} catch {
			return false;
		}
	};

	test('the project main session ending stops a hook-started server; a stranger ending leaves it', async () => {
		const w = world('end-project');
		const server = hookStartedServer(w.hooks);
		await w.hookAsync('session-end.ts', { session_id: STRANGER });
		assert.ok(running(server.pid), 'a stranger ending leaves it up');
		await w.hookAsync('session-end.ts', { session_id: PROJECT_MAIN });
		await waitFor(() => !running(server.pid), 'the server stopped');
	});

	test('a plan session in a project ending stops it as today', async () => {
		const w = world('end-plan');
		const server = hookStartedServer(w.hooks);
		await w.hookAsync('session-end.ts', { session_id: ALPHA });
		await waitFor(() => !running(server.pid), 'the server stopped');
	});
});

describe('the improvements line', () => {
	const prompt = (sessionId: string) => ({ session_id: sessionId, prompt: 'hi' });
	const LINE = /^improvements: .*$/m;
	// A stand-in that answers /api/health, so SessionStart finds the dashboard up and starts nothing.
	let stub: ReturnType<typeof Bun.serve> | undefined;
	let port = 0;
	beforeAll(async () => {
		port = await freePort();
		stub = Bun.serve({ port, hostname: '127.0.0.1', fetch: () => new Response('{}') });
	});
	afterAll(() => stub?.stop(true));
	const ticket = (improves = 'imp-1') => `---\nkind: ticket\ntitle: Secret ticket title\nimproves: [${improves}]\n---\nbody`;

	/** Project apd with four improvement tasks: imp-1 waits on its pending ticket, imp-2 is approved (pickup), imp-3 approved and running, imp-4 rejected (discarded). */
	function improvementWorld(name: string) {
		const w = world(name);
		const dir = path.join(w.base, 'projects', 'apd');
		for (const folder of ['pending', 'pickup', 'done']) mkdirSync(path.join(dir, folder), { recursive: true });
		const task = (id: string, ticketId: string, status = 'pending') => ({ id, status, kind: 'improvement', improvement: { ticket: ticketId, cause: 'c', source: 'alpha', rule: '', decision: null } });
		writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [task('imp-1', 'tk-waiting'), task('imp-2', 'tk-ready'), task('imp-3', 'tk-running', 'running'), task('imp-4', 'tk-rejected')] }));
		writeFileSync(path.join(dir, 'pending', 'tk-waiting.md'), ticket());
		writeFileSync(path.join(dir, 'pickup', 'tk-ready.md'), ticket());
		writeFileSync(path.join(dir, 'pickup', 'tk-running.md'), ticket());
		writeFileSync(path.join(dir, 'done', 'tk-rejected.md'), '---\nkind: ticket\ntitle: Gone\nimproves: [imp-4]\noutcome: discarded\n---\nbody');
		return { w, dir };
	}

	test('session start and the reminder show the counts to the project main session, and the reminder repeats the line only when it changes', async () => {
		const { w, dir } = improvementWorld('improvements');
		const first = w.hook('remind.ts', prompt(PROJECT_MAIN)).stdout;
		assert.equal(first.match(LINE)?.[0], "improvements: 1 waiting on the user's ticket, 1 approved and ready (plan.ts --project apd start <task>), 1 running, 1 rejected");
		assert.doesNotMatch(first.match(LINE)?.[0] ?? '', /Secret ticket title|tk-/, 'counts only: no title or ticket id');
		assert.doesNotMatch(w.hook('remind.ts', prompt(PROJECT_MAIN)).stdout, LINE, 'unchanged: not repeated');
		rmSync(path.join(dir, 'pending', 'tk-waiting.md'));
		writeFileSync(path.join(dir, 'pickup', 'tk-waiting.md'), ticket());
		assert.equal(w.hook('remind.ts', prompt(PROJECT_MAIN)).stdout.match(LINE)?.[0], "improvements: 0 waiting on the user's ticket, 2 approved and ready (plan.ts --project apd start <task>), 1 running, 1 rejected");
		const start = await w.hookAsync('session-start.ts', { session_id: PROJECT_MAIN }, { DASHBOARD_PORT: String(port) });
		assert.match(start.stdout, /^Waiting across them: .*\nimprovements: 0 waiting/m);
	});

	test('a task the user rejected by click is only counted, with no command for the session', () => {
		const { w, dir } = improvementWorld('improvements-rejected');
		writeFileSync(path.join(dir, 'done', 'tk-rejected.md'), '---\nkind: ticket\ntitle: Gone\ntrace: tr_rejected0001\nimproves: [imp-4]\noutcome: discarded\n---\nbody');
		const line = w.hook('remind.ts', prompt(PROJECT_MAIN)).stdout.match(LINE)?.[0] ?? '';
		assert.match(line, /1 rejected$/);
		assert.doesNotMatch(line, /run now|improve\.ts reject/);
	});

	test('a project with no improvement tasks, and every other session, get no line', () => {
		const plain = world('improvements-none');
		assert.doesNotMatch(plain.hook('remind.ts', prompt(PROJECT_MAIN)).stdout, LINE);
		const { w } = improvementWorld('improvements-others');
		assert.doesNotMatch(w.hook('remind.ts', prompt(ALPHA)).stdout, LINE);
		assert.doesNotMatch(w.hook('remind.ts', prompt(LOOSE)).stdout, LINE);
	});
});

describe('SessionStart in the repos of a project', () => {
	const MAIN = '55555555-aaaa-bbbb-cccc-000000000005';
	const start = (world: ReturnType<typeof repoWorld>, from: string, sessionId = STRANGER) =>
		world.run('hooks/session-start.ts', [], from, { input: JSON.stringify({ session_id: sessionId }), extra: { DASHBOARD_HEADLESS_SESSION: '1' } });
	const overviewHead = `[dashboard] Project "terra" (Terrarium), read-only: this session is not registered (${hookCommand('remind')} --status says who is).`;

	test('a fresh session in a member repo gets the read-only overview and the context block with its own repo marked', () => {
		const world = repoWorld(tmp, 'start-member');
		const out = start(world, 'fe');
		assert.equal(out.status, 0);
		assert.deepEqual(out.stdout.trimEnd().split('\n'), [
			overviewHead,
			'- alpha "Alpha" (active, 0/0 done): no plan session | tasks: 0 running, 0 ready, 0 waiting on review | 0 to review, 0 in pickup',
			'Waiting across them: 0 to review, 0 in pickup (pending.ts --plan <id> list).',
			`[dashboard] Project "terra" spans 3 repos: workspace ${world.repos.workspace} (home), fe ${world.repos.fe} (you are in fe), server ${world.repos.server}.`,
			'Read first: fe/AGENTS.md.',
			"Name each task's and review item's repo with --repo <name>.",
		]);
	});

	test('a fresh session in the home repo gets it too, marked as home and as its own', () => {
		const world = repoWorld(tmp, 'start-home');
		const lines = start(world, 'workspace').stdout.trimEnd().split('\n');
		assert.equal(lines[0], overviewHead);
		assert.match(lines.join('\n'), /workspace \S+ \(home\) \(you are in workspace\), fe /);
	});

	test('a fresh session outside every repo of the project gets nothing', () => {
		const world = repoWorld(tmp, 'start-outside');
		assert.equal(start(world, path.join(world.root, 'elsewhere')).stdout, '');
	});

	test('a project with no repos reaches a fresh session in the home with the overview and no context block', () => {
		const world = repoWorld(tmp, 'start-single', { listRepos: false });
		const lines = start(world, 'workspace').stdout.trimEnd().split('\n');
		assert.equal(lines[0], overviewHead);
		assert.doesNotMatch(lines.join('\n'), /spans|--repo/);
		assert.equal(start(world, 'fe').stdout, '', 'a repo the project does not list is not in it');
	});

	test('past two projects, the rest get one line each', () => {
		const world = repoWorld(tmp, 'start-many', { listRepos: false });
		for (const id of ['aaa', 'bbb']) createProject(world.data, { id, title: id.toUpperCase(), ...CALLER });
		const lines = start(world, 'workspace').stdout.trimEnd().split('\n');
		assert.equal(lines.filter((line) => line.includes('read-only')).length, 3);
		assert.equal(lines.at(-1), `[dashboard] Project "terra" (Terrarium), 1 plan(s), read-only: this session is not registered (${hookCommand('remind')} --status says who is).`);
	});

	test('a registered main session keeps its lines and gains the context block; a project with no repos is unchanged', () => {
		const world = repoWorld(tmp, 'start-registered');
		writeTestRegistry(path.join(world.data, '.runtime'), { plans: {}, projects: { terra: { sessionId: MAIN, terminal: null } }, workers: [] });
		const lines = start(world, 'server', MAIN).stdout.trimEnd().split('\n');
		assert.match(lines[0] ?? '', /^\[dashboard\] You are the main session of project "terra" \(Terrarium\)\. You coordinate its plans/);
		assert.doesNotMatch(lines.join('\n'), /read-only/);
		assert.equal(lines.at(-3), `[dashboard] Project "terra" spans 3 repos: workspace ${world.repos.workspace} (home), fe ${world.repos.fe}, server ${world.repos.server} (you are in server).`);

		const plain = repoWorld(tmp, 'start-registered-plain', { listRepos: false });
		writeTestRegistry(path.join(plain.data, '.runtime'), { plans: {}, projects: { terra: { sessionId: MAIN, terminal: null } }, workers: [] });
		assert.doesNotMatch(start(plain, 'workspace', MAIN).stdout, /spans|--repo/);
	});
});
