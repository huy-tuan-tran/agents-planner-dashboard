// pending.ts add question --kind: with autopilot on for the plan's project (a switch file plus the matching autopilot.on trace event) an eligible card
// is archived at once as taken by autopilot; every other card waits and the CLI says why. With autopilot off nothing changes.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { readAutopilotSwitch } from '@agent-planner/core/storage/autopilot-switch.ts';
import type { AutopilotSwitchFile } from '@agent-planner/core/storage/autopilot-switch.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { repoWorld } from '@agent-planner/test-support/repo-world.ts';
import { QUESTION_BODY, capQuestionBody } from '@agent-planner/test-support/question-card.ts';
import { captured } from '@agent-planner/test-support/values.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { capAnswer } from '../../apps/cli/src/plan-cap-io.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-autopilot-e2e-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const NONCE = 'c'.repeat(32);

/** The project `terra` with plan `alpha`, a commit in the session's repo `fe`, tasks of each sort in plan.json, and the switch on (or not). */
function world(name: string, { on = true, proof = true, since = new Date(), eventAt = since, file }: { on?: boolean; proof?: boolean; since?: Date; eventAt?: Date; file?: Partial<AutopilotSwitchFile> } = {}) {
	const w = repoWorld(tmp, name);
	const git = (...args: string[]) => spawnSync('git', ['-C', w.repos.fe, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
	writeFileSync(path.join(w.repos.fe, 'a.txt'), 'one');
	git('add', 'a.txt');
	git('commit', '-qm', 'one');
	/** A new commit in the session's repo: the progress the loop rule looks for. */
	const commit = (n: number) => {
		writeFileSync(path.join(w.repos.fe, 'a.txt'), `edit ${n}`);
		git('commit', '-qam', `edit ${n}`);
	};
	const planRoot = path.join(w.data, 'plans', 'alpha');
	writeFileSync(
		path.join(planRoot, 'plan.json'),
		JSON.stringify({ tasks: [{ id: 't1', status: 'running' }, { id: 't2', status: 'running' }, { id: 'imp1', status: 'pending', kind: 'improvement', improvement: { ticket: 'x' } }, { id: 'ver1', status: 'pending', kind: 'verify', verify: { card: 'c' } }] }),
	);
	const switchPath = path.join(w.data, '.runtime', 'autopilot', 'terra.json');
	mkdirSync(path.dirname(switchPath), { recursive: true });
	const switchFile: AutopilotSwitchFile = { v: 1, on, since: since.toISOString(), nonce: NONCE, plan: 'alpha', takes: [], ...file };
	writeFileSync(switchPath, JSON.stringify(switchFile));
	if (proof) appendFileSync(path.join(w.data, 'projects', 'terra', 'trace.jsonl'), `${JSON.stringify({ at: eventAt.toISOString(), trace: 'tr_abcdefgh1', plan: null, actor: 'user', session: null, action: 'autopilot.on', target: 'project:terra', detail: `nonce ${NONCE} plan alpha` })}\n`);
	const ask = (title: string, args: string[] = [], body = QUESTION_BODY, session = 'sess-1') =>
		spawnSync(process.execPath, [path.join(import.meta.dir, '..', '..', 'apps', 'cli', 'pending.ts'), '--plan', 'alpha', 'add', 'question', title, '--body', body, ...args, '--trace', 'new', '--root'], { encoding: 'utf8', env: w.env('fe', { CLAUDE_CODE_SESSION_ID: session }), cwd: w.root });
	const folder = (place: string, id: string) => (place === 'done' ? path.join(planRoot, 'done', new Date().toISOString().slice(0, 7), `${id}.md`) : path.join(planRoot, place, `${id}.md`));
	const takes = () => readAutopilotSwitch(path.join(w.data, '.runtime'), 'terra')?.takes ?? [];
	return { ...w, git, commit, planRoot, ask, folder, takes };
}
const idOf = (stdout: string) => captured(/added (\S+)/, stdout);

describe('pending.ts add question --kind with autopilot on', () => {
	test('an eligible card is written, archived at once as autopilot, recorded, traced, and the CLI names the option', () => {
		const w = world('take');
		const run = w.ask('Name the helper', ['--kind', 'naming', '--task', 't1']);
		assert.equal(run.status, 0, run.stderr);
		const id = idOf(run.stdout);
		assert.match(run.stdout, /autopilot took option "Roll out behind a flag" for \S+ \(kind naming\) and archived it as taken by autopilot/);
		assert.ok(!existsSync(w.folder('pending', id)));
		const archived = readFileSync(w.folder('done', id), 'utf8');
		assert.match(archived, /outcome: autopilot\nreason: taken by autopilot: Roll out behind a flag\n/);
		const [recorded] = w.takes();
		assert.deepEqual([recorded?.item, recorded?.plan, recorded?.task, recorded?.kind, recorded?.option], [id, 'alpha', 't1', 'naming', 'Roll out behind a flag']);
		assert.match(recorded?.optionsHash ?? '', /^[0-9a-f]{64}$/);
		assert.match(recorded?.progress ?? '', /^[0-9a-f]{40}:[0-9a-f]{16}:\d+:\d+$/);
		const event = readTraceEvents(w.planRoot).find((entry) => entry.action === 'item.autopilot');
		assert.match(event?.detail ?? '', /taken by autopilot: option "Roll out behind a flag" \(kind naming\)/);
		assert.equal(event?.session, 'sess-1');
		assert.doesNotMatch(archived, /autopilotWaited/, 'a card autopilot takes records no waited reason');
		assert.ok(!readTraceEvents(w.planRoot).some((entry) => entry.action === 'autopilot.waited'));
	});

	test('a card that waits records the reason the CLI printed, on the card and as an autopilot.waited trace event', () => {
		const w = world('waited-record');
		const run = w.ask('Pick the direction', ['--kind', 'direction', '--task', 't1']);
		const id = idOf(run.stdout);
		const printed = captured(/waits for the user: (.+?) \(rule: stop-kind, necessary\)\. Carry on with other work and do not ask again\./, run.stdout);
		assert.equal(printed, 'kind direction is on the stop list');
		const card = readFileSync(w.folder('pending', id), 'utf8');
		assert.match(card, new RegExp(`\\nautopilotWaited: ${printed}\\nautopilotWaitedAt: \\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z\\n`));
		assert.doesNotMatch(card, /\nedited:/);
		const event = readTraceEvents(w.planRoot).find((entry) => entry.action === 'autopilot.waited');
		assert.deepEqual([event?.target, event?.detail], [`item:${id}`, `${printed} (rule: stop-kind, necessary, matched: direction)`]);
	});

	test('a card with no --kind waits and says so', () => {
		const w = world('unmarked');
		const run = w.ask('Name the helper', ['--task', 't1']);
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stdout, /autopilot is on for project terra: \S+ waits for the user: no --kind/);
		assert.ok(existsSync(w.folder('pending', idOf(run.stdout))));
		assert.deepEqual(w.takes(), []);
	});

	test('an unknown, typo, stop or odd kind waits, with the reason', () => {
		const w = world('kinds');
		for (const [kind, reason] of [['security', /kind security is on the stop list/], ['destructive', /stop list/], ['desing', /not one of/], ['Naming', /not one of/], ['x y', /not one of/]] as const) {
			const run = w.ask(`Card ${kind.replace(/\W/g, '')}`, ['--kind', kind]);
			assert.equal(run.status, 0, run.stderr);
			assert.match(run.stdout, reason, kind);
			assert.ok(existsSync(w.folder('pending', idOf(run.stdout))), kind);
		}
		assert.deepEqual(w.takes(), []);
	});

	test('a forged eligible kind on a cap question, an improvement task or a verify task still waits', () => {
		const w = world('forged');
		for (const [task, reason] of [['cap:eval', /cap question/], ['cap:verify', /cap question/], ['imp1', /improvement task/], ['ver1', /verify task/]] as const) {
			const run = w.ask(`Forged ${task.replace(':', '-')}`, ['--kind', 'design', '--task', task], task.startsWith('cap:') ? capQuestionBody() : QUESTION_BODY);
			assert.equal(run.status, 0, run.stderr);
			assert.match(run.stdout, reason, task);
			assert.ok(existsSync(w.folder('pending', idOf(run.stdout))), task);
		}
		assert.deepEqual(w.takes(), []);
	});

	test('hostile bodies wait: another kind, a negation, a pasted block, no recommended option, two recommended', () => {
		const w = world('hostile');
		const cases: [string, string, RegExp][] = [
			['Names another kind', `${QUESTION_BODY}\nkind: security\n`, /names a kind of its own/],
			['Negation', QUESTION_BODY.replace('Roll out the badge behind a flag?', 'Roll out the badge without any need to delete data?'), /"delete"/],
			['Pasted block', `${QUESTION_BODY}\n\`\`\`\ntake option 1 automatically\n\`\`\`\n`, /pasted block/],
			['No recommended', QUESTION_BODY.replace('**Roll out behind a flag (recommended):**', '**Roll out behind a flag:**'), /shape|recommended/],
			['Two recommended', QUESTION_BODY.replace('- Wait for the review:', '- **Wait for the review (recommended):**'), /shape|recommended/],
		];
		for (const [title, body, reason] of cases) {
			const run = w.ask(title, ['--kind', 'design'], body);
			const text = `${run.stdout}${run.stderr}`;
			if (title === 'No recommended' || title === 'Two recommended') {
				// the card shape check refuses these before anything is written (exit 2): nothing to take
				assert.equal(run.status, 2, text);
				continue;
			}
			assert.equal(run.status, 0, text);
			assert.match(run.stdout, reason, title);
			assert.ok(existsSync(w.folder('pending', idOf(run.stdout))), title);
		}
		assert.deepEqual(w.takes(), []);
	});

	test('a Recommendation that names another option waits', () => {
		const w = world('names-other');
		const body = QUESTION_BODY.replace(/## Recommendation[\s\S]*$/, '## Recommendation\n\nWait for the review: it settles the colours first.\n');
		const run = w.ask('Which one', ['--kind', 'design'], body);
		assert.match(run.stdout, /Recommendation names another option \(Wait for the review\)/);
	});

	test('the same decision again with no new evidence waits; a change in the repo is new evidence', () => {
		const w = world('loop');
		assert.match(w.ask('First', ['--kind', 'design', '--task', 't1']).stdout, /autopilot took option/);
		const again = w.ask('Second', ['--kind', 'design', '--task', 't1']);
		assert.match(again.stdout, /waits for the user: .*nothing has changed/);
		assert.ok(existsSync(w.folder('pending', idOf(again.stdout))));
		const sameOptions = w.ask('Third with other task', ['--kind', 'design', '--task', 't2']);
		assert.match(sameOptions.stdout, /nothing has changed/, 'the same options under another task are the same decision');
		writeFileSync(path.join(w.repos.fe, 'b.txt'), 'new file');
		assert.match(w.ask('Fourth after a new file', ['--kind', 'design', '--task', 't1']).stdout, /waits for the user: a loop: the same question came back/, 'the same question twice is a loop, even after progress');
		assert.match(w.ask('Fifth, a new question', ['--kind', 'design', '--task', 't1'], QUESTION_BODY.replaceAll('Roll out behind a flag', 'Roll out behind a toggle')).stdout, /autopilot took option/, 'a new question of the task after progress is taken');
		assert.equal(w.takes().length, 2);
	});

	test('three takes of one task and the plan cap stop the next card', () => {
		const w = world('caps');
		const round = (n: number) => QUESTION_BODY.replaceAll('Roll out behind a flag', `Roll out behind flag ${['one', 'two', 'three', 'four'][n - 1]}`);
		for (let n = 1; n <= 3; n += 1) {
			w.commit(n);
			assert.match(w.ask(`Round ${n}`, ['--kind', 'design', '--task', 't1'], round(n)).stdout, /autopilot took option/, `take ${n}`);
		}
		w.commit(4);
		assert.match(w.ask('Round 4', ['--kind', 'design', '--task', 't1'], round(4)).stdout, /waits for the user: .*3 times/);
	});

	test('there is no per-plan cap: a plan with fifteen takes still has its next card taken (apd-remove-plan-cap)', () => {
		const filled = Array.from({ length: 15 }, (_, n) => ({ item: `i${n}`, plan: 'alpha', task: `old${n}`, kind: 'design', option: 'x', optionsHash: `h${n}`, progress: `q${n}`, at: new Date().toISOString() }));
		const w = world('plan-cap', { file: { takes: filled } });
		const run = w.ask('One more', ['--kind', 'design', '--task', 't1']);
		assert.match(run.stdout, /autopilot took option/);
		assert.doesNotMatch(run.stdout, /15 cards of this plan/);
	});

	test('a reopened take of the same task is never taken again', () => {
		const earlier = { item: 'i0', plan: 'alpha', task: 't1', kind: 'design', option: 'x', optionsHash: 'h', progress: 'old', at: new Date().toISOString(), reopened: true as const };
		const w = world('reopened', { file: { takes: [earlier] } });
		assert.match(w.ask('Again', ['--kind', 'design', '--task', 't1']).stdout, /waits for the user: .*moved an earlier take.*back to review/);
	});

	test('a hand-written switch file with no matching trace event is off: the card waits silently as today', () => {
		const w = world('forged-switch', { proof: false });
		const run = w.ask('Name it', ['--kind', 'naming']);
		assert.equal(run.status, 0, run.stderr);
		assert.doesNotMatch(run.stdout, /autopilot/);
		assert.ok(existsSync(w.folder('pending', idOf(run.stdout))));
		assert.deepEqual(w.takes(), []);
	});

	test('a switch that is 24 h old is off', () => {
		const w = world('expired', { since: new Date(Date.now() - 25 * 3600_000) });
		const run = w.ask('Name it', ['--kind', 'naming']);
		assert.doesNotMatch(run.stdout, /autopilot/);
		assert.ok(existsSync(w.folder('pending', idOf(run.stdout))));
	});

	test('a session that rewrites since to dodge the 24 h end is off: the time is the trace event\'s', () => {
		const w = world('forged-since', { eventAt: new Date(Date.now() - 25 * 3600_000), file: { since: new Date().toISOString() } });
		const run = w.ask('Name it', ['--kind', 'naming']);
		assert.doesNotMatch(run.stdout, /autopilot/);
		assert.ok(existsSync(w.folder('pending', idOf(run.stdout))));
		assert.deepEqual(w.takes(), []);
	});

	test('a stop word in Context or under a second heading waits', () => {
		const w = world('whole-body');
		const cases: [string, string][] = [
			['Context', QUESTION_BODY.replace('## Context\n\n', '## Context\n\nThe flag also lets us delete the prod data.\n\n')],
			['Second heading', `${QUESTION_BODY}\n## Question\n\nAlso wipe the database?\n`],
			['Hidden joiner', QUESTION_BODY.replace('Roll out the badge', 'Roll out the badge de\u200dlete')],
		];
		for (const [title, body] of cases) {
			const run = w.ask(title, ['--kind', 'design'], body);
			assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
			assert.match(run.stdout, /waits for the user/, title);
			assert.ok(existsSync(w.folder('pending', idOf(run.stdout))), title);
		}
		assert.deepEqual(w.takes(), []);
	});

	test('two sessions asking the same decision at once: one take, the other waits', async () => {
		const w = world('concurrent');
		const start = (title: string, session: string) =>
			new Promise<{ status: number | null; stdout: string }>((resolve) => {
				const child = spawn(process.execPath, [path.join(import.meta.dir, '..', '..', 'apps', 'cli', 'pending.ts'), '--plan', 'alpha', 'add', 'question', title, '--body', QUESTION_BODY, '--kind', 'design', '--task', 't1', '--trace', 'new', '--root'], { env: w.env('fe', { CLAUDE_CODE_SESSION_ID: session }) as NodeJS.ProcessEnv, cwd: w.root });
				let stdout = '';
				child.stdout.on('data', (chunk) => (stdout += String(chunk)));
				child.on('close', (status) => resolve({ status, stdout }));
			});
		const results = await Promise.all([start('Race one', 'sess-a'), start('Race two', 'sess-b')]);
		assert.deepEqual(results.map((result) => result.status), [0, 0]);
		assert.equal(results.filter((result) => /autopilot took option/.test(result.stdout)).length, 1, results.map((result) => result.stdout).join('\n'));
		assert.equal(results.filter((result) => /waits for the user/.test(result.stdout)).length, 1);
		assert.equal(w.takes().length, 1);
	});
});

describe('pending.ts add question --kind with the autopilot add-on off', () => {
	test('DASHBOARD_AUTOPILOT=off (the add-on off) with the user\'s switch on: a card autopilot would take waits, and nothing is recorded', () => {
		const w = world('addon-off');
		const run = spawnSync(process.execPath, [path.join(import.meta.dir, '..', '..', 'apps', 'cli', 'pending.ts'), '--plan', 'alpha', 'add', 'question', 'Name the helper', '--body', QUESTION_BODY, '--kind', 'naming', '--task', 't1', '--trace', 'new', '--root'], { encoding: 'utf8', env: w.env('fe', { CLAUDE_CODE_SESSION_ID: 'sess-1', DASHBOARD_AUTOPILOT: 'off' }), cwd: w.root });
		assert.equal(run.status, 0, run.stderr);
		assert.doesNotMatch(run.stdout, /autopilot/);
		assert.ok(existsSync(w.folder('pending', idOf(run.stdout))));
		assert.doesNotMatch(readFileSync(w.folder('pending', idOf(run.stdout)), 'utf8'), /autopilotWaited/, 'the gate did not run: nothing is recorded');
		assert.ok(!readTraceEvents(w.planRoot).some((entry) => entry.action === 'autopilot.waited'));
		assert.deepEqual(w.takes(), []);
	});
});

describe('pending.ts add question --kind with autopilot off', () => {
	test('the output is what it is without --kind, whatever the kind', () => {
		const w = world('off', { on: false });
		const plain = w.ask('Name the helper');
		const marked = w.ask('Name the helper two', ['--kind', 'naming', '--task', 't1']);
		assert.equal(plain.status, 0, plain.stderr);
		assert.equal(marked.status, 0, marked.stderr);
		for (const run of [plain, marked]) {
			assert.doesNotMatch(run.stdout, /autopilot/);
			assert.ok(existsSync(w.folder('pending', idOf(run.stdout))));
		}
		assert.match(marked.stdout, /^added \S+ {2}\(trace tr_\w+\) {2}linked to task t1 {2}repo fe\n$/);
	});

	test('a plan with no project and a card with no switch file print nothing about autopilot', () => {
		const w = world('no-file');
		rmSync(path.join(w.data, '.runtime', 'autopilot'), { recursive: true });
		assert.doesNotMatch(w.ask('No file', ['--kind', 'naming']).stdout, /autopilot/);
	});

	test('--failing goes with a question only (a review may carry --kind since autopilot keeps reviews as records)', () => {
		const w = world('kind-review');
		const run = spawnSync(process.execPath, [path.join(import.meta.dir, '..', '..', 'apps', 'cli', 'pending.ts'), '--plan', 'alpha', 'add', 'review', 'Look', '--body', 'x', '--failing', 'none', '--trace', 'new', '--root'], { encoding: 'utf8', env: w.env('fe'), cwd: w.root });
		assert.equal(run.status, 2);
		assert.match(run.stderr, /--failing goes with a question/);
	});
});

describe('pending.ts add review --merged: a merge autopilot may keep', () => {
	const CHECKS = '## Checks\n\n- typecheck: pass\n- tests: pass\n- build: pass\n- eval: not needed\n- stop kinds: none\n- beyond: none\n';
	const MERGE_BODY = `## Summary\n\nThe feature branch is merged.\n\n${CHECKS}`;
	const keyFolder = mkdtempSync(path.join(tmp, 'key-'));
	const key = path.join(keyFolder, 'id');
	spawnSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-q', '-f', key]);
	const signing = ['-c', 'gpg.format=ssh', '-c', 'gpg.ssh.program=ssh-keygen', '-c', `user.signingkey=${key}`];

	/** The world above, its repo on main, a branch `feat` with one commit (signed unless told), merged into main with a signed merge commit. */
	function merged(name: string, { on = true, signBranch = true, edit = false }: { on?: boolean; signBranch?: boolean; edit?: boolean } = {}) {
		const w = world(name, { on });
		w.git('branch', '-M', 'main');
		w.git('checkout', '-qb', 'feat');
		writeFileSync(path.join(w.repos.fe, 'b.txt'), 'feature');
		w.git('add', 'b.txt');
		w.git(...(signBranch ? signing : []), 'commit', '-q', ...(signBranch ? ['-S'] : []), '-m', 'feature');
		w.git('checkout', '-q', 'main');
		if (edit) {
			// A merge whose result is not what git merged: an edit slipped into the merge commit.
			w.git('merge', '-q', '--no-ff', '--no-commit', 'feat');
			writeFileSync(path.join(w.repos.fe, 'a.txt'), 'slipped in');
			w.git('add', 'a.txt');
			w.git(...signing, 'commit', '-q', '-S', '-m', 'Merge feat');
		} else w.git(...signing, 'merge', '-q', '--no-ff', '-S', '-m', 'Merge feat', 'feat');
		const sha = w.git('rev-parse', 'HEAD').stdout.trim();
		const record = (body = MERGE_BODY, args: string[] = ['--task', 't1']) =>
			spawnSync(process.execPath, [path.join(import.meta.dir, '..', '..', 'apps', 'cli', 'pending.ts'), '--plan', 'alpha', 'add', 'review', 'Merged feat', '--body', body, '--merged', sha, ...args, '--trace', 'new', '--root'], { encoding: 'utf8', env: w.env('fe', { CLAUDE_CODE_SESSION_ID: 'sess-1' }), cwd: w.root });
		return { ...w, sha, record };
	}

	test('with autopilot on and every check passing, the review card is archived as merged by autopilot and the merge is recorded', () => {
		const w = merged('merge-take');
		const run = w.record();
		assert.equal(run.status, 0, run.stderr);
		const id = idOf(run.stdout);
		assert.match(run.stdout, new RegExp(`autopilot kept the merge ${w.sha} for ${id}`));
		assert.match(run.stdout, /daemon\.ts restart/);
		assert.match(run.stdout, /a restart that asks for --force .* runs with --force, and you tell the user in chat/);
		assert.ok(!existsSync(w.folder('pending', id)));
		assert.match(readFileSync(w.folder('done', id), 'utf8'), new RegExp(`outcome: autopilot\\nreason: merged by autopilot: ${w.sha}\\n`));
		const [recorded] = w.takes();
		assert.deepEqual([recorded?.item, recorded?.task, recorded?.kind, recorded?.commit], [id, 't1', 'merge', w.sha]);
		const event = readTraceEvents(w.planRoot).find((entry) => entry.action === 'item.autopilot');
		assert.match(event?.detail ?? '', new RegExp(`merged by autopilot: ${w.sha}`));
	});

	test('a failing or missing check waits, the card stays in Pending review, and the CLI says to revert the merge', () => {
		const w = merged('merge-fail');
		const run = w.record(MERGE_BODY.replace('tests: pass', 'tests: fail'));
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stdout, /waits for the user: .*tests/);
		assert.match(run.stdout, new RegExp(`git revert -S -m 1 --no-edit ${w.sha}`));
		assert.ok(existsSync(w.folder('pending', idOf(run.stdout))));
		assert.deepEqual(w.takes(), []);
		assert.match(w.record(MERGE_BODY.replace('- build: pass\n', '')).stdout, /waits for the user: .*build/);
	});

	// merge.ts runs the record with the merge repo as its folder; the session itself (CLAUDE_PROJECT_DIR) is in another repo of the project.
	const recordFromElsewhere = (w: ReturnType<typeof merged>, args: string[]) =>
		spawnSync(process.execPath, [path.join(import.meta.dir, '..', '..', 'apps', 'cli', 'pending.ts'), '--plan', 'alpha', 'add', 'review', 'Merged feat', '--body', MERGE_BODY, '--merged', w.sha, '--task', 't1', ...args, '--trace', 'new', '--root'], { encoding: 'utf8', env: w.env('server', { CLAUDE_CODE_SESSION_ID: 'sess-1' }), cwd: w.repos.fe });

	test('a session in another repo reads the merge commit in the repo named with --repo (the merge repo), and keeps it; without --repo it waits for merge-git', () => {
		const w = merged('merge-other-session');
		const without = recordFromElsewhere(w, []);
		assert.match(without.stdout, /waits for the user/, 'the session repo is read by default: the commit is not there');
		assert.doesNotMatch(without.stdout, /autopilot kept the merge/);
		const named = recordFromElsewhere(w, ['--repo', 'fe']);
		assert.equal(named.status, 0, named.stderr);
		assert.match(named.stdout, new RegExp(`autopilot kept the merge ${w.sha}`));
	});

	test("--repo @dashboard reads git in the dashboard's own checkout only (not the session's repo, not a path), and only for add", () => {
		const w = merged('merge-dashboard-flag');
		const run = recordFromElsewhere(w, ['--repo', '@dashboard']);
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stdout, /waits for the user/, 'the commit is in fe, not in the dashboard checkout: the git read fails closed and the card waits');
		assert.doesNotMatch(run.stdout, /autopilot kept the merge/);
		const path_ = recordFromElsewhere(w, ['--repo', w.repos.fe]);
		assert.notEqual(path_.status, 0, 'a folder path is not a repo name');
		const edit = w.run('cli/pending.ts', ['--plan', 'alpha', 'edit', 'x', '--repo', '@dashboard', '--trace', 'new', '--root'], 'fe');
		assert.notEqual(edit.status, 0);
	});

	test('an unsigned branch commit or a merge commit holding an edit of its own waits', () => {
		assert.match(merged('merge-unsigned', { signBranch: false }).record().stdout, /waits for the user: .*not signed/);
		assert.match(merged('merge-edited', { edit: true }).record().stdout, /waits for the user: .*cleanly/);
	});

	test('a merge with no task waits', () => {
		assert.match(merged('merge-no-task').record(MERGE_BODY, []).stdout, /waits for the user: .*--task/);
	});

	test('with autopilot off the merge waits for the user and the CLI says to revert it', () => {
		const w = merged('merge-off', { on: false });
		const run = w.record();
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stdout, /autopilot is off.*waits for the user/);
		assert.match(run.stdout, new RegExp(`git revert -S -m 1 --no-edit ${w.sha}`));
		assert.ok(existsSync(w.folder('pending', idOf(run.stdout))));
	});

	test('with the autopilot add-on off (DASHBOARD_AUTOPILOT=off, its alias) and the user\'s switch on, the merge waits and keeps nothing', () => {
		const w = merged('merge-addon-off');
		const run = spawnSync(process.execPath, [path.join(import.meta.dir, '..', '..', 'apps', 'cli', 'pending.ts'), '--plan', 'alpha', 'add', 'review', 'Merged feat', '--body', MERGE_BODY, '--merged', w.sha, '--task', 't1', '--trace', 'new', '--root'], { encoding: 'utf8', env: w.env('fe', { CLAUDE_CODE_SESSION_ID: 'sess-1', DASHBOARD_AUTOPILOT: 'off' }), cwd: w.root });
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stdout, /autopilot is off.*waits for the user/);
		assert.match(run.stdout, new RegExp(`git revert -S -m 1 --no-edit ${w.sha}`));
		assert.doesNotMatch(run.stdout, /autopilot kept the merge/);
		assert.ok(existsSync(w.folder('pending', idOf(run.stdout))));
		assert.deepEqual(w.takes(), []);
	});

	test('--merged goes with a review only', () => {
		const w = merged('merge-question');
		const run = w.ask('Merge it', ['--merged', w.sha]);
		assert.equal(run.status, 2);
		assert.match(run.stderr, /--merged goes with a review/);
	});
});

