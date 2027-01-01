// A card autopilot hands to the user records why and a verdict (the user's decision of 2026-12-10, specs/addons/autopilot.md, "Why a card was handed to the
// user"), run as processes in throwaway data folders: pending.ts add writes the fields and prints the rule, `pending.ts verdict` settles a needs-check (necessary,
// or harness-fail with the exact propose command), `autopilot-check` re-runs the decision without taking, and the same record lands on a ticket
// (`improve.ts approve`, `improve.ts autopilot-check`, the stand-in for imp-34).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { repoWorld } from '@agent-planner/test-support/repo-world.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { QUESTION_BODY, capQuestionBody } from '@agent-planner/test-support/question-card.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-autopilot-handoff-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const NONCE = 'e'.repeat(32);
const cliDir = path.join(import.meta.dir, '..', '..', 'apps', 'cli');
const SOFT_BODY = QUESTION_BODY.replace('## Context\n\n', '## Context\n\nThe network is slow today.\n\n');

/** The project `terra` with plan `alpha`, autopilot on (or not), and a way to run pending.ts as the session. */
function world(name: string, { on = true }: { on?: boolean } = {}) {
	const w = repoWorld(tmp, name);
	const git = (...args: string[]) => spawnSync('git', ['-C', w.repos.fe, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
	writeFileSync(path.join(w.repos.fe, 'a.txt'), 'one');
	git('add', 'a.txt');
	git('commit', '-qm', 'one');
	const planRoot = path.join(w.data, 'plans', 'alpha');
	writeFileSync(path.join(planRoot, 'plan.json'), JSON.stringify({ tasks: [{ id: 't1', status: 'running' }] }));
	const switchPath = path.join(w.data, '.runtime', 'autopilot', 'terra.json');
	mkdirSync(path.dirname(switchPath), { recursive: true });
	const since = new Date().toISOString();
	writeFileSync(switchPath, JSON.stringify({ v: 1, on, since, nonce: NONCE, plan: 'alpha', takes: [] }));
	appendFileSync(path.join(w.data, 'projects', 'terra', 'trace.jsonl'), `${JSON.stringify({ at: since, trace: 'tr_abcdefgh1', plan: null, actor: 'user', session: null, action: 'autopilot.on', target: 'project:terra', detail: `nonce ${NONCE} plan alpha` })}\n`);
	const pending = (args: string[]) => spawnSync(process.execPath, [path.join(cliDir, 'pending.ts'), '--plan', 'alpha', ...args], { encoding: 'utf8', env: w.env('fe', { CLAUDE_CODE_SESSION_ID: 'sess-1' }), cwd: w.root });
	const ask = (title: string, args: string[] = [], body = QUESTION_BODY) => pending(['add', 'question', title, '--body', body, ...args, '--trace', 'new', '--root']);
	const cardFile = (id: string) => path.join(planRoot, 'pending', `${id}.md`);
	return { ...w, planRoot, pending, ask, cardFile };
}
const idOf = (stdout: string) => captured(/added (\S+)/, stdout);

describe('pending.ts add records why a card was handed to the user', () => {
	test('a stop kind: the fields are on the card, the CLI and the trace carry the same rule and verdict', () => {
		const w = world('stop-kind');
		const run = w.ask('Pick the direction', ['--kind', 'direction', '--task', 't1']);
		assert.equal(run.status, 0, run.stderr);
		const id = idOf(run.stdout);
		assert.match(run.stdout, /waits for the user: kind direction is on the stop list \(rule: stop-kind, necessary\)\. Carry on with other work/);
		assert.doesNotMatch(run.stdout, /NEEDS CHECK/);
		const card = readFileSync(w.cardFile(id), 'utf8');
		assert.match(card, /\nautopilotWaited: kind direction is on the stop list\nautopilotWaitedAt: \S+\nautopilotWaitedRule: stop-kind\nautopilotWaitedVerdict: necessary\n/);
		const event = readTraceEvents(w.planRoot).find((entry) => entry.action === 'autopilot.waited');
		assert.equal(event?.detail, 'kind direction is on the stop list (rule: stop-kind, necessary, matched: direction)');
	});

	test('a soft stop word: needs-check, the matched text is recorded, and the CLI says to settle it now', () => {
		const w = world('soft');
		const run = w.ask('Name the helper', ['--kind', 'naming', '--task', 't1'], SOFT_BODY);
		const id = idOf(run.stdout);
		assert.match(run.stdout, /\(rule: stop-word-soft, needs-check\)\. NEEDS CHECK: decide it now, .*pending\.ts.* verdict \S+ necessary\|harness-fail --why "<one line>"/);
		const card = readFileSync(w.cardFile(id), 'utf8');
		assert.match(card, /\nautopilotWaitedRule: stop-word-soft\nautopilotWaitedVerdict: needs-check\nautopilotWaitedMatched: network\n/);
		assert.match(defined(readTraceEvents(w.planRoot).find((entry) => entry.action === 'autopilot.waited'), 'the trace line').detail ?? '', /\(rule: stop-word-soft, needs-check, matched: network\)$/);
	});

	test('with autopilot off nothing is recorded', () => {
		const w = world('off', { on: false });
		const run = w.ask('Name the helper', ['--kind', 'naming', '--task', 't1'], SOFT_BODY);
		assert.doesNotMatch(readFileSync(w.cardFile(idOf(run.stdout)), 'utf8'), /autopilotWaited/);
	});
});

describe('pending.ts verdict settles a needs-check', () => {
	const soft = (name: string) => {
		const w = world(name);
		const id = idOf(w.ask('Name the helper', ['--kind', 'naming', '--task', 't1'], SOFT_BODY).stdout);
		return { w, id };
	};

	test('necessary needs a --why that names the harness rule, and is recorded with a trace line', () => {
		const { w, id } = soft('necessary');
		const thin = w.pending(['verdict', id, 'necessary', '--why', 'because', '--trace', 'new', '--root']);
		assert.equal(thin.status, 2);
		const done = w.pending(['verdict', id, 'necessary', '--why', 'specs/addons/autopilot.md: a network stop word', '--trace', 'new', '--root']);
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, new RegExp(`recorded necessary for ${id} \\(rule stop-word-soft\\)`));
		const card = readFileSync(w.cardFile(id), 'utf8');
		assert.match(card, /\nautopilotWaitedVerdict: necessary\nautopilotWaitedMatched: network\nautopilotVerdictWhy: specs\/addons\/autopilot.md: a network stop word\nautopilotVerdictAt: \S+\n/);
		assert.equal(readTraceEvents(w.planRoot).find((entry) => entry.action === 'autopilot.verdict')?.detail, 'necessary (rule: stop-word-soft): specs/addons/autopilot.md: a network stop word');
		const again = w.pending(['verdict', id, 'harness-fail', '--why', 'second thought here', '--trace', 'new', '--root']);
		assert.equal(again.status, 1);
		assert.match(again.stderr, /already necessary/);
	});

	test('harness-fail prints the exact propose command naming the card, then records the ticket', () => {
		const { w, id } = soft('harness-fail');
		const done = w.pending(['verdict', id, 'harness-fail', '--why', 'network named an add-on, not a danger', '--trace', 'new', '--root']);
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, new RegExp(`improve\\.ts" --plan alpha propose --ticket-file <ticket\\.md> --cause ".*" --source "${id}" --task "<the fix>" --trace new`));
		assert.match(readFileSync(w.cardFile(id), 'utf8'), /\nautopilotWaitedVerdict: harness-fail\n/);
		assert.doesNotMatch(readFileSync(w.cardFile(id), 'utf8'), /autopilotVerdictTicket/);
		const ticketed = w.pending(['verdict', id, 'harness-fail', '--why', 'network named an add-on, not a danger', '--ticket', 'imp-12', '--trace', 'new', '--root']);
		assert.equal(ticketed.status, 0, ticketed.stderr);
		assert.match(ticketed.stdout, new RegExp(`ticket imp-12 recorded on ${id}`));
		assert.match(readFileSync(w.cardFile(id), 'utf8'), /\nautopilotVerdictTicket: imp-12\n/);
		assert.equal(w.pending(['verdict', id, 'necessary', '--ticket', 'imp-12', '--why', 'a rule that is named here', '--trace', 'new', '--root']).status, 2);
	});

	test('a card autopilot never handed over has nothing to settle', () => {
		const w = world('plain', { on: false });
		const id = idOf(w.ask('Name the helper', ['--kind', 'naming', '--task', 't1']).stdout);
		const run = w.pending(['verdict', id, 'necessary', '--why', 'a rule that is named here', '--trace', 'new', '--root']);
		assert.equal(run.status, 1);
		assert.match(run.stderr, /not handed over by autopilot/);
	});
});

