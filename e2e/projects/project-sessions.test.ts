// A project's main session and the plan sessions under it, through the real entry points: `remind.ts --register-main --project`, one session
// holding one role, a plan session naming its project, the reminders and the takeover hint following mainSessionFor, the CLIs that show or keep
// the registry, and the server routes that message the session handling a plan (nudge, Complete, Send to agent now). The rules alone are in
// packages/core/test/projects/project-sessions.test.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { registeringAs } from '@agent-planner/test-support/register-env.ts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { STALE_AFTER_MS, readRegistry } from '@agent-planner/core/storage/sessions.ts';
import type { ChildProcess } from 'node:child_process';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody, parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { FakeCall } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { afterGap } from '@agent-planner/test-support/timing.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { PlansResponse, StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-sessions-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const PROJECT_MAIN = '22222222-aaaa-bbbb-cccc-000000000002';
const ALPHA_SESSION = '11111111-aaaa-bbbb-cccc-000000000001';
const NEWCOMER = '44444444-aaaa-bbbb-cccc-000000000004';
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };

/** A data folder with plans alpha, beta and loose, alpha and beta in project apd. */
function dataFolder(): string {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	for (const id of ['alpha', 'beta', 'loose']) createPlan(base, { id, title: `${id[0]?.toUpperCase()}${id.slice(1)}` });
	createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
	addPlans(base, 'apd', ['alpha', 'beta'], CALLER);
	return base;
}