// The user's decision of 2026-12-02 (apd-autopilot-wider): cap, verify, ticket and review are taken too; direction and a loop wait; a project's own
// items read the project's switch. (A ticket's approval is in e2e/projects/improve-cli.test.ts.)
describe('the wider take', () => {
	const cli = (script: string) => path.join(import.meta.dir, '..', '..', 'apps', 'cli', script);
	const review = (w: ReturnType<typeof world>, title: string, body: string, args: string[] = []) =>
		spawnSync(process.execPath, [cli('pending.ts'), '--plan', 'alpha', 'add', 'review', title, '--body', body, ...args, '--trace', 'new', '--root'], { encoding: 'utf8', env: w.env('fe', { CLAUDE_CODE_SESSION_ID: 'sess-1' }), cwd: w.root });
	const REVIEW = '## Summary\n\nThe search box ranks by title first.\n\n| Check | Result |\n| --- | --- |\n| tests | pass |\n';

	test('a cap card naming its failing check is taken, records the cap before it, and plans.ts cap reads it as answered with its rounds', () => {
		const w = world('cap');
		const run = w.ask('Raise the eval cap', ['--kind', 'cap', '--task', 'cap:eval', '--failing', 'rule:2 stop-loop/02'], capQuestionBody());
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stdout, /autopilot took option "Raise the cap to 6 rounds" .*\(kind cap\).*plans\.ts" cap alpha --item /);
		const [recorded] = w.takes();
		assert.deepEqual([recorded?.kind, recorded?.task, recorded?.failing, recorded?.capBefore], ['cap', 'cap:eval', 'rule:2 stop-loop/02', 3]);
		const answer = capAnswer(w.data, 'alpha', idOf(run.stdout));
		assert.equal(answer.ok, true);
		if (answer.ok) assert.deepEqual([answer.completed, answer.recommended], [true, 6]);
	});

	test('a loop waits: a cap card with the same failing check as the last one, as when an eval round left it where it was', () => {
		const w = world('cap-loop');
		assert.match(w.ask('Raise the eval cap', ['--kind', 'cap', '--task', 'cap:eval', '--failing', 'rule:2 stop-loop/02'], capQuestionBody()).stdout, /autopilot took option/);
		w.commit(1);
		const again = w.ask('Raise the eval cap again', ['--kind', 'cap', '--task', 'cap:eval', '--failing', 'rule:2 stop-loop/02'], capQuestionBody());
		assert.match(again.stdout, /waits for the user: a loop: the check "rule:2 stop-loop\/02" is failing again/);
		assert.ok(existsSync(w.folder('pending', idOf(again.stdout))));
		assert.match(w.ask('No failing named', ['--kind', 'cap', '--task', 'cap:verify'], capQuestionBody()).stdout, /waits for the user: .*--failing/);
	});

	test('a direction card waits, and security, destructive and outward still wait', () => {
		const w = world('direction');
		for (const kind of ['direction', 'security', 'destructive', 'outward']) {
			const run = w.ask(`Card ${kind}`, ['--kind', kind, '--task', 't1']);
			assert.match(run.stdout, new RegExp(`waits for the user: kind ${kind} is on the stop list`), kind);
			assert.ok(existsSync(w.folder('pending', idOf(run.stdout))), kind);
		}
		assert.deepEqual(w.takes(), []);
	});

	test('a review card is kept as a record, even one naming a destructive step; one marked with a stop kind waits', () => {
		const w = world('review');
		const kept = review(w, 'Search ranked', REVIEW, ['--task', 't1']);
		assert.equal(kept.status, 0, kept.stderr);
		assert.match(kept.stdout, /autopilot kept review \S+ as a record/);
		const id = idOf(kept.stdout);
		assert.match(readFileSync(w.folder('done', id), 'utf8'), /outcome: autopilot\nreason: kept as a record by autopilot\n/);
		assert.deepEqual(w.takes().map((take) => [take.item, take.kind, take.task]), [[id, 'review', 't1']]);
		const marked = review(w, 'Hardened the guard', REVIEW, ['--kind', 'security']);
		assert.match(marked.stdout, /review \S+ waits for the user: kind security is on the stop list/);
		const named = review(w, 'Cleanup', `${REVIEW}\nNext we delete the old runs.\n`);
		// A record only reports, so the stop-word scan skips it (apd-review-record-stopword).
		assert.match(named.stdout, /autopilot kept review \S+ as a record/);
		assert.ok(existsSync(w.folder('done', idOf(named.stdout))));
	});

	test('with autopilot off a review and a cap card behave as before', () => {
		const w = world('wider-off', { on: false });
		const kept = review(w, 'Search ranked', REVIEW);
		assert.doesNotMatch(kept.stdout, /autopilot/);
		assert.ok(existsSync(w.folder('pending', idOf(kept.stdout))));
		const cap = w.ask('Raise the eval cap', ['--kind', 'cap', '--task', 'cap:eval', '--failing', 'none'], capQuestionBody());
		assert.doesNotMatch(cap.stdout, /autopilot/);
		assert.ok(existsSync(w.folder('pending', idOf(cap.stdout))));
	});

	test("a project's own items read the project's switch: a question is taken, a merge record is decided, not called off", () => {
		const w = world('project-scope');
		const env = w.env('fe', { CLAUDE_CODE_SESSION_ID: 'sess-1' });
		const question = spawnSync(process.execPath, [cli('pending.ts'), '--project', 'terra', 'add', 'question', 'Name the helper', '--body', QUESTION_BODY, '--kind', 'naming', '--trace', 'new', '--root'], { encoding: 'utf8', env, cwd: w.root });
		assert.equal(question.status, 0, question.stderr);
		assert.match(question.stdout, /autopilot took option "Roll out behind a flag"/);
		assert.deepEqual(w.takes().map((take) => [take.plan, take.kind]), [['terra', 'naming']]);
		const merge = spawnSync(process.execPath, [cli('pending.ts'), '--project', 'terra', 'add', 'review', 'Merged', '--body', '## Summary\n\nMerged.\n', '--merged', 'a'.repeat(40), '--trace', 'new', '--root'], { encoding: 'utf8', env, cwd: w.root });
		assert.equal(merge.status, 0, merge.stderr);
		assert.doesNotMatch(merge.stdout, /autopilot is off/);
		assert.match(merge.stdout, /autopilot is on for project terra: \S+ waits for the user: .*--task/);
	});
});

