// improve.ts, projects.ts improvements and the start gate of plan.ts --project, run as processes in throwaway data folders: propose and each of its
// refusals, a proposal from a second data folder, list, approve and reject by click state and by the user's typed words (a synthetic transcript),
// the start and remove gates, and the look back that happens once. The rules alone are in packages/core/test/projects/improvement-propose.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { createProject, readProject } from '@agent-planner/core/storage/projects.ts';
import { userSays } from '@agent-planner/test-support/user-says.ts';
import type { ManifestTask, PlanManifest } from '@agent-planner/core/types/plans.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { parseJsonLines } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const cliDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'cli');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-improve-cli-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const MAIN = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const TICKET = '## What\n\nChange the hook line.\n\n## Why\n\nThe same slip came back twice.\n\n## How\n\n1. Edit the line.\n2. Run the eval.\n';

/** A data folder `home` with the project apd, a repo folder and a Claude config folder; every command runs inside its environment. */
function world(name: string) {
	const root = mkdtempSync(path.join(tmp, `${name}-`));
	const home = path.join(root, 'home');
	const repo = path.join(root, 'repo');
	const config = path.join(root, 'claude');
	mkdirSync(repo, { recursive: true });
	createProject(home, { id: 'apd', title: 'Agent planner', ...CALLER });
	const dir = projectDir(home, 'apd');
	const envFor = (base: string, session: string, repoDir = repo) => ({
		...process.env,
		AGENT_PLANNER_DATA: base,
		DASHBOARD_PLANS_BASE: base,
		DASHBOARD_HOOK_STATE_DIR: path.join(base, '.runtime'),
		DASHBOARD_IMPROVEMENTS_DATA: home,
		AGENT_PLANNER_PROJECT: repoDir,
		CLAUDE_PROJECT_DIR: repoDir,
		CLAUDE_PROJECTS_DIR: path.join(config, 'projects'),
		CLAUDE_CODE_SESSION_ID: session,
	});
	const run = (script: string, args: string[], env = envFor(home, MAIN)) => spawnSync(process.execPath, [path.join(cliDir, script), ...args], { encoding: 'utf8', env });
	const improve = (...args: string[]) => run('improve.ts', args);
	const ticketFile = (text = TICKET) => {
		const file = path.join(root, `ticket-${Math.random().toString(36).slice(2)}.md`);
		writeFileSync(file, text);
		return file;
	};
	const propose = (cause: string, extra: string[] = [], env = envFor(home, MAIN), text = TICKET) => {
		return run('improve.ts', ['propose', '--ticket-file', ticketFile(text), '--cause', cause, '--source', 'alpha', '--task', `Fix ${cause}`, '--trace', 'new', ...extra], env);
	};
	const manifest = (): PlanManifest => JSON.parse(readFileSync(path.join(dir, 'plan.json'), 'utf8')) as PlanManifest;
	const task = (id: string): ManifestTask => defined(manifest().tasks.find((entry) => entry.id === id), `task ${id}`);
	const store = createPendingStore({ root: dir, useDb: false });
	const project = (args: string[]) => run('plan.ts', ['--project', 'apd', ...args, '--unrelated']);
	const registerMain = () => writeTestRegistry(path.join(home, '.runtime'), { plans: {}, projects: { apd: { sessionId: MAIN } }, workers: [] });
	const ticketOf = (taskId: string) => task(taskId).improvement?.ticket ?? '';
	// The user says `text` in project apd (the ledger of this data folder); -> the id of the recorded message.
	const say = (text: string, minutes = 1) => userSays(home, 'apd', text, { minutes });
	return { root, home, repo, dir, envFor, run, improve, propose, manifest, task, store, project, registerMain, ticketOf, say };
}


describe('projects.ts improvements', () => {
	test('marks the project, shows it, and unsets another', () => {
		const w = world('mark');
		createProject(w.home, { id: 'other', title: 'Other', ...CALLER });
		const first = w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		assert.equal(first.status, 0, first.stderr);
		assert.equal(readProject(w.home, 'apd')?.takesImprovements, true);
		assert.match(w.run('projects.ts', ['show', 'apd']).stdout, /takes improvement proposals from any session/);
		const second = w.run('projects.ts', ['improvements', 'other', '--trace', 'new']);
		assert.match(second.stdout, /apd no longer does/);
		assert.equal(readProject(w.home, 'apd')?.takesImprovements, undefined);
		assert.equal(w.run('projects.ts', ['improvements', 'missing', '--trace', 'new']).status, 2);
		assert.equal(w.run('projects.ts', ['improvements', 'apd']).status, 2, 'a change needs a trace id');
	});
});