describe('hooks and CLIs', () => {
	const base = dataFolder();
	const hooks = path.join(base, '.runtime');
	const transcripts = path.join(base, 'transcripts');
	const tmuxDir = path.join(base, 'tmux');
	mkdirSync(path.join(transcripts, 'p1'), { recursive: true });
	mkdirSync(tmuxDir, { recursive: true });
	const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: transcripts, CLAUDE_CODE_SESSION_ID: '', DASHBOARD_TMUX_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-tmux.ts'), DASHBOARD_CLAUDE_BIN: 'claude-x', DASHBOARD_REPO_ROOT: base, FAKE_TMUX_DIR: tmuxDir, FAKE_LOG: path.join(base, 'tmux.log') };
	const run = (script: string, args: string[], input = '{}') => spawnSync(process.execPath, [path.join(dashboardDir, script), ...args], { input, encoding: 'utf8', env: registeringAs(args, env) });
	const remind = (args: string[], input?: string) => run('apps/hooks/remind.ts', args, input);
	const prompt = (sessionId: string, text = 'hi') => JSON.stringify({ session_id: sessionId, prompt: text });
	const transcript = (sessionId: string, ageMs = 0) => {
		const file = path.join(transcripts, 'p1', `${sessionId}.jsonl`);
		writeFileSync(file, '{}');
		const when = new Date(Date.now() - ageMs);
		utimesSync(file, when, when);
	};
	const projectEntry = () => readRegistry(hooks).projects.apd?.sessionId;

	test('--register-main --project registers the project main session; an unknown project or two owners are usage errors', () => {
		assert.equal(remind(['--register-main', '--project', 'nope', PROJECT_MAIN]).status, 2);
		assert.equal(remind(['--register-main', '--project', 'apd', '--plan', 'alpha', PROJECT_MAIN]).status, 2);
		transcript(PROJECT_MAIN);
		const registered = remind(['--register-main', '--project', 'apd', PROJECT_MAIN]);
		assert.equal(registered.status, 0, registered.stderr);
		assert.match(registered.stdout, /registered 22222222-.* as the main session of project "apd"/);
		assert.equal(projectEntry(), PROJECT_MAIN);
		assert.deepEqual(readRegistry(hooks).plans, {});
		const status = parseJson<{ projects: Record<string, { sessionId: string; state: string } | null> }>(remind(['--status']).stdout);
		assert.equal(status.projects.apd?.state, 'alive');
	});

	test('one session, one role: the project main session cannot also be a plan session', () => {
		const refused = remind(['--register-main', '--plan', 'alpha', PROJECT_MAIN]);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /this session is already the main session of project "apd": one session holds one role/);
	});

	test('a plan session of a plan in the project records the project and names its main session; the project entry stays', () => {
		transcript(ALPHA_SESSION);
		const registered = remind(['--register-main', '--plan', 'alpha', ALPHA_SESSION]);
		assert.equal(registered.status, 0, registered.stderr);
		assert.match(registered.stdout, /plan "alpha" is in project "apd": this is its plan session, directed by the project's main session 22222222\. Report to it with SendMessage/);
		assert.equal(readRegistry(hooks).plans.alpha?.project, 'apd');
		assert.equal(projectEntry(), PROJECT_MAIN);
		assert.match(remind(['--register-main', '--project', 'apd', ALPHA_SESSION]).stderr, /already the plan session of plan "alpha"/);
	});

	test('reminders follow mainSessionFor: a live plan session keeps its plan, a stale one hands it back to the project main session', () => {
		const projectReminder = remind([], prompt(PROJECT_MAIN)).stdout;
		assert.match(projectReminder, /\[dashboard sync: plan "beta"\]/);
		assert.doesNotMatch(projectReminder, /plan "alpha"/);
		assert.match(remind([], prompt(ALPHA_SESSION)).stdout, /\[dashboard sync: plan "alpha"\]/);
		assert.match(run('apps/cli/plans.ts', ['list']).stdout, /^alpha {2}Alpha {2}\[project apd\] {2}\| main 11111111 \(alive\)$/m);
		transcript(ALPHA_SESSION, STALE_AFTER_MS + 60000);
		// The compact part of another plan shows only when something waits there.
		writeFileSync(path.join(extraPlanDir(base, 'beta'), 'pickup', '20261123-review-beta.md'), '---\nkind: review\ntitle: Beta item\n---\nbody');
		const handedBack = remind([], prompt(PROJECT_MAIN)).stdout;
		assert.match(handedBack, /\[dashboard sync: plan "alpha"\]/);
		assert.match(handedBack, /\[dashboard sync: plan "beta", another plan you handle\]/);
		assert.match(handedBack, /20261123-review-beta: Beta item/);
		rmSync(path.join(extraPlanDir(base, 'beta'), 'pickup', '20261123-review-beta.md'));
		assert.match(remind([], prompt(ALPHA_SESSION)).stdout, /\[dashboard sync: plan "alpha"\]/, 'a plan session that prompts is alive by definition: it handles its plan again');
		const listed = run('apps/cli/plans.ts', ['list']).stdout;
		assert.match(listed, /^alpha {2}Alpha {2}\[project apd\] {2}\| project apd's main 22222222 \(alive\)$/m);
		assert.match(listed, /^loose {2}Loose {2}\| no main session registered$/m);
		assert.match(run('apps/cli/projects.ts', ['show', 'apd']).stdout, /\| main 22222222 \(alive\)$/m);
	});

	test('the takeover hint names a project without a live main session and the loose plans, never a plan its project handles', () => {
		const hint = remind([], prompt(NEWCOMER)).stdout;
		assert.match(hint, /--register-main --plan loose/);
		assert.doesNotMatch(hint, /--register-main --project apd|--plan alpha|--plan beta/);
		transcript(PROJECT_MAIN, STALE_AFTER_MS + 60000);
		assert.match(remind([], prompt(NEWCOMER)).stdout, /--register-main --project apd {3}# previous main session of this project is gone\/stale/);
		transcript(PROJECT_MAIN);
	});

	test('every writer keeps projects: the worker marker, session.ts start, plans.ts delete', () => {
		const worker = '55555555-aaaa-bbbb-cccc-000000000005';
		assert.equal(remind([], prompt(worker, 'You are a dispatched worker. orca orchestration send ...')).stdout, '');
		assert.ok(readRegistry(hooks).workers.includes(worker));
		assert.equal(projectEntry(), PROJECT_MAIN, 'after the worker marker');
		const started = run('apps/cli/session.ts', ['start', '--plan', 'beta']);
		assert.equal(started.status, 0, started.stderr);
		assert.equal(readRegistry(hooks).plans.beta?.project, 'apd', 'session.ts names the project of a plan session');
		assert.equal(projectEntry(), PROJECT_MAIN, 'after session.ts start');
		const deleted = run('apps/cli/plans.ts', ['delete', 'loose', '--yes', '--trace', 'new', '--session', 'sess-1']);
		assert.equal(deleted.status, 0, deleted.stderr);
		assert.equal(projectEntry(), PROJECT_MAIN, 'after plans.ts delete');
	});

	test('projects.ts delete is refused while the project main session is alive, and drops its registry entry', () => {
		const projects = (...args: string[]) => run('apps/cli/projects.ts', [...args, '--trace', 'new', '--session', 'sess-1']);
		const refused = projects('delete', 'apd', '--yes');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /its main session is alive: stop it first/);
		transcript(PROJECT_MAIN, STALE_AFTER_MS + 60000);
		assert.equal(projects('delete', 'apd', '--yes').status, 0);
		assert.equal(readRegistry(hooks).projects.apd, undefined);
		assert.equal(readRegistry(hooks).plans.beta?.sessionId !== undefined, true, 'the plan sessions stay');
	});
});

describe('the server messages the session that handles the plan', async () => {
	// alpha: no plan session (its project main session handles it); beta: a live plan session; gamma: a plan session that went stale.
	const HANDLES = { project: 'term_00000000-0000-4000-8000-000000000001', beta: 'term_00000000-0000-4000-8000-000000000002', gamma: 'term_00000000-0000-4000-8000-000000000003' };
	const SESSIONS = { project: PROJECT_MAIN, beta: '66666666-aaaa-bbbb-cccc-000000000006', gamma: '77777777-aaaa-bbbb-cccc-000000000007' };
	const base = mkdtempSync(path.join(tmp, 'srv-'));
	const hooks = path.join(base, '.runtime');
	const transcripts = path.join(base, 'transcripts', 'p1');
	const fakeLog = path.join(base, 'orca-calls.log');
	const fileOf = (sessionId: string) => path.join(transcripts, `${sessionId}.jsonl`);
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
	const post = (route: string, body: Record<string, unknown>) => fetch(`${origin}${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
	const sends = () => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')).filter((call) => call[1] === 'send' && call.includes('--text')) : []);
	/** The one message sent since `before` sends: [the terminal it went to, its text]. */
	const sentSince = (before: number): [string, string] => {
		const fresh = sends().slice(before);
		assert.equal(fresh.length, 1, `one message, got ${JSON.stringify(fresh)}`);
		const call = defined(fresh[0], 'the send');
		return [String(call[call.indexOf('--terminal') + 1]), String(call[call.indexOf('--text') + 1])];
	};
	let child: ChildProcess | undefined;

	beforeAll(async () => {
		mkdirSync(transcripts, { recursive: true });
		for (const id of ['alpha', 'beta', 'gamma', 'delta']) {
			const dir = createPlan(base, { id, title: id });
			writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: 't-1', title: 'Task', status: 'pending' }], findings: [], log: [] }));
			writeFileSync(path.join(dir, 'pickup', '20261123-review-waiting.md'), '---\nkind: review\ntitle: Waiting\ntrace: tr_waiting0001\n---\nbody');
			writeFileSync(path.join(dir, 'pending', '20261123-review-approve.md'), '---\nkind: review\ntitle: Approve\ntrace: tr_approve0001\n---\nbody');
		}
		createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
		addPlans(base, 'apd', ['alpha', 'beta', 'gamma'], CALLER);
		for (const sessionId of Object.values(SESSIONS)) writeFileSync(fileOf(sessionId), '{}\n');
		const old = new Date(Date.now() - STALE_AFTER_MS - 60000);
		utimesSync(fileOf(SESSIONS.gamma), old, old);
		writeTestRegistry(hooks, {
			plans: { beta: { sessionId: SESSIONS.beta, terminal: HANDLES.beta, project: 'apd' }, gamma: { sessionId: SESSIONS.gamma, terminal: HANDLES.gamma, project: 'apd' } },
			projects: { apd: { sessionId: SESSIONS.project, terminal: HANDLES.project } },
			workers: [],
		});
		const terminals = Object.values(HANDLES).map((handle, index) => ({ handle, tabId: `aaaaaaaa-0000-0000-0000-00000000000${index}`, leafId: `bbbbbbbb-0000-0000-0000-00000000000${index}`, writable: true, preview: '' }));
		const perHandle = { [HANDLES.project]: fileOf(SESSIONS.project), [HANDLES.beta]: fileOf(SESSIONS.beta), [HANDLES.gamma]: fileOf(SESSIONS.gamma) };
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: path.dirname(transcripts), DASHBOARD_REPO_ROOT: base, DASHBOARD_ORCA_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts'), DASHBOARD_CONFIRM_MS: '600', FAKE_LOG: fakeLog, FAKE_TERMINALS: JSON.stringify(terminals), FAKE_TRANSCRIPTS: JSON.stringify(perHandle) },
			stdio: 'ignore',
		});
		await waitForServer(origin);
		for (const id of ['alpha', 'beta', 'gamma', 'delta']) await waitFor(async () => (await jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=${id}`))).pending.length === 2, `the items of ${id}`);
	});
	afterAll(() => child?.kill());

	const cases = [
		{ plan: 'alpha', to: HANDLES.project, who: 'the project main session (no plan session)', owner: { kind: 'project', id: 'apd' } },
		{ plan: 'beta', to: HANDLES.beta, who: 'its live plan session', owner: { kind: 'plan', id: 'beta' } },
		{ plan: 'gamma', to: HANDLES.project, who: 'the project main session (the plan session is stale)', owner: { kind: 'project', id: 'apd' }, alsoReceived: 'alpha' },
	];

	test('the plan list says whose session handles each plan', async () => {
		const { plans } = await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`));
		for (const { plan, owner } of cases) assert.deepEqual(plans.find((entry) => entry.id === plan)?.main.owner, owner, plan);
		assert.equal(plans.find((entry) => entry.id === 'delta')?.main.state, 'none');
	});

	for (const { plan, to, who, alsoReceived } of cases) {
		test(`${plan}: nudge, Complete and Send to agent now reach ${who}`, async () => {
			const toProject = to === HANDLES.project;
			if (alsoReceived) {
				// The rate limits are the receiving session's: the project main session was just told about another plan of the project.
				const early = sends().length;
				assert.equal((await post('/api/pickup/nudge', { plan })).status, 429, `the same session as ${alsoReceived}'s, within its gap`);
				assert.equal(sends().length, early);
				await afterGap(15000);
			}
			let before = sends().length;
			const nudged = await post('/api/pickup/nudge', { plan });
			assert.equal(nudged.status, 200, await nudged.clone().text());
			const [nudgeTerminal, nudgeText] = sentSince(before);
			assert.equal(nudgeTerminal, to);
			assert.match(nudgeText, new RegExp(`\\(plan ${plan}\\)`));
			assert.equal(nudgeText.includes(`pending.ts --plan ${plan} done`), toProject, 'a project main session is always told the plan');

			before = sends().length;
			const completed = await post('/api/pending/move', { plan, to: 'close', id: '20261123-review-approve' });
			assert.equal(completed.status, 200);
			assert.equal((await jsonBody<{ notified: boolean }>(completed)).notified, true);
			const [completeTerminal, completeText] = sentSince(before);
			assert.equal(completeTerminal, to);
			assert.equal(completeText.includes(`pending.ts --plan ${plan} done 20261123-review-approve`), toProject);

			before = sends().length;
			const noted = await post('/api/comments/direct', { plan, doc: 'state:tasks:t-1', text: 'Use the old padding' });
			assert.equal(noted.status, 200);
			const [noteTerminal, noteText] = sentSince(before);
			assert.equal(noteTerminal, to);
			assert.match(noteText, new RegExp(`plan\\.ts --plan ${plan} show t-1`));
		});
	}

	test('nothing is sent for a plan in no project with no session; deleting a plan keeps the project entry', async () => {
		const before = sends().length;
		assert.equal((await post('/api/pickup/nudge', { plan: 'delta' })).status, 409);
		assert.equal(sends().length, before);
		rmSync(path.join(extraPlanDir(base, 'delta'), 'pickup', '20261123-review-waiting.md'));
		const deleted = await post('/api/plans/delete', { plan: 'delta', confirm: 'delta' });
		assert.equal(deleted.status, 200, await deleted.clone().text());
		assert.equal(readRegistry(hooks).projects.apd?.sessionId, SESSIONS.project);
		assert.ok(!existsSync(extraPlanDir(base, 'delta')));
	});
});