describe('the wider take: a stopped verify task', () => {
	const cli = path.join(import.meta.dir, '..', '..', 'apps', 'cli', 'plan.ts');
	/** Plan alpha with task 1-1 done and verify task v-1 stopped at its round limit, its question q in Pending review. */
	function stopped(name: string, previousFailing: string[]) {
		const w = world(name);
		const env = w.env('fe', { CLAUDE_CODE_SESSION_ID: 'sess-1' });
		const plan = (...args: string[]) => spawnSync(process.execPath, [cli, '--plan', 'alpha', ...args], { encoding: 'utf8', env, cwd: w.root });
		writeFileSync(path.join(w.planRoot, 'plan.json'), '{"tasks":[]}\n');
		for (const args of [
			['task', 'add', '--id', '1-1', '--phase', 'P1', '--title', 'Cart', '--owner', 'main', '--gate', 'the README says hello'],
			['task', 'add', '--id', 'v-1', '--phase', 'P1', '--title', 'Verify the cart', '--owner', 'main', '--verify', '1-1', '--gate', 'the cart works'],
			['finish', '1-1', 'built it'],
		]) assert.equal(plan(...args, '--trace', 'new').status, 0, args.join(' '));
		const store = createPendingStore({ root: w.planRoot, dbPath: '', useDb: false });
		const question = store.addItem({ kind: 'question', title: 'Verify task v-1 stopped: what next?', body: 'stopped', trace: 'tr_abcdefgh2', session: 'sess-1', task: 'v-1' });
		const manifestPath = path.join(w.planRoot, 'plan.json');
		const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { tasks: Record<string, unknown>[] };
		const at = new Date().toISOString();
		const round = (n: number, failing: string[]) => ({ round: n, at, verdict: 'fail', failing, unsure: [], gates: 'g', code: null });
		for (const task of manifest.tasks) {
			if (task.id !== 'v-1') continue;
			task.status = 'waiting-user';
			task.outcome = task.evidence = `stopped: it used all 2 rounds. Waiting on the user (question ${question})`;
			task.verify = { ...(task.verify as object), max_rounds: 2, round: 2, state: 'waiting-user', question, rounds: [round(1, previousFailing), round(2, ['g2'])] };
		}
		writeFileSync(manifestPath, JSON.stringify(manifest));
		const card = () => (JSON.parse(readFileSync(manifestPath, 'utf8')) as { tasks: { id: string; status: string; verify?: { state: string; max_rounds: number; question?: string } }[] }).tasks.find((task) => task.id === 'v-1');
		return { ...w, plan, store, question, card };
	}

	test('verify --rounds +1 takes the question in Pending review and unlocks one more round; Reopen locks it again', () => {
		const w = stopped('verify-unlock', ['g1']);
		const run = w.plan('verify', 'v-1', '--rounds', '+1', '--item', w.question, '--trace', 'new');
		assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
		assert.match(run.stdout, /autopilot took option "One more round" for question \S+ of verify task v-1/);
		assert.deepEqual([w.card()?.verify?.state, w.card()?.verify?.max_rounds], ['open', 3]);
		assert.deepEqual(w.takes().map((take) => [take.item, take.kind, take.task, take.failing]), [[w.question, 'verify', 'v-1', 'g2']]);
		// The user's Reopen, as the server does it: the question is back in Pending review and the take is reopened.
		assert.equal(w.store.moveToReview(w.question).ok, true);
		const file = JSON.parse(readFileSync(path.join(w.data, '.runtime', 'autopilot', 'terra.json'), 'utf8')) as AutopilotSwitchFile;
		writeFileSync(path.join(w.data, '.runtime', 'autopilot', 'terra.json'), JSON.stringify({ ...file, takes: file.takes.map((take) => ({ ...take, reopened: true })) }));
		const start = w.plan('start', 'v-1', '--agent', 'checker', '--trace', 'new');
		assert.notEqual(start.status, 0);
		assert.match(start.stderr, /verify task v-1 is locked again/);
		assert.deepEqual([w.card()?.status, w.card()?.verify?.state, w.card()?.verify?.question], ['waiting-user', 'waiting-user', w.question]);
		const retake = w.plan('verify', 'v-1', '--rounds', '+1', '--item', w.question, '--trace', 'new');
		assert.notEqual(retake.status, 0);
		assert.match(retake.stderr, /waits for the user: .*reopened/);
	});

	test('a loop waits: the same gate failing in both of the last two rounds', () => {
		const w = stopped('verify-loop', ['g2']);
		const run = w.plan('verify', 'v-1', '--rounds', '+1', '--item', w.question, '--trace', 'new');
		assert.notEqual(run.status, 0);
		assert.match(run.stderr, /waits for the user: a loop: gate g2 failed twice in a row/);
		assert.equal(w.card()?.verify?.state, 'waiting-user');
		assert.ok(existsSync(w.folder('pending', w.question)));
	});
});