describe('pending.ts autopilot-check re-runs the decision on a waiting card', () => {
	test('it writes the record on a card that was written with autopilot off, and takes nothing', () => {
		const w = world('check-wait');
		const id = idOf(w.ask('Name the helper', ['--kind', 'naming', '--task', 't1'], SOFT_BODY).stdout);
		const file = w.cardFile(id);
		writeFileSync(file, readFileSync(file, 'utf8').replace(/\nautopilotWaited[A-Za-z]*: [^\n]*/g, ''));
		assert.doesNotMatch(readFileSync(file, 'utf8'), /autopilotWaited/);
		const run = w.pending(['autopilot-check', id]);
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stdout, /\(rule: stop-word-soft, needs-check\)\. NEEDS CHECK.*Recorded on the card\./);
		assert.match(readFileSync(file, 'utf8'), /\nautopilotWaitedRule: stop-word-soft\nautopilotWaitedVerdict: needs-check\n/);
		assert.ok(existsSync(file), 'the card stays in Pending review');
	});

	test('a cap card checked without --failing says so and records nothing; with --failing none it is decided as before', () => {
		const w = world('check-cap');
		const id = idOf(w.ask('Raise the eval cap', ['--kind', 'cap', '--task', 'cap:eval', '--failing', 'rule 2'], capQuestionBody().replace('Raise it:', 'Do option 2 instead:')).stdout);
		const file = w.cardFile(id);
		writeFileSync(file, readFileSync(file, 'utf8').replace(/\nautopilotWaited[A-Za-z]*: [^\n]*/g, ''));
		const before = readFileSync(file, 'utf8');
		const bare = w.pending(['autopilot-check', id]);
		assert.equal(bare.status, 2);
		assert.match(bare.stderr, /a cap card is checked with --failing "<the check still failing>" or --failing none; nothing decided/);
		assert.equal(readFileSync(file, 'utf8'), before);
		const none = w.pending(['autopilot-check', id, '--failing', 'none']);
		assert.equal(none.status, 0, none.stderr);
		assert.doesNotMatch(none.stderr, /a cap card is checked/);
	});

	test('a card autopilot could take is reported takeable and stays untouched', () => {
		const w = world('check-take', { on: false });
		const id = idOf(w.ask('Name the helper', ['--kind', 'naming', '--task', 't1']).stdout);
		const file = w.cardFile(id);
		const before = readFileSync(file, 'utf8');
		const off = w.pending(['autopilot-check', id]);
		assert.match(off.stdout, /autopilot is off for this plan/);
		writeFileSync(path.join(w.data, '.runtime', 'autopilot', 'terra.json'), JSON.stringify({ v: 1, on: true, since: new Date().toISOString(), nonce: NONCE, plan: 'alpha', takes: [] }));
		appendFileSync(path.join(w.data, 'projects', 'terra', 'trace.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), trace: 'tr_abcdefgh2', plan: null, actor: 'user', session: null, action: 'autopilot.on', target: 'project:terra', detail: `nonce ${NONCE} plan alpha` })}\n`);
		const run = w.pending(['autopilot-check', id]);
		assert.match(run.stdout, /autopilot could take \S+: option "Roll out behind a flag" \(kind naming\)\. Nothing was taken or archived\./);
		assert.equal(readFileSync(file, 'utf8'), before);
		assert.deepEqual(JSON.parse(readFileSync(path.join(w.data, '.runtime', 'autopilot', 'terra.json'), 'utf8')).takes, []);
	});
});

describe('a ticket handed to the user carries the same record (the stand-in for imp-34)', () => {
	const MAIN = '11111111-1111-4111-8111-111111111111';
	const ticketText = (() => {
		const raw = readFileSync(path.join(import.meta.dir, '..', '..', 'apps', 'cli', 'test', 'review-items', 'fixtures', 'imp-34-ticket.md'), 'utf8');
		return (/^---\n[\s\S]*?\n---\n([\s\S]*)$/.exec(raw)?.[1] ?? '').trim();
	})();

	function ticketWorld(name: string) {
		const root = mkdtempSync(path.join(tmp, `${name}-`));
		const home = path.join(root, 'home');
		const repo = path.join(root, 'repo');
		mkdirSync(repo, { recursive: true });
		createProject(home, { id: 'apd', title: 'Agent planner', session: 'sess-1', trace: 'tr_abcdefgh1' });
		const dir = projectDir(home, 'apd');
		const env = { ...process.env, AGENT_PLANNER_DATA: home, DASHBOARD_PLANS_BASE: home, DASHBOARD_HOOK_STATE_DIR: path.join(home, '.runtime'), DASHBOARD_IMPROVEMENTS_DATA: home, AGENT_PLANNER_PROJECT: repo, CLAUDE_PROJECT_DIR: repo, CLAUDE_CODE_SESSION_ID: MAIN };
		const improve = (...args: string[]) => spawnSync(process.execPath, [path.join(cliDir, 'improve.ts'), ...args], { encoding: 'utf8', env });
		spawnSync(process.execPath, [path.join(cliDir, 'projects.ts'), 'improvements', 'apd', '--trace', 'new'], { encoding: 'utf8', env });
		writeTestRegistry(path.join(home, '.runtime'), { plans: {}, projects: { apd: { sessionId: MAIN } }, workers: [] });
		const file = path.join(root, 'ticket.md');
		writeFileSync(file, ticketText);
		const proposed = improve('propose', '--ticket-file', file, '--cause', 'the take check misses gate decisions', '--source', 'alpha', '--task', 'Fix the take check', '--trace', 'new');
		assert.equal(proposed.status, 0, proposed.stderr);
		const switchOn = () => {
			const since = new Date().toISOString();
			mkdirSync(path.join(home, '.runtime', 'autopilot'), { recursive: true });
			writeFileSync(path.join(home, '.runtime', 'autopilot', 'apd.json'), JSON.stringify({ v: 1, on: true, since, nonce: NONCE, plan: '', takes: [] }));
			appendFileSync(path.join(dir, 'trace.jsonl'), `${JSON.stringify({ at: since, trace: 'tr_abcdefgh1', plan: null, actor: 'user', session: null, action: 'autopilot.on', target: 'project:apd', detail: `nonce ${NONCE}` })}\n`);
		};
		const store = createPendingStore({ root: dir, useDb: false });
		const ticketId = defined(store.scan().find((item) => item.kind === 'ticket'), 'the ticket').id;
		return { improve, switchOn, store, ticketId };
	}

	test('improve.ts autopilot-check records the rule and verdict on the ticket and takes nothing', () => {
		const w = ticketWorld('ticket-check');
		const off = w.improve('autopilot-check', 'imp-1');
		assert.match(off.stdout, /autopilot is off for project apd/);
		assert.equal(w.store.readItem(w.ticketId)?.autopilotWaited, undefined);
		w.switchOn();
		const run = w.improve('autopilot-check', 'imp-1');
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stdout, /waits for the user: .*"force".* \(rule: ticket-danger-word, necessary\)\. Recorded on the ticket\./);
		const card = defined(w.store.readItem(w.ticketId), 'ticket');
		assert.deepEqual([card.status, card.autopilotWaitedRule, card.autopilotWaitedVerdict], ['pending', 'ticket-danger-word', 'necessary']);
	});

	test('improve.ts approve under autopilot writes the same record when it hands the ticket to the user', () => {
		const w = ticketWorld('ticket-approve');
		w.switchOn();
		const run = w.improve('approve', 'imp-1', '--trace', 'new');
		assert.equal(run.status, 1);
		assert.match(run.stderr, /waits for the user: .* \(rule: ticket-danger-word, necessary\)/);
		const card = defined(w.store.readItem(w.ticketId), 'ticket');
		assert.deepEqual([card.autopilotWaitedRule, card.autopilotWaitedVerdict], ['ticket-danger-word', 'necessary']);
	});
});
