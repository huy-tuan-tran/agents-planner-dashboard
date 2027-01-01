// A delegated session (peers.ts delegate) acts on nothing the user approved: every command that does, run as one, refuses. The list below is
// checked against the source, so a command that starts acting on an approval fails here until it is listed with its guard.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { reserveEvalRound } from '../../apps/cli/src/plan-cap-io.ts';
import { DELEGATED_ENV } from '@agent-planner/core/domain/delegate-guard.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan, updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { peerOfSession, readRegistry } from '@agent-planner/core/storage/sessions.ts';
import type { PeerEntry } from '@agent-planner/core/types/sessions.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { userSays } from '@agent-planner/test-support/user-says.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const base = mkdtempSync(path.join(tmpdir(), 'dashboard-delegate-approvals-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const DELEGATE = '44444444-aaaa-4bbb-8ccc-000000000004';
createProject(base, { id: 'apd', title: 'Agent planner', session: 'sess-1', trace: 'tr_abcdefgh1' });
const alpha = createPlan(base, { id: 'alpha', title: 'Alpha' });
updatePlanMeta(alpha, { project: 'apd' });
const store = createPendingStore({ root: projectDir(base, 'apd'), useDb: false });
const card = store.addItem({ kind: 'question', title: 'Which one', body: 'This one?', trace: 'tr_abcdefgh2' });
// A new ask per command: a refused delete leaves a delete request on its card, which would answer the next command first.
const ask = () => store.addItem({ kind: 'ask', title: 'Why slow', body: 'why', trace: 'tr_abcdefgh3' });
const stuck = { id: 'v-1', phase: 'P', title: 'v', owner: 'main', status: 'waiting-user', kind: 'verify', depends_on: ['t-1'], verify: { checks: ['t-1'], state: 'waiting-user', round: 1, max_rounds: 3, rounds: [], question: '20260101-question-v' } };
writeFileSync(path.join(alpha, 'plan.json'), JSON.stringify({ tasks: [{ id: 't-1', phase: 'P', title: 't', owner: 'main', status: 'done', depends_on: [] }, stuck] }));
const stateDir = path.join(base, '.runtime');
// The delegate sits in the main session's place, as one that registered before this guard would: the commands must refuse it all the same.
writeTestRegistry(stateDir, { plans: { alpha: { sessionId: DELEGATE } }, projects: { apd: { sessionId: DELEGATE } }, workers: [] });

// A card per command, so a refusal that failed for one never changes what the next one meets.
const inPickup = () => {
	const id = store.addItem({ kind: 'review', title: 'Answered', body: 'done?', trace: 'tr_abcdefgh4' });
	assert.equal(store.completeByUser(id, { note: 'yes' }).ok, true);
	return id;
};
const answered: string[] = [];
const answeredCard = () => {
	const id = inPickup();
	answered.push(id);
	return id;
};
const evalRun = mkdtempSync(path.join(base, 'eval-run-'));
writeFileSync(path.join(evalRun, 'run.json'), '{}');

const env: NodeJS.ProcessEnv = { ...process.env, [DELEGATED_ENV]: 'd-1', DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: stateDir, DASHBOARD_REPO_ROOT: base, CLAUDE_CODE_SESSION_ID: DELEGATE, CLAUDE_PROJECT_DIR: base, CLAUDE_CODE_ENTRYPOINT: 'cli' };
const run = (script: string, args: string[], overrides: NodeJS.ProcessEnv = {}) => {
	const result = spawnSync(process.execPath, [path.join(repoRoot, 'apps', script), ...args], { encoding: 'utf8', env: { ...env, ...overrides, DASHBOARD_ASK_PROJECT: script === 'cli/ask-card.ts' ? 'apd' : '', AGENT_PLANNER_DATA: base, DASHBOARD_CLAUDE_BIN: path.join(base, 'no-claude') }, cwd: base });
	return { code: result.status, text: `${result.stdout}${result.stderr}` };
};
const said = () => userSays(base, 'apd', 'please go ahead with it now');

/** By source file, the commands of it that act on an approval, each as an argv that reaches its guard. */
const COMMANDS: Record<string, (() => string[])[]> = {
	'hooks/remind.ts': [() => ['--register-main', '--project', 'apd'], () => ['--register-main', '--project', 'apd', '--force'], () => ['--complete-summary', '20260101-summary-x', '--result-file', path.join(alpha, 'plan.json')]],
	'cli/session.ts': [() => ['start', '--project', 'apd']],
	'cli/ask.ts': [() => ['--project', 'apd', 'transform', ask(), '--task', 't', '--phase', 'P', '--title', 'T'], () => ['--project', 'apd', 'ready', ask(), '--user-msg', said(), '--trace', 'tr_abcdefgh3']],
	'cli/ask-card.ts': [() => ['delete', ask(), '--reason', 'old', '--user-msg', said()]],
	'cli/pending.ts': [
		() => ['--project', 'apd', 'answered', card, '--user-msg', said()],
		() => ['--project', 'apd', 'done', answeredCard()],
		() => ['--project', 'apd', 'review', answeredCard()],
		() => ['--project', 'apd', 'add', 'review', 'Again', '--body', 'more', '--follows', answeredCard()],
	],
	'cli/close.ts': [
		() => ['--project', 'apd', 'done', answeredCard()],
		() => ['--project', 'apd', 'resolve', answeredCard(), 'did it'],
		() => ['--project', 'apd', 'reject', answeredCard(), '--reason', 'no'],
		() => ['--project', 'apd', 'followup', answeredCard(), '--to', card],
	],
	// No --yes anywhere: a guard that failed here would still start no session, and `regrade` meets a claude that does not exist.
	'cli/harness-eval.ts': [
		() => ['run', '--ticket', 'imp-1', '--project', 'apd', '--evals', base],
		() => ['run', '--evals', base],
		() => ['run', '--self-test'],
		() => ['run', '--plan', 'alpha', '--trace', 'new', '--evals', base],
		() => ['regrade', evalRun, '--evals', base],
	],
	'cli/addons.ts': [() => ['off', 'math', '--user-msg', said(), '--trace', 'new']],
	'cli/data.ts': [() => ['prune', '--project', 'apd', '--older-than', '12m', '--user-msg', said(), '--trace', 'new']],
	'cli/plans.ts': [() => ['cap', 'alpha', '--verify-rounds', '9', '--item', card, '--trace', 'new']],
	'cli/plan.ts': [() => ['--plan', 'alpha', 'verify', 'v-1', '--item', '20260101-question-v', '--accept', 'ok', '--trace', 'tr_abcdefgh2']],
	'cli/merge.ts': [() => ['t-1', '--branch', 'b', '--plan', 'alpha', '--title', 'x', '--summary', 's', '--eval', 'not needed', '--stop-kinds', 'none', '--beyond', 'none', '--trace', 'new', '--approved', card]],
	'cli/improve.ts': [() => ['approve', 'imp-1', '--project', 'apd', '--trace', 'new']],
};

// The registry record of a delegated session, for the proof that stands when the marker is gone.
const KEY = 'd'.repeat(32);
const delegatePeer: PeerEntry = {
	key: KEY, openedBy: 'sess-1', role: 'task-peer', owner: { kind: 'project', id: 'apd' }, plan: 'alpha', taskPlan: 'alpha', tasks: ['t-1'], dispatchIds: [], mode: 'terminal', trace: 'tr_abcdefgh1', worktree: 'current',
	sessionIds: [DELEGATE], transcriptPaths: [], state: 'opened', openedAt: '2026-01-01T00:00:00.000Z',
	delegate: { host: 'tmux', pane: '%1', folder: base, branch: 'b', permissionMode: 'manual', name: 'apd-delegate', confirmedAt: '', reportedAt: '' },
};
const PROOFS: { name: string; overrides: NodeJS.ProcessEnv; workers: PeerEntry[] }[] = [
	{ name: 'by its marker', overrides: {}, workers: [] },
	{ name: 'by its registry record, without the marker', overrides: { [DELEGATED_ENV]: '' }, workers: [delegatePeer] },
];

describe('a delegated session is refused every command that acts on the user\'s approval', () => {
	for (const proof of PROOFS) {
		for (const [file, commands] of Object.entries(COMMANDS)) {
			for (const [index, argv] of commands.entries()) {
				test(`${file} #${index + 1} ${proof.name}`, () => {
					writeTestRegistry(stateDir, { plans: { alpha: { sessionId: DELEGATE } }, projects: { apd: { sessionId: DELEGATE, peers: Object.fromEntries(proof.workers.map((peer) => [KEY, peer])) } }, workers: [] });
					assert.equal(peerOfSession(readRegistry(stateDir), DELEGATE)?.key ?? '', proof.workers.length ? KEY : '', 'the record is read back');
					const cardsBefore = answered.length;
					const args = argv();
					const result = run(file, args, proof.overrides);
					assert.notEqual(result.code, 0, result.text);
					assert.match(result.text, /a delegated session never /, `${file} ${args.join(" ")}\n${result.text}`);
					assert.equal(readRegistry(stateDir).projects.apd?.sessionId, DELEGATE, 'nothing was registered over it');
					for (const id of answered.slice(cardsBefore)) assert.equal(store.readItem(id)?.status, 'pickup', `${id} stays in pickup`);
				});
			}
		}
	}

	test('it still withdraws its own card that nobody answered', () => {
		const own = store.addItem({ kind: 'review', title: 'Mine', body: 'b', trace: 'tr_abcdefgh5', session: DELEGATE });
		const result = run('cli/pending.ts', ['--project', 'apd', 'withdraw', own, '--reason', 'not needed']);
		assert.equal(result.code, 0, result.text);
	});

	test('harness-eval.ts run --plan spends no approved eval round', () => {
		const before = process.env[DELEGATED_ENV];
		process.env[DELEGATED_ENV] = 'd-1';
		try {
			const decision = reserveEvalRound(base, 'alpha', { session: DELEGATE, trace: 'tr_abcdefgh1' }, { askUser: 'ask', raise: 'raise' });
			assert.equal(decision.ok, false);
			assert.match(decision.ok ? '' : decision.message, /a delegated session never /);
		} finally {
			if (before === undefined) delete process.env[DELEGATED_ENV];
			else process.env[DELEGATED_ENV] = before;
		}
	});
});

// The calls that act on an approval. A file of the CLIs or hooks that makes one is a command (or part of one) the list above must cover.
const ACTS_ON_APPROVAL = /\b(userWordsAllow|claimPruneWords|answeredQuestion|capAnswer|reserveEvalRound|completeSummaryCard|transformRequestBacked|clickProofTarget|projectRegistration|planRegistration|finishItem|closeItem)\(/;
/** The files that make such a call, each with the command file (a key above) that runs it. */
const COVERED_BY: Record<string, string> = {
	'cli/addons.ts': 'cli/addons.ts',
	'cli/ask.ts': 'cli/ask.ts',
	'cli/ask-card.ts': 'cli/ask-card.ts',
	'cli/close.ts': 'cli/close.ts',
	'cli/data.ts': 'cli/data.ts',
	'cli/plan.ts': 'cli/plan.ts',
	'cli/plans.ts': 'cli/plans.ts',
	'cli/session.ts': 'cli/session.ts',
	'cli/pending.ts': 'cli/pending.ts',
	'cli/src/comment-close.ts': 'cli/close.ts',
	'cli/src/pending-answered.ts': 'cli/pending.ts',
	'cli/src/plan-cap-io.ts': 'cli/plans.ts',
	'cli/src/addons/improvement/decide.ts': 'cli/improve.ts',
	'cli/src/addons/autopilot/merge-cli.ts': 'cli/merge.ts',
	'cli/src/addons/autopilot/click-proof.ts': 'cli/merge.ts',
	'cli/src/addons/harness-eval/main.ts': 'cli/harness-eval.ts',
	'hooks/remind.ts': 'hooks/remind.ts',
};

test('every file that acts on an approval is covered by a command run above', () => {
	const found = ['cli', 'hooks'].flatMap((app) =>
		readdirSync(path.join(repoRoot, 'apps', app), { recursive: true, encoding: 'utf8' })
			.filter((name) => name.endsWith('.ts') && !/(^|\/)(test|node_modules)\//.test(name))
			.filter((name) => ACTS_ON_APPROVAL.test(readFileSync(path.join(repoRoot, 'apps', app, name), 'utf8')))
			.map((name) => `${app}/${name}`),
	);
	assert.deepEqual(found.filter((file) => !(file in COVERED_BY)), [], 'a new command acts on an approval: add it to COMMANDS and COVERED_BY, and give it the delegate guard');
	assert.deepEqual([...new Set(Object.values(COVERED_BY))].filter((command) => !(command in COMMANDS)), [], 'each covering command is run');
});