describe('a project\'s decisions reach its sessions', () => {
	const base = mkdtempSync(path.join(tmp, 'docs-base-'));
	for (const id of ['cart', 'loose']) createPlan(base, { id, title: id });
	createProject(base, { id: 'shop', title: 'Shop', ...CALLER });
	addPlans(base, 'shop', ['cart'], CALLER);
	const docs = path.join(base, 'projects', 'shop', 'docs');
	mkdirSync(docs, { recursive: true });
	const doc = (name: string, title: string, kind: string, target: string) => writeFileSync(path.join(docs, `${name}.md`), `---\ntitle: ${title}\nkind: ${kind}\ntarget: ${target}\n${target === 'plan' ? 'plan: cart\n' : ''}created: 2026-11-20T00:00:00Z\n---\n\nbody that is never printed\n`);
	doc('a-notes', 'Release notes', 'report', 'project');
	doc('b-payments', 'Payments go through the gateway', 'decision', 'project');
	doc('c-cart-only', 'Cart detail', 'explainer', 'plan');
	const hooks = path.join(base, '.runtime');
	const transcripts = path.join(base, 'transcripts');
	const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: transcripts, CLAUDE_CODE_SESSION_ID: '', DASHBOARD_REPO_ROOT: base };
	const remind = (args: string[], input?: string) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/hooks/remind.ts'), ...args], { input: input ?? '{}', encoding: 'utf8', env: registeringAs(args, env) });
	const transcript = (sessionId: string) => {
		mkdirSync(path.join(transcripts, 'p1'), { recursive: true });
		writeFileSync(path.join(transcripts, 'p1', `${sessionId}.jsonl`), '{}\n');
	};

	test('a session that takes the project over reads its decisions at once, decisions first, plan docs and bodies left out; its reminder names them once', () => {
		transcript(NEWCOMER);
		const registered = remind(['--register-main', '--project', 'shop', NEWCOMER]);
		assert.equal(registered.status, 0, registered.stderr);
		const lines = registered.stdout.split('\n');
		const header = lines.findIndex((line) => line.startsWith('[dashboard] Project "shop" keeps 2 doc(s) for every plan in it'));
		assert.ok(header >= 0, registered.stdout);
		assert.deepEqual(lines.slice(header + 1, header + 3), ['- b-payments: Payments go through the gateway (decision)', '- a-notes: Release notes (report)']);
		assert.doesNotMatch(registered.stdout, /Cart detail|never printed/);
		const first = remind([], JSON.stringify({ session_id: NEWCOMER, prompt: 'hi' })).stdout;
		assert.match(first, /- b-payments: Payments go through the gateway \(decision\)/);
		assert.doesNotMatch(remind([], JSON.stringify({ session_id: NEWCOMER, prompt: 'again' })).stdout, /b-payments/, 'an unchanged block is not repeated');
	});

	test('a plan session in the project gets them too; a plan in no project gets none', () => {
		transcript(ALPHA_SESSION);
		assert.match(remind(['--register-main', '--plan', 'cart', ALPHA_SESSION]).stdout, /- b-payments: Payments go through the gateway \(decision\)/);
		const loose = '55555555-aaaa-bbbb-cccc-000000000005';
		transcript(loose);
		assert.doesNotMatch(remind(['--register-main', '--plan', 'loose', loose]).stdout, /keeps \d+ doc/);
	});
});