describe('improve.ts propose', () => {
	test('is refused with the projects.ts hint while no project takes improvements', () => {
		const w = world('nohome');
		const result = w.propose('a cause');
		assert.equal(result.status, 2);
		assert.match(result.stderr, /no project in .* takes improvements: .*projects\.ts improvements <project id> --trace new/);
	});

	test('writes the ticket and the tasks the way plan.ts does, and prints the ticket id, the task ids and the target', () => {
		const w = world('write');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		const result = w.run('improve.ts', ['propose', '--ticket-file', w.root + '/t.md', '--cause', 'x'], w.envFor(w.home, MAIN));
		assert.equal(result.status, 2, 'a missing ticket file is refused');
		const file = path.join(w.root, 'good.md');
		writeFileSync(file, TICKET);
		const done = w.improve('propose', '--ticket-file', file, '--cause', 'Hook line   missing', '--source', 'alpha:v-1', '--rule', 'cli:pending', '--task', 'Edit the hook', '--task', 'Add an eval case', '--trace', 'new');
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, /Open improvements \(0\):/);
		assert.match(done.stdout, /proposed imp-1, imp-2 on project apd .*ticket \d{8}-ticket-improvement-hook-line-missing/);
		const [first, second] = w.manifest().tasks;
		assert.deepEqual([first?.id, first?.status, first?.kind, first?.phase, second?.id], ['imp-1', 'waiting-user', 'improvement', 'Improvements', 'imp-2']);
		assert.deepEqual([first?.improvement?.cause, first?.improvement?.source, first?.improvement?.rule, first?.improvement?.proposedBy.repo], ['Hook line missing', 'alpha:v-1', 'cli:pending', w.repo]);
		const ticket = w.store.readItem(w.ticketOf('imp-1'));
		assert.deepEqual([ticket?.kind, ticket?.status, ticket?.improves], ['ticket', 'pending', ['imp-1', 'imp-2']]);
		assert.match(ticket?.body ?? '', /## How[\s\S]*Tasks this ticket asks about: imp-1, imp-2[\s\S]*"approve imp-1" or "reject imp-1"/);
		const state = JSON.parse(readFileSync(path.join(w.dir, 'state.json'), 'utf8')) as { tasks: { id: string; status: string }[] };
		assert.deepEqual(state.tasks.map((row) => [row.id, row.status]), [['imp-1', 'waiting-user'], ['imp-2', 'waiting-user']]);
		const history = parseJsonLines(readFileSync(path.join(w.dir, 'history.jsonl'), 'utf8')) as Record<string, unknown>[];
		assert.ok(history.some((row) => row.op === 'task.add' && row.id === 'imp-1' && row.plan === 'project:apd'));
		assert.ok(history.some((row) => row.op === 'improvement.propose'));
		assert.ok(readTraceEvents(w.dir).some((event) => event.action === 'improve.propose'));
		assert.match(w.project(['tasks']).stdout, /imp-1/);
		const listed = w.improve('list');
		assert.match(listed.stdout, /imp-1 {2}waiting, waiting-user {2}ticket \S+ {2}Hook line missing/);
	});

	test('refuses a ticket file without What, Why or How, with no text under one, or with 0 or 6 tasks', () => {
		const w = world('refuse');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		const noWhy = w.propose('c1', [], w.envFor(w.home, MAIN), '## What\n\nx\n\n## How\n\ny\n');
		assert.equal(noWhy.status, 2);
		assert.match(noWhy.stderr, /no "## Why" heading/);
		const empty = w.propose('c1', [], w.envFor(w.home, MAIN), '## What\n\nx\n\n## Why\n\n\n\n## How\n\ny\n');
		assert.match(empty.stderr, /"## Why".*no text/);
		const file = path.join(w.root, 'six.md');
		writeFileSync(file, TICKET);
		const six = ['a', 'b', 'c', 'd', 'e', 'f'].flatMap((title) => ['--task', title]);
		assert.match(w.improve('propose', '--ticket-file', file, '--cause', 'c', '--source', 'alpha', ...six, '--trace', 'new').stderr, /1 to 5 --task titles \(got 6\)/);
		assert.match(w.improve('propose', '--ticket-file', file, '--cause', 'c', '--source', 'alpha', '--trace', 'new').stderr, /1 to 5 --task titles \(got 0\)/);
		assert.match(w.improve('propose', '--ticket-file', file, '--cause', 'c', '--source', '../x', '--task', 't', '--trace', 'new').stderr, /--source/);
		assert.equal(existsSync(path.join(w.dir, 'plan.json')), false, 'every refusal left the project untouched');
	});

	test('a cause an open or rejected improvement holds is refused unless --new-evidence is given, which adds a What is new section', () => {
		const w = world('dupe');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		assert.equal(w.propose('The Hook   is missing').status, 0);
		const again = w.propose('the hook is MISSING');
		assert.equal(again.status, 1);
		assert.match(again.stderr, /already open as imp-1.*--new-evidence/);
		assert.match(again.stdout, /Open improvements \(1\):/, 'the listing comes first');
		assert.equal(w.manifest().tasks.length, 1);
		const withEvidence = w.propose('the hook is missing', ['--new-evidence', 'seen again in plan beta']);
		assert.equal(withEvidence.status, 0, withEvidence.stderr);
		assert.equal(w.task('imp-2').status, 'waiting-user');
		assert.match(w.store.readItem(w.ticketOf('imp-2'))?.body ?? '', /## What is new\n\nseen again in plan beta/);
		assert.equal(w.store.discard(w.ticketOf('imp-1')).ok, true);
		assert.match(w.propose('a different cause').stdout, /Rejected improvements \(1\):/);
		const rejectedAgain = w.propose('The hook is missing', ['--new-evidence', 'x']);
		assert.equal(rejectedAgain.status, 0, 'new evidence lets a repeat through');
	});

	test('a sixth waiting ticket from the same repo is refused, another repo is not', () => {
		const w = world('cap');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		for (const index of [1, 2, 3, 4, 5]) assert.equal(w.propose(`cause number ${index}`).status, 0);
		const sixth = w.propose('cause number 6');
		assert.equal(sixth.status, 1);
		assert.match(sixth.stderr, /5 tickets from .* are still waiting on the user/);
		assert.deepEqual(w.manifest().tasks.map((entry) => entry.id), ['imp-1', 'imp-2', 'imp-3', 'imp-4', 'imp-5']);
		const elsewhere = path.join(w.root, 'repo-two');
		assert.equal(w.propose('cause number 6', [], w.envFor(w.home, MAIN, elsewhere)).status, 0);
		assert.equal(w.task('imp-6').improvement?.proposedBy.repo, elsewhere);
	});

	test('a proposal from a second data folder lands in the home project; --project names a project of the session\'s own folder', () => {
		const w = world('second');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		const other = path.join(w.root, 'other-data');
		createProject(other, { id: 'mine', title: 'Mine', ...CALLER });
		const elsewhere = path.join(w.root, 'another-repo');
		const env = w.envFor(other, OTHER, elsewhere);
		const landed = w.propose('from far away', [], env);
		assert.equal(landed.status, 0, landed.stderr);
		assert.equal(w.task('imp-1').improvement?.proposedBy.repo, elsewhere);
		assert.equal(readdirTasks(other), 0, 'nothing was written into the session\'s own folder');
		const own = w.propose('for my own project', ['--project', 'mine'], env);
		assert.equal(own.status, 0, own.stderr);
		assert.equal(readdirTasks(other), 1);
		assert.equal(w.manifest().tasks.length, 1, 'and the home project did not gain it');
		assert.match(w.propose('x', ['--project', 'nope'], env).stderr, /unknown project "nope"/);
	});
});

function readdirTasks(base: string): number {
	try {
		return (JSON.parse(readFileSync(path.join(projectDir(base, 'mine'), 'plan.json'), 'utf8')) as PlanManifest).tasks.length;
	} catch {
		return 0;
	}
}

describe('improve.ts approve and reject', () => {
	test('only the registered main session of the project may run them', () => {
		const w = world('who');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		w.propose('c');
		const unregistered = w.improve('approve', 'imp-1', '--trace', 'new');
		assert.equal(unregistered.status, 2);
		assert.match(unregistered.stderr, /only the main session of project apd may approve.*no session is registered/);
		w.registerMain();
		const other = w.run('improve.ts', ['approve', 'imp-1', '--trace', 'new'], w.envFor(w.home, OTHER));
		assert.equal(other.status, 2);
		assert.match(other.stderr, /only the main session of project apd/);
	});

	test('while autopilot is on, approve takes a waiting ticket; Reopen withdraws the approval and its tasks are held again', () => {
		const w = world('autopilot');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		w.registerMain();
		w.propose('first');
		w.propose('guarded', [], w.envFor(w.home, MAIN), TICKET.replace('Change the hook line.', 'Change the guard of the hook line.'));
		const nonce = 'd'.repeat(32);
		const since = new Date().toISOString();
		mkdirSync(path.join(w.home, '.runtime', 'autopilot'), { recursive: true });
		writeFileSync(path.join(w.home, '.runtime', 'autopilot', 'apd.json'), JSON.stringify({ v: 1, on: true, since, nonce, plan: '', takes: [] }));
		appendFileSync(path.join(w.dir, 'trace.jsonl'), `${JSON.stringify({ at: since, trace: 'tr_abcdefgh1', plan: null, actor: 'user', session: null, action: 'autopilot.on', target: 'project:apd', detail: `nonce ${nonce}` })}\n`);
		const approved = w.improve('approve', 'imp-1', '--trace', 'new');
		assert.equal(approved.status, 0, approved.stderr);
		assert.match(approved.stdout, /imp-1: approved \(approved by autopilot.*eval before and after joins the next Complete session wrap-up/);
		assert.equal(w.task('imp-1').improvement?.decision?.by, 'autopilot');
		const ticket = w.ticketOf('imp-1');
		assert.equal(w.store.readItem(ticket)?.outcome, 'autopilot');
		const switchFile = () => JSON.parse(readFileSync(path.join(w.home, '.runtime', 'autopilot', 'apd.json'), 'utf8')) as { takes: { item: string; plan: string; kind: string; task: string; reopened?: true }[] };
		assert.deepEqual(switchFile().takes.map((take) => [take.item, take.plan, take.kind, take.task]), [[ticket, 'apd', 'ticket', 'imp-1']]);
		assert.equal(w.project(['start', 'imp-1', '--main', '--trace', 'new']).status, 0, 'an approved ticket lets its task start');
		// A ticket about a guard is security: it waits.
		const guarded = w.improve('approve', 'imp-2', '--trace', 'new');
		assert.equal(guarded.status, 1);
		assert.match(guarded.stderr, /waits for the user: the word "guard/);
		// The user's Reopen (Move back to review), as the server does it: the ticket is waiting again and its take is marked reopened.
		assert.equal(w.store.moveToReview(ticket).ok, true);
		const file = switchFile();
		writeFileSync(path.join(w.home, '.runtime', 'autopilot', 'apd.json'), JSON.stringify({ ...file, takes: file.takes.map((take) => ({ ...take, reopened: true })) }));
		const held = w.project(['finish', 'imp-1', 'done', '--trace', 'new']);
		assert.notEqual(held.status, 0, 'a withdrawn approval holds the task');
		const again = w.improve('approve', 'imp-1', '--trace', 'new');
		assert.equal(again.status, 1);
		assert.match(again.stderr, /withdrew it/);
	});

	// The user's switch on for project apd, as the server writes it (the file and its trace event).
	function switchOn(w: ReturnType<typeof world>): void {
		const nonce = 'd'.repeat(32);
		const since = new Date().toISOString();
		mkdirSync(path.join(w.home, '.runtime', 'autopilot'), { recursive: true });
		writeFileSync(path.join(w.home, '.runtime', 'autopilot', 'apd.json'), JSON.stringify({ v: 1, on: true, since, nonce, plan: '', takes: [] }));
		appendFileSync(path.join(w.dir, 'trace.jsonl'), `${JSON.stringify({ at: since, trace: 'tr_abcdefgh1', plan: null, actor: 'user', session: null, action: 'autopilot.on', target: 'project:apd', detail: `nonce ${nonce}` })}\n`);
	}

	test('propose while autopilot is on approves a ticket autopilot may take, with the same record as approve (apd-propose-autopilot-check)', () => {
		const w = world('propose-takes');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		switchOn(w);
		const proposed = w.propose('first');
		assert.equal(proposed.status, 0, proposed.stderr);
		assert.match(proposed.stdout, /imp-1: approved \(approved by autopilot/);
		const ticket = w.ticketOf('imp-1');
		assert.equal(w.task('imp-1').improvement?.decision?.by, 'autopilot');
		assert.equal(w.store.readItem(ticket)?.outcome, 'autopilot');
		const switchFile = JSON.parse(readFileSync(path.join(w.home, '.runtime', 'autopilot', 'apd.json'), 'utf8')) as { takes: { item: string; kind: string; task: string }[] };
		assert.deepEqual(switchFile.takes.map((take) => [take.item, take.kind, take.task]), [[ticket, 'ticket', 'imp-1']]);
		assert.equal(w.project(['start', 'imp-1', '--main', '--trace', 'new']).status, 0, 'the approved ticket lets its task start');
	});

	test('propose while autopilot is on records why a ticket autopilot may not take waits (rule and verdict), and still proposes it', () => {
		const w = world('propose-waits');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		switchOn(w);
		const proposed = w.propose('guarded', [], w.envFor(w.home, MAIN), TICKET.replace('Change the hook line.', 'Change the guard of the hook line.'));
		assert.equal(proposed.status, 0, proposed.stderr);
		assert.match(proposed.stdout, /waits for the user: the word "guard/);
		const file = readFileSync(path.join(w.dir, 'pending', `${w.ticketOf('imp-1')}.md`), 'utf8');
		assert.match(file, /\nautopilotWaited: .*guard/);
		assert.match(file, /\nautopilotWaitedRule: \S+\n/);
		assert.match(file, /\nautopilotWaitedVerdict: \S+\n/);
		assert.equal(w.task('imp-1').improvement?.decision, undefined);
	});

	test('propose with autopilot off records nothing about autopilot', () => {
		const w = world('propose-off');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		const proposed = w.propose('first');
		assert.equal(proposed.status, 0, proposed.stderr);
		assert.doesNotMatch(proposed.stdout, /autopilot/);
		assert.doesNotMatch(readFileSync(path.join(w.dir, 'pending', `${w.ticketOf('imp-1')}.md`), 'utf8'), /autopilotWaited/);
	});

	test('without --user-msg they only record what the user did by click: approve needs pickup, reject needs a discard', () => {
		const w = world('click');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		w.registerMain();
		w.propose('first');
		w.propose('second');
		const waiting = w.improve('approve', 'imp-1', '--trace', 'new');
		assert.equal(waiting.status, 1);
		assert.match(waiting.stderr, /still waiting for the user.*click Approve or Reject/);
		assert.equal(w.improve('reject', 'imp-2', '--trace', 'new').status, 1);
		assert.equal(w.store.moveToPickup(w.ticketOf('imp-1')).ok, true);
		const approved = w.improve('approve', 'imp-1', '--trace', 'new');
		assert.equal(approved.status, 0, approved.stderr);
		assert.match(approved.stdout, /imp-1: approved \(the user's Approve click\)/);
		assert.equal(w.task('imp-1').improvement?.decision?.by, 'click');
		assert.match(w.improve('approve', 'imp-1', '--trace', 'new').stdout, /already recorded/);
		assert.equal(w.improve('reject', 'imp-1', '--trace', 'new').status, 1, 'an approved ticket is not rejected without the user');
		assert.equal(w.store.discard(w.ticketOf('imp-2')).ok, true);
		const rejected = w.improve('reject', 'imp-2', '--trace', 'new');
		assert.equal(rejected.status, 0, rejected.stderr);
		assert.deepEqual([w.task('imp-2').status, w.task('imp-2').outcome, w.task('imp-2').improvement?.decision?.verdict], ['draft', 'rejected by the user: Reject click', 'rejected']);
		assert.match(w.improve('list').stdout, /imp-2 {2}rejected, draft/);
	});

	test('with --user-msg, a message of the user\'s written after the ticket and naming it archives the ticket in chat and records the decision', () => {
		const w = world('chat');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		w.registerMain();
		w.propose('approve me');
		w.propose('reject me');
		const approve = w.say('please approve imp-1 now, it looks right');
		const approved = w.improve('approve', 'imp-1', '--user-msg', approve, '--trace', 'new');
		assert.equal(approved.status, 0, approved.stderr);
		const ticket = w.store.readItem(w.ticketOf('imp-1'));
		assert.deepEqual([ticket?.status, ticket?.outcome, ticket?.reason], ['done', 'approved-in-chat', 'please approve imp-1 now, it looks right']);
		assert.deepEqual([w.task('imp-1').improvement?.decision?.by, w.task('imp-1').improvement?.decision?.words], ['chat', 'please approve imp-1 now, it looks right']);
		assert.equal(w.project(['start', 'imp-1', '--trace', 'new']).status, 0, 'the gate lets an approved-in-chat task start');
		// One message decides once: the same id cannot decide another ticket.
		assert.match(w.improve('reject', 'imp-2', '--user-msg', approve, '--trace', 'new').stderr, /did not name the improvement/);
		// A message that holds a negation never counts, so the second one is refused even though the user typed it.
		const negated = w.improve('reject', 'imp-2', '--user-msg', w.say('reject imp-2, we do not want it'), '--trace', 'new');
		assert.equal(negated.status, 1);
		assert.match(negated.stderr, /negation/);
		const rejected = w.improve('reject', 'imp-2', '--user-msg', w.say('reject imp-2 please'), '--trace', 'new');
		assert.equal(rejected.status, 0, rejected.stderr);
		assert.deepEqual([w.store.readItem(w.ticketOf('imp-2'))?.outcome, w.task('imp-2').status, w.task('imp-2').outcome], ['rejected-in-chat', 'draft', 'rejected by the user: reject imp-2 please']);
		assert.match(w.project(['start', 'imp-2', '--trace', 'new']).stderr, /was rejected by the user/);
	});

	test('a message that is not recorded, was written before the ticket, does not name it or is too short is refused and changes nothing', () => {
		const w = world('forged');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		w.registerMain();
		w.propose('forge me');
		const attempt = (msg: string) => w.improve('approve', 'imp-1', '--user-msg', msg, '--trace', 'new');
		// Since the words ledger (90f4df5d): the CLI never creates the ledger's key, so before any message is recorded the refusal says the dashboard has recorded none; it still refuses.
		assert.match(attempt('m_zzzzzzzzzzzz').stderr, /no message m_zzzzzzzzzzzz was recorded|has not recorded any message of the user's yet/, 'no such message');
		assert.match(attempt(w.say('approve imp-1 right now', -60)).stderr, /before the last change|older than 30 minutes/);
		assert.match(attempt(w.say('go ahead and approve the improvement now')).stderr, /did not name the improvement/);
		assert.equal(w.store.readItem(w.ticketOf('imp-1'))?.status, 'pending');
		assert.equal(w.task('imp-1').improvement?.decision, undefined);
		assert.equal(attempt(w.say('yes')).status, 1, 'too short to prove anything');
		assert.match(w.improve('approve', 'imp-1', '--user-said', 'words nobody recorded', '--trace', 'new').stderr, /no message of the user in the last 30 minutes/);
	});
});

describe('the start gate of plan.ts --project', () => {
	test('start, set running, set done and finish are refused while the ticket waits, pass once it is in pickup, and are refused again after a discard', () => {
		const w = world('gate');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		w.propose('gate me');
		for (const args of [['start', 'imp-1'], ['set', 'imp-1', 'running', 'go'], ['set', 'imp-1', 'done', 'done'], ['finish', 'imp-1', 'done']]) {
			const refused = w.project([...args, '--trace', 'new']);
			assert.equal(refused.status, 2, args.join(' '));
			assert.match(refused.stderr, /improvement imp-1 cannot (start|finish): its ticket \S+ is waiting for the user: .*Approve or Reject/);
		}
		assert.equal(w.task('imp-1').status, 'waiting-user');
		assert.equal(w.project(['set', 'imp-1', 'draft', 'parked', '--trace', 'new']).status, 0, 'other statuses are not gated');
		const ticketId = w.ticketOf('imp-1');
		appendFileSync(path.join(w.dir, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c1', doc: `pending:${ticketId}`, whole: true, text: 'only change the hook line, nothing else', at: new Date().toISOString() })}\n`);
		assert.equal(w.store.moveToPickup(ticketId).ok, true);
		const started = w.project(['start', 'imp-1', '--trace', 'new']);
		assert.equal(started.status, 0, started.stderr);
		assert.match(started.stdout, new RegExp(`improvement imp-1: ticket ${ticketId} was approved`));
		assert.match(started.stdout, /\(1\):\n {2}\[open\] only change the hook line, nothing else/);
		assert.match(started.stdout, /Carry out only what their words approve/);
		assert.equal(w.task('imp-1').status, 'running');
		assert.equal(w.project(['finish', 'imp-1', 'done it', '--trace', 'new']).status, 0);
	});

	test('a discarded ticket refuses a start, and task remove is refused while the ticket waits or is approved and allowed after a discard', () => {
		const w = world('remove');
		w.run('projects.ts', ['improvements', 'apd', '--trace', 'new']);
		w.propose('one');
		w.propose('two');
		const waiting = w.project(['task', 'remove', 'imp-1', '--trace', 'new']);
		assert.equal(waiting.status, 2);
		assert.match(waiting.stderr, /cannot be removed while its ticket \S+ is waiting for the user/);
		assert.equal(w.store.moveToPickup(w.ticketOf('imp-1')).ok, true);
		assert.match(w.project(['task', 'remove', 'imp-1', '--trace', 'new']).stderr, /is approved and the task is not done/);
		assert.equal(w.project(['task', 'remove', 'imp-*', '--yes', '--trace', 'new']).status, 2, 'a glob does not get around the gate');
		assert.equal(w.store.discard(w.ticketOf('imp-2')).ok, true);
		assert.match(w.project(['start', 'imp-2', '--trace', 'new']).stderr, /was rejected by the user/);
		assert.equal(w.project(['task', 'remove', 'imp-2', '--trace', 'new']).status, 0);
		assert.deepEqual(w.manifest().tasks.map((entry) => entry.id), ['imp-1']);
	});
});

describe('plan.ts rework happens once per plan', () => {
	test('a second run says it already looked back and lists only what came after; --all lists everything', () => {
		const root = mkdtempSync(path.join(tmp, 'rework-'));
		createPlan(root, { id: 'alpha', title: 'Alpha' });
		const planDir = path.join(root, 'plans', 'alpha');
		writeFileSync(path.join(planDir, 'plan.json'), '{"tasks":[]}\n');
		const env = { ...process.env, AGENT_PLANNER_DATA: root, DASHBOARD_PLANS_BASE: root, DASHBOARD_HOOK_STATE_DIR: path.join(root, '.runtime'), AGENT_PLANNER_PROJECT: root, CLAUDE_CODE_SESSION_ID: 'sess-1' };
		const rework = (...args: string[]) => spawnSync(process.execPath, [path.join(cliDir, 'plan.ts'), '--plan', 'alpha', 'rework', ...args], { encoding: 'utf8', env });
		const sentBack = (at: string) => appendFileSync(path.join(planDir, 'history.jsonl'), `${JSON.stringify({ at, plan: 'alpha', id: '1-1', from: 'done', to: 'needs-rerun', evidence: 'failed verification' })}\n`);
		sentBack('2026-11-01T00:00:00.000Z');
		const unrecorded = rework();
		assert.match(unrecorded.stdout, /Tasks sent back \(1\)/);
		assert.match(unrecorded.stdout, /not recorded \(no --trace\)/);
		const first = rework('--trace', 'new');
		assert.equal(first.status, 0, first.stderr);
		assert.match(first.stdout, /Tasks sent back \(1\):/);
		assert.match(first.stdout, /improve\.ts" propose --ticket-file/);
		assert.doesNotMatch(first.stdout, /pending\.ts add review/);
		assert.match(first.stdout, /recorded the look back/);
		const history = parseJsonLines(readFileSync(path.join(planDir, 'history.jsonl'), 'utf8')) as Record<string, unknown>[];
		assert.equal(history.filter((row) => row.op === 'plan.rework').length, 1);
		sentBack(new Date(Date.now() + 5_000).toISOString());
		const second = rework('--trace', 'new');
		assert.match(second.stdout, /already looked back at \S+; listing only what came after \(--all for everything\)/);
		assert.match(second.stdout, /Tasks sent back \(1\):/);
		const all = rework('--all');
		assert.doesNotMatch(all.stdout, /already looked back/);
		assert.match(all.stdout, /Tasks sent back \(2\):/);
	});
});
