// apps/cli/src/addons/autopilot/merge-run.ts: merge.ts's steps for an autopilot merge, run through a fake process runner (no git, no checks, no restart).
// The CLI's own refusal with autopilot off is asserted as a process in e2e/review-items/merge-cli.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { evalStep, pageFilesOf, proofFromDir, recordBody, recordTraceArgs, recordTraceCheck, runAutopilotMerge } from '../../src/addons/autopilot/merge-run.ts';
import { mergeCommands, mergeSettingsOf } from '../../src/addons/autopilot/merge-commands.ts';
import type { ApprovalCard, MergeRunInput, StepResult } from '../../src/addons/autopilot/merge-run.ts';

const MERGE_SHA = 'a'.repeat(40);
const REVERT_SHA = 'b'.repeat(40);
const scratch = mkdtempSync(path.join(os.tmpdir(), 'merge-run-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ok = (stdout = ''): StepResult => ({ status: 0, stdout, stderr: '' });
const failed = (stderr: string, status = 1): StepResult => ({ status, stdout: '', stderr });

interface Fake {
	calls: string[];
	bodies: string[];
	lines: string[];
	input: MergeRunInput;
}

/** A run whose every step passes unless `answer` says otherwise for the call that starts with that key. */
function fake(answers: Record<string, StepResult> = {}, overrides: Partial<MergeRunInput> = {}): Fake {
	const calls: string[] = [];
	const bodies: string[] = [];
	const lines: string[] = [];
	let headCalls = 0;
	const input: MergeRunInput = {
		task: 'apd-x',
		branch: 'peer-branch',
		scope: { flag: '--project', id: 'apd' },
		title: 'Merge apd-x',
		summary: 'What apd-x changed.',
		evalLine: 'not needed',
		stopKinds: 'none',
		beyond: 'none',
		traceArgs: ['--trace', 'new'],
		recordCheck: { ok: true },
		autopilot: { on: true, owner: 'project apd' },
		repoDir: '/repo',
		cli: (name) => `/home/apps/cli/${name}`,
		bodyDir: scratch,
		log: (line) => lines.push(line),
		run: (command, args) => {
			const call = [command, ...args].join(' ');
			calls.push(call);
			const bodyAt = args.indexOf('--body-file');
			if (bodyAt !== -1) bodies.push(readFileSync(String(args[bodyAt + 1]), 'utf8'));
			for (const [key, answer] of Object.entries(answers)) if (call.startsWith(key)) return answer;
			if (call === 'git symbolic-ref --short HEAD') return ok('main\n');
			if (call === 'git merge-base --is-ancestor peer-branch HEAD') return failed('', 1);
			if (call === 'git rev-parse HEAD') {
				headCalls += 1;
				return ok(`${headCalls === 1 ? 'c'.repeat(40) : headCalls === 2 ? MERGE_SHA : REVERT_SHA}\n`);
			}
			if (call.includes('pending.ts')) return ok(`added r-1\nautopilot kept the merge ${MERGE_SHA} for r-1 and archived the card as merged by autopilot: make it live (daemon.ts restart).\n`);
			return ok();
		},
		...overrides,
	};
	return { calls, bodies, lines, input };
}

const stepsOf = (calls: readonly string[]): string[] =>
	calls.flatMap((call) => {
		if (call.startsWith('git merge --no-ff')) return ['merge'];
		if (call === 'git merge --abort') return ['abort'];
		if (call.startsWith('git commit -S')) return ['commit'];
		if (call === 'bun run typecheck') return ['typecheck'];
		if (call.startsWith('bun run test:changed')) return ['tests'];
		if (call === 'bun run build') return ['build'];
		if (call.includes('pending.ts')) return ['record'];
		if (call.includes('daemon.ts restart')) return ['restart'];
		if (call.startsWith('git revert')) return ['revert'];
		return [];
	});

test('a kept merge checks the uncommitted merge (typecheck, tests, build), then commits it signed with --title, records it and restarts, in that order', () => {
	const run = fake();
	const outcome = runAutopilotMerge(run.input);
	assert.equal(outcome.ok, true);
	assert.deepEqual(stepsOf(run.calls), ['merge', 'typecheck', 'tests', 'build', 'commit', 'record', 'restart']);
	assert.ok(run.calls.includes('git merge --no-ff --no-commit --no-edit peer-branch'));
	assert.ok(run.calls.includes('git commit -S -m Merge apd-x -m What apd-x changed.'));
	const record = run.calls.find((call) => call.includes('pending.ts')) ?? '';
	assert.match(record, /^bun \/home\/apps\/cli\/pending\.ts --project apd add review Merge apd-x --merged a{40} --task apd-x --body-file \S+ --trace new$/);
	assert.match(run.bodies[0] ?? '', /## Summary\n\nWhat apd-x changed\.\n/);
	assert.match(run.bodies[0] ?? '', /## Checks\n\n- typecheck: pass\n- tests: pass\n- build: pass\n- eval: not needed\n- stop kinds: none\n/);
	assert.ok(run.lines.some((line) => line.includes(`autopilot kept the merge ${MERGE_SHA}`) && line.includes('restarted')));
});

test('--beyond none records "- beyond: none" and no section; a list opens the record with ## Beyond the request and the check line', () => {
	const none = fake();
	assert.equal(runAutopilotMerge(none.input).ok, true);
	assert.match(none.bodies[0] ?? '', /- stop kinds: none\n- beyond: none\n/);
	assert.doesNotMatch(none.bodies[0] ?? '', /Beyond the request/);
	const listed = fake({}, { beyond: 'added a fallback\nrenamed the helper' });
	runAutopilotMerge(listed.input);
	const body = listed.bodies[0] ?? '';
	assert.ok(body.startsWith('## Beyond the request\n\n- added a fallback\n- renamed the helper\n\n## Summary'), body);
	assert.match(body, /- beyond: added a fallback renamed the helper\n/);
});

test('a beyond merge that the gate does not keep is reverted and the card is left to the user', () => {
	const run = fake({ 'bun /home/apps/cli/pending.ts': ok('added r-1\nr-1 waits for the user: the merge does something beyond what the user asked for ("added a fallback")\n') }, { beyond: 'added a fallback' });
	const outcome = runAutopilotMerge(run.input);
	assert.equal(outcome.ok, false);
	assert.ok(stepsOf(run.calls).includes('revert'));
	if (!outcome.ok) assert.match(outcome.message, /waits for the user: the merge does something beyond/);
});

test('a missing --beyond exits 2 at the input step, before any git call', () => {
	const run = fake({}, { beyond: '  ' });
	const outcome = runAutopilotMerge(run.input);
	assert.equal(outcome.ok, false);
	assert.deepEqual(run.calls, []);
	if (!outcome.ok) assert.deepEqual([outcome.step, outcome.exitCode], ['input', 2]);
});

test('the blocking tests step runs the tests that reach the merge (test:changed against the first parent), and the record says the full run is pending', () => {
	const run = fake({ 'bun run test:changed': ok('Scope: by change: 34 files\n 34 pass\n') });
	assert.equal(runAutopilotMerge(run.input).ok, true);
	assert.ok(run.calls.includes(`bun run test:changed --since ${'c'.repeat(40)}`), 'the first parent is the HEAD before the merge commit');
	assert.ok(!run.calls.includes('bun run test'), 'no whole-suite run on the merge path');
	assert.match(run.bodies[0] ?? '', /- tests: pass\n- build: pass\n/, 'the Checks lines are unchanged');
	assert.match(run.bodies[0] ?? '', /## Notes\n\ntests scope: by change: 34 files; full run: pending\n/);
	assert.ok(run.lines.includes('tests scope: by change: 34 files; full run: pending'));
});

test('a selection that asked for a full run says why in the record, not "pending"', () => {
	const run = fake({ 'bun run test:changed': ok('Scope: full: the test runner or its config changed: package.json\n') });
	runAutopilotMerge(run.input);
	assert.match(run.bodies[0] ?? '', /tests scope: full: the test runner or its config changed: package\.json\n/);
});

test('with autopilot off it refuses before any git call and says the merge waits for the user', () => {
	const run = fake({}, { autopilot: { on: false, owner: 'project apd' } });
	const outcome = runAutopilotMerge(run.input);
	assert.equal(outcome.ok, false);
	assert.deepEqual(run.calls, []);
	if (!outcome.ok) {
		assert.equal(outcome.step, 'autopilot');
		assert.match(outcome.message, /autopilot is off for project apd: the merge waits for the user/);
	}
});

/** A stop before the commit: merge.ts ran git merge --abort itself, main is unchanged, and the same branch can be merged again; no revert. */
function assertAborted(outcome: ReturnType<typeof runAutopilotMerge>, step: string): void {
	assert.equal(outcome.ok, false);
	if (outcome.ok) return;
	assert.equal(outcome.step, step);
	assert.match(outcome.message, /merge\.ts ran git merge --abort: main is unchanged/);
	assert.match(outcome.message, /run merge\.ts again on peer-branch/);
	assert.doesNotMatch(outcome.message, /revert/);
}

test("a git diff that fails, or one cut short, stops the conflict marker check: aborted before any other check", () => {
	for (const answer of [failed('fatal: unable to read files to diff', 128), { status: 0, stdout: 'diff --git a/x b/x\n', stderr: '', error: 'spawnSync git ENOBUFS' }]) {
		const run = fake({ 'git -c core.quotepath=false diff --cached -U0': answer });
		const outcome = runAutopilotMerge(run.input);
		assert.deepEqual(stepsOf(run.calls), ['merge', 'abort']);
		assertAborted(outcome, 'check');
		if (!outcome.ok) assert.match(outcome.message, /git diff \(the conflict marker check\) failed/);
	}
});

test('a diff cut at the buffer says so and prints git\'s stderr, never the diff text', () => {
	const run = fake({ 'git -c core.quotepath=false diff --cached -U0': { status: null, stdout: `+${'x'.repeat(100_000)}`, stderr: 'warning: from git\nspawnSync git ENOBUFS', error: 'spawnSync git ENOBUFS' } });
	const outcome = runAutopilotMerge(run.input);
	assertAborted(outcome, 'check');
	if (outcome.ok) return;
	assert.match(outcome.message, /its output passed the buffer/);
	assert.match(outcome.message, /warning: from git/);
	assert.ok(!outcome.message.includes('xxxx') && !outcome.message.includes('timed out'), outcome.message.slice(0, 500));
});

test('a conflict marker line the merge adds aborts it before any check: no typecheck, no commit, main unchanged, the file and line named', () => {
	const added = `diff --git a/apps/web/public/style.css b/apps/web/public/style.css\n--- a/apps/web/public/style.css\n+++ b/apps/web/public/style.css\n@@ -4,0 +5,1 @@\n+${'|'.repeat(7)} parent of 751bd09e\n`;
	const run = fake({ 'git -c core.quotepath=false diff --cached -U0': ok(added) });
	const outcome = runAutopilotMerge(run.input);
	assertAborted(outcome, 'check');
	assert.deepEqual(stepsOf(run.calls), ['merge', 'abort']);
	if (!outcome.ok) assert.match(outcome.message, /conflict marker line in the merge: apps\/web\/public\/style\.css:5 .*On peer-branch, open apps\/web\/public\/style\.css/s);
});

for (const [step, key] of [['typecheck', 'bun run typecheck'], ['tests', 'bun run test'], ['build', 'bun run build']] as const) {
	test(`a failing ${step} aborts the uncommitted merge: no commit, no record, no restart, no revert advice`, () => {
		const run = fake({ [key]: failed(`${step} broke`) });
		const outcome = runAutopilotMerge(run.input);
		const steps = stepsOf(run.calls);
		assert.deepEqual(steps.slice(-2), [step, 'abort']);
		assert.ok(!steps.includes('commit') && !steps.includes('record') && !steps.includes('restart') && !steps.includes('revert'));
		assertAborted(outcome, step);
		if (!outcome.ok) assert.match(outcome.message, new RegExp(`${step} broke`));
	});
}

const FULL_RUN_FAILURE = (files: string[]) => failed(`${files.map((file) => `${file}:\nerror: boom\n(fail) a timing test [12.00ms]\n`).join('\n')}\n 3 pass\n ${files.length} fail\n`);

test('a test file that failed in the full run and passes alone, run again by itself, keeps the merge and the record notes "rerun: <files>"', () => {
	const files = ['e2e/a/one.test.ts', 'apps/x/test/b/two.test.ts'];
	const run = fake({ 'bun run test': FULL_RUN_FAILURE(files) });
	const outcome = runAutopilotMerge(run.input);
	assert.equal(outcome.ok, true);
	assert.deepEqual(run.calls.filter((call) => call.startsWith('bun test ')), files.map((file) => `bun test --timeout 30000 ${file}`), 'one run per file, none of them parallel');
	assert.deepEqual(stepsOf(run.calls), ['merge', 'typecheck', 'tests', 'build', 'commit', 'record', 'restart']);
	assert.match(run.bodies[0] ?? '', /- tests: pass\n/);
	assert.match(run.bodies[0] ?? '', new RegExp(`rerun: ${files.join(' ').replace(/\./g, '\\.')}\n`));
	assert.ok(run.lines.some((line) => line.startsWith('tests: pass (rerun: ')));
});

test('a test file that fails again when run alone still aborts the merge, naming it', () => {
	const run = fake({ 'bun run test': FULL_RUN_FAILURE(['e2e/a/one.test.ts', 'e2e/a/two.test.ts']), 'bun test --timeout 30000 e2e/a/two.test.ts': failed('still broken') });
	const outcome = runAutopilotMerge(run.input);
	assert.deepEqual(stepsOf(run.calls).slice(-2), ['tests', 'abort']);
	assertAborted(outcome, 'tests');
	if (!outcome.ok) assert.match(outcome.message, /e2e\/a\/two\.test\.ts failed again when run alone/);
});

test('a failed test run that names no failing file is not rerun', () => {
	const run = fake({ 'bun run test': failed('error: out of memory') });
	const outcome = runAutopilotMerge(run.input);
	assert.ok(!run.calls.some((call) => call.startsWith('bun test ')));
	assertAborted(outcome, 'tests');
});

test('a merge git refuses (a conflict) is aborted before any check', () => {
	const run = fake({ 'git merge --no-ff': failed('CONFLICT (content)') });
	const outcome = runAutopilotMerge(run.input);
	assert.deepEqual(stepsOf(run.calls), ['merge', 'abort']);
	assertAborted(outcome, 'merge');
	if (!outcome.ok) assert.match(outcome.message, /CONFLICT/);
});

test('a merge that leaves no merge in progress is aborted too', () => {
	const run = fake({ 'git rev-parse -q --verify MERGE_HEAD': failed('', 1) });
	const outcome = runAutopilotMerge(run.input);
	assert.deepEqual(stepsOf(run.calls), ['merge', 'abort']);
	assertAborted(outcome, 'merge');
});

test('a signed commit that fails (a signing failure) aborts the merge after the checks', () => {
	const run = fake({ 'git commit -S': failed('error: gpg failed to sign the data') });
	const outcome = runAutopilotMerge(run.input);
	assert.deepEqual(stepsOf(run.calls), ['merge', 'typecheck', 'tests', 'build', 'commit', 'abort']);
	assertAborted(outcome, 'commit');
	if (!outcome.ok) assert.match(outcome.message, /gpg failed/);
});

test('an abort that fails says to run git merge --abort by hand before anything else', () => {
	const run = fake({ 'bun run test': failed('flaky'), 'git merge --abort': failed('fatal: could not reset') });
	const outcome = runAutopilotMerge(run.input);
	assert.equal(outcome.ok, false);
	if (!outcome.ok) {
		assert.equal(outcome.step, 'tests');
		assert.match(outcome.message, /could not abort.*Run git merge --abort in \/repo/s);
		assert.doesNotMatch(outcome.message, /revert/);
	}
});

test('any answer but "autopilot kept the merge" reverts the merge with a signed revert and never restarts', () => {
	const waits = ok(`added r-1\nautopilot is on for project apd: r-1 waits for the user: the check "tests" did not pass. Do not make it live; revert the merge now with git revert -S -m 1 --no-edit ${MERGE_SHA} and leave the card for the user.\n`);
	const run = fake({ 'bun /home/apps/cli/pending.ts': waits });
	const outcome = runAutopilotMerge(run.input);
	assert.equal(outcome.ok, false);
	assert.deepEqual(stepsOf(run.calls), ['merge', 'typecheck', 'tests', 'build', 'commit', 'record', 'revert', 'build']);
	assert.ok(run.calls.includes(`git revert -S -m 1 --no-edit ${MERGE_SHA}`));
	if (!outcome.ok) {
		assert.equal(outcome.step, 'record');
		assert.match(outcome.message, /waits for the user/);
		assert.match(outcome.message, /reverted/);
		// After a committed merge and its revert, the branch's commits are in main's history: merging it again would bring nothing back.
		assert.match(outcome.message, new RegExp(`fresh branch from main.*git revert -S ${REVERT_SHA}`, 's'));
		assert.match(outcome.message, /never by merging peer-branch again/);
	}
});

test('a not-kept record prints the gate\'s whole reason even when long output follows it, and the build runs again after the revert', () => {
	const reason = `r-1 waits for the user: ${'a long reason '.repeat(20)}end-of-reason`;
	const run = fake({ 'bun /home/apps/cli/pending.ts': ok(`added r-1\nautopilot is on for project apd: ${reason}.\n${'noise\n'.repeat(60)}`) });
	const outcome = runAutopilotMerge(run.input);
	assert.equal(outcome.ok, false);
	if (!outcome.ok) assert.ok(outcome.message.includes(reason), outcome.message);
	assert.deepEqual(stepsOf(run.calls).slice(-2), ['revert', 'build']);
});

test('a record that failed to write also reverts, and a kept line for another commit is no keep', () => {
	for (const answer of [failed('--task apd-x: the plan has no such task', 2), ok(`autopilot kept the merge ${'d'.repeat(40)} for r-1`)]) {
		const run = fake({ 'bun /home/apps/cli/pending.ts': answer });
		const outcome = runAutopilotMerge(run.input);
		assert.equal(outcome.ok, false);
		assert.deepEqual(stepsOf(run.calls).slice(-3), ['record', 'revert', 'build']);
	}
});

test('a failed revert says to run it by hand', () => {
	const run = fake({ 'bun /home/apps/cli/pending.ts': ok('autopilot is off for this plan: the merge waits for the user.'), 'git revert': failed('error: gpg failed to sign') });
	const outcome = runAutopilotMerge(run.input);
	assert.equal(outcome.ok, false);
	if (!outcome.ok) {
		assert.match(outcome.message, /could not revert.*Run git revert -S -m 1 --no-edit a{40}/s);
		assert.match(outcome.message, /fresh branch from main.*never by merging peer-branch again/s);
	}
});

test('a restart that asks for --force runs again with --force and says to tell the user', () => {
	const run = fake({ 'bun /home/apps/cli/daemon.ts restart --force': ok('restarted'), 'bun /home/apps/cli/daemon.ts restart': failed('not stopped: ... run it again with --force to stop it anyway') });
	const outcome = runAutopilotMerge(run.input);
	assert.equal(outcome.ok, true);
	assert.ok(run.calls.includes('bun /home/apps/cli/daemon.ts restart --force'));
	if (outcome.ok) assert.equal(outcome.forced, true);
	assert.ok(run.lines.some((line) => /--force/.test(line) && /tell the user/.test(line)));
});

test('a restart that fails otherwise leaves the kept merge not live and says what to run', () => {
	const run = fake({ 'bun /home/apps/cli/daemon.ts restart': failed('port in use') });
	const outcome = runAutopilotMerge(run.input);
	assert.equal(outcome.ok, false);
	if (!outcome.ok) {
		assert.equal(outcome.step, 'restart');
		assert.match(outcome.message, /kept.*not live.*daemon\.ts" restart/s);
	}
});

// The user's decision of 2026-12-07 (apd-merge-outward-only): a merge gates only what acts outside this computer.
test('security, destructive and direction stop kinds are merged and recorded as given; none is recorded as none', () => {
	for (const [stopKinds, recorded] of [['security', 'security'], ['security, destructive,direction', 'security, destructive, direction'], [' none ', 'none']] as const) {
		const run = fake({}, { stopKinds });
		assert.equal(runAutopilotMerge(run.input).ok, true, stopKinds);
		assert.match(run.bodies[0] ?? '', new RegExp(`- stop kinds: ${recorded}\\n`));
	}
});

test('an outward merge, or an unknown stop kind, exits 2 at the input step, before any git call', () => {
	for (const stopKinds of ['outward', 'security, outward', 'bogus', '', 'None ']) {
		const run = fake({}, { stopKinds });
		const outcome = runAutopilotMerge(run.input);
		assert.equal(outcome.ok, false, stopKinds);
		assert.deepEqual(run.calls, []);
		if (!outcome.ok) {
			assert.equal(outcome.step, 'input');
			assert.equal(outcome.exitCode, 2);
		}
	}
});

test('a summary that names the network, a push or a remote is merged when the stop kind is not outward', () => {
	const run = fake({}, { summary: 'It also pushes the branch to origin and adds a network panel.' });
	assert.equal(runAutopilotMerge(run.input).ok, true);
});

test('the repo must be on main, clean, and the branch not merged yet, before anything is merged', () => {
	const cases: [Record<string, StepResult>, RegExp][] = [
		[{ 'git symbolic-ref --short HEAD': ok('feature\n') }, /on main/],
		[{ 'git status --porcelain': ok(' M apps/cli/plan.ts\n') }, /uncommitted/],
		[{ 'git rev-parse --verify': failed('') }, /no branch peer-branch/],
		[{ 'git merge-base --is-ancestor': ok() }, /already merged/],
	];
	for (const [answers, pattern] of cases) {
		const run = fake(answers);
		const outcome = runAutopilotMerge(run.input);
		assert.equal(outcome.ok, false);
		assert.ok(!stepsOf(run.calls).includes('merge'));
		if (!outcome.ok) assert.match(outcome.message, pattern);
	}
});

test('--eval deferred is accepted while autopilot is on', () => {
	assert.equal(runAutopilotMerge(fake({}, { evalLine: 'deferred' }).input).ok, true);
});

test('the eval step: a compare line passes unless a rule moved down; it goes in the body as "eval: pass" with the line', () => {
	assert.deepEqual(evalStep('not needed'), { ok: true, value: 'not needed' });
	assert.deepEqual(evalStep('deferred'), { ok: true, value: 'deferred to the session wrap-up eval' });
	assert.match(recordBody('What it did.', evalStep('deferred').ok ? 'deferred to the session wrap-up eval' : '', 'deferred'), /- eval: deferred to the session wrap-up eval\n/);
	assert.doesNotMatch(recordBody('What it did.', 'deferred to the session wrap-up eval', 'deferred'), /## Eval/);
	assert.deepEqual(evalStep('eval: no rule moved (n=3)'), { ok: true, value: 'pass' });
	assert.deepEqual(evalStep('eval: autopilot-merge 4/9 -> 9/9 (n=3)'), { ok: true, value: 'pass' });
	const down = evalStep('eval: autopilot-merge 9/9 -> 4/9, other 1/3 -> 3/3 (n=3)');
	assert.equal(down.ok, false);
	if (!down.ok) assert.match(down.reason, /autopilot-merge 9\/9 -> 4\/9/);
	assert.equal(evalStep('looks fine').ok, false);

	const run = fake({}, { evalLine: 'eval: no rule moved (n=3)' });
	assert.equal(runAutopilotMerge(run.input).ok, true);
	assert.match(run.bodies[0] ?? '', /- eval: pass\n/);
	assert.match(run.bodies[0] ?? '', /eval: no rule moved \(n=3\)/);
});

test('an eval line where a rule moved down stops after the build and aborts the merge, before the commit', () => {
	const run = fake({}, { evalLine: 'eval: autopilot-merge 9/9 -> 4/9 (n=3)' });
	const outcome = runAutopilotMerge(run.input);
	assert.deepEqual(stepsOf(run.calls), ['merge', 'typecheck', 'tests', 'build', 'abort']);
	assertAborted(outcome, 'eval');
	if (!outcome.ok) assert.match(outcome.message, /moved a rule down/);
});

// The record's trace, as pending.ts add review takes it (f9a764f was reverted in eb0850a: merge.ts dropped --from, so the record was refused while
// a pickup item waited, and a merge that passed every check was reverted).
test('every trace form pending.ts takes reaches pending.ts add review unchanged', () => {
	const forms: [Parameters<typeof recordTraceArgs>[0], string][] = [
		[{ trace: 'new' }, '--trace new'],
		[{ trace: 'new', from: 'tr_pickup0001' }, '--trace new --from tr_pickup0001'],
		[{ trace: 'new', root: true }, '--trace new --root'],
		[{ trace: 'tr_pickup0001' }, '--trace tr_pickup0001'],
		[{ follows: 'r-7' }, '--follows r-7'],
		[{ trace: 'tr_pickup0001', follows: 'r-7' }, '--trace tr_pickup0001 --follows r-7'],
	];
	for (const [form, flags] of forms) {
		const run = fake({}, { traceArgs: recordTraceArgs(form) });
		assert.equal(runAutopilotMerge(run.input).ok, true);
		const record = run.calls.find((call) => call.includes('pending.ts')) ?? '';
		assert.match(record, new RegExp(`--task apd-x --body-file \\S+ ${flags}$`));
	}
});

test('a record that would be refused stops before any git call: main is unchanged and nothing is committed', () => {
	const run = fake({}, { recordCheck: { ok: false, exitCode: 2, message: 'item(s) are in pickup' } });
	const outcome = runAutopilotMerge(run.input);
	assert.deepEqual(run.calls, []);
	assert.equal(outcome.ok, false);
	if (!outcome.ok) {
		assert.equal(outcome.step, 'record-check');
		assert.equal(outcome.exitCode, 2);
		assert.match(outcome.message, /item\(s\) are in pickup/);
		assert.match(outcome.message, /nothing was merged/);
	}
});

describe('recordTraceCheck: the trace rule of pending.ts add review, checked before the merge', () => {
	const pickup = [{ id: 'q-1', trace: 'tr_pickup0001', title: 'A question' }];
	const base = { task: 'apd-x', taskKnown: true, waiting: pickup, followed: undefined };
	const refused = (check: ReturnType<typeof recordTraceCheck>, exitCode: number, pattern: RegExp) => {
		assert.equal(check.ok, false);
		if (!check.ok) {
			assert.equal(check.exitCode, exitCode);
			assert.match(check.message, pattern);
		}
	};

	test('--trace new alone is refused while a pickup item waits; --from <trace>, --root or that item\'s trace is accepted', () => {
		refused(recordTraceCheck({ ...base, trace: 'new' }), 2, /--trace new --from <trace>.*--trace new --root/s);
		assert.deepEqual(recordTraceCheck({ ...base, trace: 'new', from: 'tr_pickup0001' }), { ok: true });
		assert.deepEqual(recordTraceCheck({ ...base, trace: 'new', root: true }), { ok: true });
		assert.deepEqual(recordTraceCheck({ ...base, trace: 'tr_pickup0001' }), { ok: true });
		assert.deepEqual(recordTraceCheck({ ...base, waiting: [], trace: 'new' }), { ok: true });
	});

	test('a trace no pickup item carries, an invalid --from, and an unknown task are refused', () => {
		refused(recordTraceCheck({ ...base, trace: 'tr_otherwork01' }), 2, /a new review starts a new trace/);
		refused(recordTraceCheck({ ...base, trace: 'new', from: 'nope' }), 2, /invalid --from/);
		refused(recordTraceCheck({ ...base, trace: 'new', root: true, taskKnown: false }), 2, /--task apd-x: the plan has no such task/);
	});

	test('--follows: the item must exist, be picked up, carry the same trace and have no open comment', () => {
		const followed = { id: 'r-7', status: 'pickup', trace: 'tr_pickup0001', openComments: 0 };
		assert.deepEqual(recordTraceCheck({ ...base, follows: 'r-7', followed }), { ok: true });
		assert.deepEqual(recordTraceCheck({ ...base, follows: 'r-7', trace: 'new', followed }), { ok: true });
		refused(recordTraceCheck({ ...base, follows: 'r-7', followed: null }), 1, /no item "r-7" to follow up/);
		refused(recordTraceCheck({ ...base, follows: 'r-7', trace: 'tr_otherwork01', followed }), 2, /--follows r-7 continues its trace tr_pickup0001/);
		refused(recordTraceCheck({ ...base, follows: 'r-7', followed: { ...followed, status: 'pending' } }), 2, /still in Pending review/);
		refused(recordTraceCheck({ ...base, follows: 'r-7', followed: { ...followed, openComments: 2 } }), 1, /2 open comments/);
	});
});

describe('the restart that made a kept merge live is recorded for the task trail', () => {
	const recordAnswer = ok(`added r-1  (trace tr_abcdef123456)\nautopilot kept the merge ${MERGE_SHA} for r-1 and archived the card as merged by autopilot.\n`);
	const recorder = (): { restarts: Array<{ commit: string; forced: boolean; trace: string }>; recordRestart: MergeRunInput['recordRestart'] } => {
		const restarts: Array<{ commit: string; forced: boolean; trace: string }> = [];
		return { restarts, recordRestart: (restart) => restarts.push(restart) };
	};

	test('a plain restart is recorded once, under the record card\'s trace', () => {
		const seen = recorder();
		const run = fake({ 'bun /home/apps/cli/pending.ts': recordAnswer }, { recordRestart: seen.recordRestart });
		assert.equal(runAutopilotMerge(run.input).ok, true);
		assert.deepEqual(seen.restarts, [{ commit: MERGE_SHA, forced: false, trace: 'tr_abcdef123456' }]);
	});

	test('a restart that needed --force is recorded as forced', () => {
		const seen = recorder();
		const run = fake(
			{ 'bun /home/apps/cli/pending.ts': recordAnswer, 'bun /home/apps/cli/daemon.ts restart --force': ok('restarted'), 'bun /home/apps/cli/daemon.ts restart': failed('run it again with --force') },
			{ recordRestart: seen.recordRestart },
		);
		assert.equal(runAutopilotMerge(run.input).ok, true);
		assert.deepEqual(seen.restarts, [{ commit: MERGE_SHA, forced: true, trace: 'tr_abcdef123456' }]);
	});

	test('a failed restart and a reverted merge record no restart', () => {
		const failedRestart = recorder();
		runAutopilotMerge(fake({ 'bun /home/apps/cli/pending.ts': recordAnswer, 'bun /home/apps/cli/daemon.ts restart': failed('port in use') }, { recordRestart: failedRestart.recordRestart }).input);
		assert.deepEqual(failedRestart.restarts, []);
		const reverted = recorder();
		runAutopilotMerge(fake({ 'bun /home/apps/cli/pending.ts': ok('added r-1  (trace tr_abcdef123456)\nwaits for the user') }, { recordRestart: reverted.recordRestart }).input);
		assert.deepEqual(reverted.restarts, []);
	});
});

describe('--proof screenshots', () => {
	test('the record body holds them under ## Proof, in the form pending.ts add review embeds, after the checks', () => {
		const body = recordBody('What it did.', 'not needed', '', 'none', [], [{ file: '/shots/after.png', caption: 'After [view]' }, { file: '/shots/before.png', caption: 'Before' }]);
		assert.match(body, /## Checks\n\n[\s\S]*\n## Proof\n\n!\[After\s+view\]\(\/shots\/after\.png\)\n!\[Before\]\(\/shots\/before\.png\)\n$/);
		assert.doesNotMatch(recordBody('What it did.', 'not needed', ''), /## Proof/);
	});

	test('a merge with proof passes it into the record card it files', () => {
		const run = fake({}, { proof: [{ file: '/shots/after.png', caption: 'After' }] });
		assert.equal(runAutopilotMerge(run.input).ok, true);
		assert.match(run.bodies.join('\n'), /## Proof\n\n!\[After\]\(\/shots\/after\.png\)/);
	});
});

describe('proof required for a branch that changes the pages', () => {
	const pageDiff = { 'git diff --name-only main...peer-branch': ok('apps/cli/plan.ts\napps/web/ui/review/Card.svelte\n') };
	const callsGit = (calls: readonly string[]): boolean => calls.some((call) => call.startsWith('git merge') || call.startsWith('git symbolic-ref'));

	test('is refused before git is touched, naming the page files and the flags', () => {
		const run = fake(pageDiff);
		const outcome = runAutopilotMerge(run.input);
		assert.equal(outcome.ok, false);
		if (outcome.ok) return;
		assert.equal(outcome.exitCode, 2);
		assert.match(outcome.message, /apps\/web\/ui\/review\/Card\.svelte/);
		assert.match(outcome.message, /--proof .*--proof-dir .*--no-proof/s);
		assert.equal(callsGit(run.calls), false);
	});

	test('passes with --proof (and --proof-dir, which becomes proof) and with --no-proof, recorded', () => {
		assert.equal(runAutopilotMerge(fake(pageDiff, { proof: [{ file: '/s/a.png', caption: 'a' }] }).input).ok, true);
		const run = fake(pageDiff, { noProof: 'copy change only' });
		assert.equal(runAutopilotMerge(run.input).ok, true);
		assert.match(run.bodies.join('\n'), /## Proof\n\nno screenshot: copy change only\n/);
		assert.equal(runAutopilotMerge(fake(pageDiff, { noProof: '   ' }).input).ok, false);
	});

	test('a branch with no page change is unaffected', () => {
		assert.equal(runAutopilotMerge(fake({ 'git diff --name-only main...peer-branch': ok('apps/cli/plan.ts\napps/web/server.ts\n') }).input).ok, true);
	});

	test('the page files are the ui folder, style.css and the html shells only', () => {
		assert.deepEqual(pageFilesOf('apps/web/ui/a.ts\napps/web/public/style.css\napps/web/public/index.html\napps/web/public/sub/x.html\napps/web/test/x.ts\n'), ['apps/web/ui/a.ts', 'apps/web/public/style.css', 'apps/web/public/index.html']);
	});
});

describe('--proof-dir', () => {
	test('attaches the images sorted, with captions from captions.txt, and ignores other files', () => {
		const dir = path.join(scratch, 'shots');
		mkdirSync(dir);
		for (const name of ['b-after.png', 'a-before.PNG', 'c.webp', 'notes.md']) writeFileSync(path.join(dir, name), 'x');
		writeFileSync(path.join(dir, 'captions.txt'), 'a-before.PNG: Before the change\nb-after.png: After: the card\n');
		assert.deepEqual(proofFromDir(dir), [
			{ file: path.join(dir, 'a-before.PNG'), caption: 'Before the change' },
			{ file: path.join(dir, 'b-after.png'), caption: 'After: the card' },
			{ file: path.join(dir, 'c.webp'), caption: 'c.webp' },
		]);
	});

	test('takes at most 8 images, and CAPTION.txt works too', () => {
		const dir = path.join(scratch, 'many');
		mkdirSync(dir);
		for (let at = 0; at < 11; at++) writeFileSync(path.join(dir, `s${String(at).padStart(2, '0')}.png`), 'x');
		writeFileSync(path.join(dir, 'CAPTION.txt'), 's00.png: first\n');
		const shots = proofFromDir(dir);
		assert.equal(shots.length, 8);
		assert.equal(shots[0]?.caption, 'first');
		assert.equal(shots[7]?.file, path.join(dir, 's07.png'));
	});
});

// apd-merge-revert-reason: every abort or revert names the step that failed and prints that step's last 20 output lines.
const numbered = (count: number): string => Array.from({ length: count }, (_, at) => `output line ${at + 1}`).join('\n');
const LAST_20 = 'Last 20 lines of its output';

function assertReason(message: string, label: string): void {
	assert.match(message, new RegExp(`${label} failed`), message);
	assert.ok(message.includes(LAST_20), message);
	assert.ok(message.includes('output line 40') && message.includes('output line 21'), 'the last 20 lines are printed');
	assert.ok(!message.includes('output line 20\n') && !message.endsWith('output line 20'), 'and no earlier ones');
}

for (const [label, key, step] of [
	['git merge', 'git merge --no-ff', 'merge'],
	['typecheck', 'bun run typecheck', 'typecheck'],
	['tests', 'bun run test', 'tests'],
	['build', 'bun run build', 'build'],
	['signed commit', 'git commit -S', 'commit'],
] as const) {
	test(`a failed ${label} stop names the step and prints the last 20 lines of its output`, () => {
		const run = fake({ [key]: failed(numbered(40)) });
		const outcome = runAutopilotMerge(run.input);
		assert.equal(outcome.ok, false);
		if (!outcome.ok) {
			assert.equal(outcome.step, step);
			assertReason(outcome.message, label);
		}
	});
}

test('a record that did not keep the merge names the record step and prints the last 20 lines of pending.ts, with the revert', () => {
	const run = fake({ 'bun /home/apps/cli/pending.ts': ok(`${numbered(40)}\n`) });
	const outcome = runAutopilotMerge(run.input);
	assert.equal(outcome.ok, false);
	if (!outcome.ok) {
		assertReason(outcome.message, 'record');
		assert.match(outcome.message, /already reverted it/);
	}
});

test('a failed revert and a failed restart also name their step and print the last 20 lines', () => {
	const noKeep = { 'bun /home/apps/cli/pending.ts': ok('autopilot is off: the merge waits for the user.') };
	const reverted = runAutopilotMerge(fake({ ...noKeep, 'git revert': failed(numbered(40)) }).input);
	assert.equal(reverted.ok, false);
	if (!reverted.ok) assertReason(reverted.message, 'revert');
	const restarted = runAutopilotMerge(fake({ 'bun /home/apps/cli/daemon.ts restart': failed(numbered(40)) }).input);
	assert.equal(restarted.ok, false);
	if (!restarted.ok) assertReason(restarted.message, 'restart');
});

test('a failed eval line names the eval step and the rule that moved down', () => {
	const outcome = runAutopilotMerge(fake({}, { evalLine: 'eval: autopilot-merge 9/9 -> 4/9 (n=3)' }).input);
	assert.equal(outcome.ok, false);
	if (!outcome.ok) {
		assert.match(outcome.message, /eval line failed/);
		assert.match(outcome.message, /autopilot-merge 9\/9 -> 4\/9/);
	}
});

test('git refusing a merge over untracked files names each file, even when long output follows the list', () => {
	const refusal = `error: The following untracked working tree files would be overwritten by merge:\n\tapps/cli/new-one.ts\n\tspecs/new two.md\nPlease move or remove them before you merge.\nAborting\n${numbered(40)}`;
	const run = fake({ 'git merge --no-ff': failed(refusal) });
	const outcome = runAutopilotMerge(run.input);
	assert.equal(outcome.ok, false);
	if (!outcome.ok) {
		assert.match(outcome.message, /git merge failed/);
		assert.match(outcome.message, /untracked files in .*would be overwritten.*apps\/cli\/new-one\.ts.*specs\/new two\.md/s);
		assert.match(outcome.message, /move or delete (them|those files)/);
	}
});

// --approved <card>: with autopilot off, the merge runs on the user's own Complete of a review card that names this branch, once.
describe('merge.ts --approved <card> with autopilot off', () => {
	const off = { autopilot: { on: false, owner: 'project apd' } };
	const HEAD = 'd'.repeat(40);
	const card = (over: Partial<ApprovalCard> = {}): ApprovalCard => ({ id: 'r-9', kind: 'review', status: 'done', outcome: 'user-closed', title: 'Merge peer-branch?', body: 'Ready to merge `peer-branch` into main.', commits: `${'a'.repeat(40)}..${HEAD}`, completedByUser: true, ...over });
	const approved = (item: ApprovalCard | null, usedBy: string | null = null, branchHead: string | null = HEAD, uses: string[] = []): Partial<MergeRunInput> => ({ ...off, approval: { card: 'r-9', item, usedBy, branchHead }, recordApprovalUse: (card, commit) => uses.push(`${card} ${commit}`) });
	const refused = (run: Fake): string => {
		const outcome = runAutopilotMerge(run.input);
		assert.equal(outcome.ok, false);
		assert.deepEqual(run.calls, [], 'refused before any git call');
		return outcome.ok ? '' : outcome.message;
	};

	test('--eval deferred is refused with autopilot off even on an approved card: run the eval or ask with a question card', () => {
		const run = fake({}, { ...approved(card()), evalLine: 'deferred' });
		const outcome = runAutopilotMerge(run.input);
		assert.equal(outcome.ok, false);
		if (!outcome.ok) {
			assert.equal(outcome.step, 'input');
			assert.equal(outcome.exitCode, 2);
			assert.match(outcome.message, /only for a merge while autopilot is on/);
			assert.match(outcome.message, /Run the eval .* or ask the user .* question card/);
		}
		assert.ok(!stepsOf(run.calls).includes('merge'));
	});

	test('off with no flag refuses and points at --approved <card>', () => {
		assert.match(refused(fake({}, off)), /--approved <card>/);
	});

	test("off with the user's Complete on a card naming the branch merges, records the answer and restarts", () => {
		const run = fake({}, approved(card()));
		const outcome = runAutopilotMerge(run.input);
		assert.equal(outcome.ok, true);
		assert.deepEqual(stepsOf(run.calls), ['merge', 'typecheck', 'tests', 'build', 'commit', 'record', 'restart']);
		const record = run.calls.find((call) => call.includes('pending.ts')) ?? '';
		assert.doesNotMatch(record, /--merged/);
		assert.match(record, /--commits c{40}\.\.a{40}/);
		assert.match(run.bodies[0] ?? '', /## Approval\n\nThis merge ran on the user's answer to r-9, not on autopilot\.\n\n- user answer: r-9\n/);
		assert.match(run.bodies[0] ?? '', /## Checks\n\n- typecheck: pass/);
		assert.ok(run.lines.some((line) => line.includes("the user's answer to r-9") && line.includes('restarted')));
	});

	test("the user's click still waiting in pickup (user-complete) counts", () => {
		const run = fake({}, approved(card({ status: 'pickup', outcome: 'user-complete' })));
		assert.equal(runAutopilotMerge(run.input).ok, true);
	});

	test('a failing check aborts and a failed record reverts; neither restarts', () => {
		const run = fake({ 'bun run typecheck': failed('broke') }, approved(card()));
		assert.equal(runAutopilotMerge(run.input).ok, false);
		assert.deepEqual(stepsOf(run.calls).slice(-2), ['typecheck', 'abort']);
		const noRecord = fake({ 'bun /home/apps/cli/pending.ts': failed('boom') }, approved(card()));
		assert.equal(runAutopilotMerge(noRecord.input).ok, false);
		assert.deepEqual(stepsOf(noRecord.calls).slice(-3), ['record', 'revert', 'build']);
		assert.ok(!stepsOf(noRecord.calls).includes('restart'));
	});

	for (const [name, item, expected] of [
		['a card closed by autopilot', card({ outcome: 'autopilot', completedByUser: false }), /not the user's Complete/],
		['a card closed by a session (outcome closed)', card({ outcome: 'closed', completedByUser: false }), /not the user's Complete/],
		['a user-closed outcome the server has no click for (a forged trace line is not read)', card({ completedByUser: false }), /server has no record of the user's click/],
		['a click the server could not confirm (it is down)', card({ completedByUser: false, clickUnknown: "the dashboard server could not confirm the user's click (not running)" }), /could not confirm the user's click/],
		['a card still waiting in Pending review', card({ status: 'pending', outcome: '' }), /not the user's Complete/],
		['a question card', card({ kind: 'question' }), /must be a review card/],
		['a card that names another branch', card({ body: 'Merge other-branch?', title: 'Merge other-branch' }), /does not name the branch peer-branch/],
		['a card that only has the branch inside a longer name', card({ body: 'merge peer-branch-2', title: 'x' }), /does not name the branch peer-branch/],
		["a card of another project (not in this owner's inbox)", null, /no card r-9 in project apd/],
	] as const) {
		test(`${name} is refused before git`, () => {
			assert.match(refused(fake({}, approved(item))), expected);
		});
	}

	test('the merge uses the exact head the card names, and the use is written once the merge is committed', () => {
		const uses: string[] = [];
		const run = fake({}, approved(card(), null, HEAD, uses));
		assert.equal(runAutopilotMerge(run.input).ok, true);
		assert.ok(run.calls.includes(`git merge --no-ff --no-commit --no-edit ${HEAD}`));
		assert.deepEqual(uses, [`r-9 ${MERGE_SHA}`]);
		const useAt = run.calls.findIndex((call) => call.startsWith('git commit -S'));
		assert.ok(useAt > 0);
	});

	test('the head is the one commit the card declares in its commits field, compared in full: a range or one sha', () => {
		assert.equal(runAutopilotMerge(fake({}, approved(card({ commits: HEAD }))).input).ok, true);
		const head = /does not declare the head commit/;
		assert.match(refused(fake({}, approved(card({ commits: '' })))), head);
		assert.match(refused(fake({}, approved(card({ commits: `${'a'.repeat(40)},${HEAD}` })))), head);
		assert.match(refused(fake({}, approved(card({ commits: `${'a'.repeat(40)}..${HEAD},${'b'.repeat(40)}..${'c'.repeat(40)}` })))), head);
		assert.match(refused(fake({}, approved(card({ commits: `${'a'.repeat(40)}..${HEAD.slice(0, 12)}` })))), head);
		assert.match(refused(fake({}, approved(card({ commits: `${HEAD}..${'a'.repeat(40)}` })))), /names .* as its head, but the branch peer-branch is at/);
		assert.match(refused(fake({}, approved(card({ body: `merge peer-branch at ${HEAD}`, commits: '' })))), head);
		assert.match(refused(fake({}, approved(card(), null, 'e'.repeat(40)))), /but the branch peer-branch is at/);
		assert.match(refused(fake({}, approved(card(), null, null))), /no branch peer-branch/);
	});

	test('a card already used for a merge is refused', () => {
		assert.match(refused(fake({}, approved(card(), 'r-12'))), /already used for the merge recorded on r-12/);
	});

	test('with autopilot on the flag is accepted but not needed: the merge is the autopilot one', () => {
		const run = fake({}, { approval: { card: 'r-9', item: null, usedBy: null, branchHead: null } });
		assert.equal(runAutopilotMerge(run.input).ok, true);
		assert.ok(run.calls.some((call) => call.includes('--merged')));
	});
});

describe('the commands of a merge in a repo that is not bun with test:changed', () => {
	/** A repo folder on disk: its package.json scripts and lockfile are read from the merged tree (the fake run never touches it). */
	const repoWith = (name: string, scripts: Record<string, string>, lockfile: string): string => {
		const dir = path.join(scratch, name);
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts }));
		writeFileSync(path.join(dir, lockfile), '');
		return dir;
	};
	const PNPM_SCRIPTS = { test: 'vitest run', typecheck: 'tsc --noEmit', check: 'biome check .', build: 'vite build' };
	/** What the real tools answer in such a repo: bun has no pnpm lockfile install and no test:changed script. */
	const noTestChanged = { 'bun run test:changed': failed('error: Script not found "test:changed"', 1) };

	test('a pnpm repo with only a test script merges: typecheck, the full test script and build run with pnpm, and the record says the run was full and that nothing reran', () => {
		const repoDir = repoWith('fixture-pnpm', PNPM_SCRIPTS, 'pnpm-lock.yaml');
		const run = fake(noTestChanged, { repoDir });
		const outcome = runAutopilotMerge(run.input);
		assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
		assert.deepEqual(run.calls.filter((call) => /^(bun|pnpm) /.test(call) && !call.includes('.ts')), ['pnpm run typecheck', 'pnpm run test', 'pnpm run build']);
		const body = run.bodies[0] ?? '';
		assert.match(body, /## Checks\n\n- typecheck: pass\n- tests: pass\n- build: pass\n- eval: not needed\n- stop kinds: none\n/);
		assert.match(body, /tests scope: full: no test:changed script, ran pnpm run test\n/);
		assert.match(body, /rerun: none \(the runner is pnpm; only bun reruns failing test files alone\)\n/);
	});

	test('a failing full test run in a pnpm repo aborts with no bun test rerun, and says so', () => {
		const repoDir = repoWith('fixture-pnpm-fail', PNPM_SCRIPTS, 'pnpm-lock.yaml');
		const run = fake({ 'pnpm run test': { status: 1, stdout: 'apps/x/test/a.test.ts:\n(fail) broke\n', stderr: '' } }, { repoDir });
		const outcome = runAutopilotMerge(run.input);
		assert.ok(!run.calls.some((call) => call.startsWith('bun test')));
		assertAborted(outcome, 'tests');
		if (!outcome.ok) assert.match(outcome.message, /no rerun of failing test files: the runner is pnpm/);
	});

	test('a merge that changes pnpm-lock.yaml installs first, offline and frozen, and a repo setting adds --ignore-scripts and a check step', () => {
		const repoDir = repoWith('fixture-pnpm-lock', PNPM_SCRIPTS, 'pnpm-lock.yaml');
		const staged = { 'git diff --cached --name-only': ok('package.json\npnpm-lock.yaml\n') };
		const plain = fake(staged, { repoDir });
		assert.equal(runAutopilotMerge(plain.input).ok, true);
		assert.ok(plain.calls.indexOf('pnpm install --offline --frozen-lockfile') < plain.calls.indexOf('pnpm run typecheck'));
		const configured = fake(staged, { repoDir, mergeSettings: { install: 'pnpm install --prefer-offline --frozen-lockfile --ignore-scripts', check: 'pnpm run check' } });
		assert.equal(runAutopilotMerge(configured.input).ok, true);
		assert.deepEqual(configured.calls.filter((call) => call.startsWith('pnpm ')), ['pnpm install --prefer-offline --frozen-lockfile --ignore-scripts', 'pnpm run typecheck', 'pnpm run test', 'pnpm run check', 'pnpm run build']);
		const untouched = fake({}, { repoDir });
		runAutopilotMerge(untouched.input);
		assert.ok(!untouched.calls.some((call) => call.includes('install')), 'no install when no lockfile changed');
	});

	test('a failing install or check aborts the merge at its own step', () => {
		const repoDir = repoWith('fixture-pnpm-steps', PNPM_SCRIPTS, 'pnpm-lock.yaml');
		const install = fake({ 'git diff --cached --name-only': ok('pnpm-lock.yaml\n'), 'pnpm install': failed('ERR_PNPM_OFFLINE') }, { repoDir });
		const stoppedInstall = runAutopilotMerge(install.input);
		assertAborted(stoppedInstall, 'install');
		assert.ok(!install.calls.includes('pnpm run typecheck'));
		const check = fake({ 'pnpm run check': failed('lint broke') }, { repoDir, mergeSettings: { check: 'pnpm run check' } });
		assertAborted(runAutopilotMerge(check.input), 'check');
	});

	test('a repo with test:changed keeps today\'s commands whatever its other scripts, and bun keeps the per-file rerun', () => {
		const repoDir = repoWith('fixture-bun', { ...PNPM_SCRIPTS, 'test:changed': 'bun test/runner/run.ts --changed' }, 'bun.lock');
		const run = fake({ 'bun run test:changed': ok('Scope: by change: 3 files\n') }, { repoDir });
		assert.equal(runAutopilotMerge(run.input).ok, true);
		assert.deepEqual(run.calls.filter((call) => call.startsWith('bun run')), ['bun run typecheck', `bun run test:changed --since ${'c'.repeat(40)}`, 'bun run build']);
		assert.doesNotMatch(run.bodies[0] ?? '', /rerun: none/);
		const files = ['e2e/a/one.test.ts'];
		const rerun = fake({ 'bun run test:changed': FULL_RUN_FAILURE(files) }, { repoDir });
		assert.equal(runAutopilotMerge(rerun.input).ok, true);
		assert.ok(rerun.calls.includes('bun test --timeout 30000 e2e/a/one.test.ts'));
	});

	test('a tree with no test:changed, no test script and no configured test refuses at the tests step', () => {
		const repoDir = repoWith('fixture-no-tests', { typecheck: 'tsc', build: 'vite build' }, 'pnpm-lock.yaml');
		const run = fake({}, { repoDir });
		const outcome = runAutopilotMerge(run.input);
		assertAborted(outcome, 'tests');
		if (!outcome.ok) assert.match(outcome.message, /no test:changed script, no test script/);
	});

	test('the project\'s settings win: runner, test and {base}', () => {
		const repoDir = repoWith('fixture-settings', PNPM_SCRIPTS, 'package-lock.json');
		const found = mergeCommands({ settings: { runner: 'pnpm', test: 'pnpm run test --changed {base}' }, repoDir, base: 'abc', lockfileChanged: false });
		assert.ok(found.ok);
		if (found.ok) {
			assert.equal(found.commands.runner, 'pnpm');
			assert.deepEqual(found.commands.steps.map((step) => step.argv.join(' ')), ['pnpm run typecheck', 'pnpm run test --changed abc', 'pnpm run build']);
		}
		const npm = mergeCommands({ settings: undefined, repoDir, base: 'abc', lockfileChanged: true });
		assert.ok(npm.ok);
		if (npm.ok) assert.deepEqual(npm.commands.steps.map((step) => step.argv.join(' ')), ['npm ci --offline', 'npm run typecheck', 'npm run test', 'npm run build']);
	});

	test('merge settings are read per repo from project.json and refused when malformed', () => {
		// A project with no repos list is its home alone: the repo that holds the data folder, named by its folder.
		const home = path.join(scratch, 'home-repo');
		const base = path.join(home, '.agents', 'dashboard');
		mkdirSync(path.join(home, '.git'), { recursive: true });
		const env = { AGENT_PLANNER_PROJECT: home };
		const write = (merge: unknown): void => {
			mkdirSync(path.join(base, 'projects', 'p1'), { recursive: true });
			writeFileSync(path.join(base, 'projects', 'p1', 'project.json'), JSON.stringify({ id: 'p1', title: 'p1', status: 'active', merge }));
		};
		write(undefined);
		assert.deepEqual(mergeSettingsOf(base, 'p1', home, env), { ok: true, settings: undefined });
		assert.deepEqual(mergeSettingsOf(base, '', home, env), { ok: true, settings: undefined });
		write({ 'home-repo': { runner: 'pnpm', check: 'pnpm run check' } });
		const read = mergeSettingsOf(base, 'p1', home, env);
		assert.deepEqual(read.ok && read.settings, { runner: 'pnpm', check: 'pnpm run check' });
		write({ 'home-repo': { runner: 'yarn' } });
		assert.equal(mergeSettingsOf(base, 'p1', home, env).ok, false);
		write({ 'home-repo': { cmd: 'x' } });
		assert.equal(mergeSettingsOf(base, 'p1', home, env).ok, false);
		write({ 'home-repo': { test: '' } });
		assert.equal(mergeSettingsOf(base, 'p1', home, env).ok, false);
	});
});

describe('the record runs from the dashboard that is installed, pinned only for the dashboard repo', () => {
	const pinnable = { cli: (name: string, root?: string) => `${root ?? '/installed'}/apps/cli/${name}` };

	test('a repo that is not the dashboard is not pinned: the record and the restart run the installed dashboard CLIs, and the merge is kept', () => {
		const run = fake({}, { ...pinnable, repoDir: '/game', dashboardHome: '/dashboard' });
		assert.equal(runAutopilotMerge(run.input).ok, true);
		assert.ok(!run.calls.some((call) => call.includes('worktree')), 'no pinned tree for another repo');
		assert.match(run.calls.find((call) => call.includes('pending.ts')) ?? '', /^bun \/installed\/apps\/cli\/pending\.ts /);
		assert.ok(run.calls.includes('bun /installed/apps/cli/daemon.ts restart'));
		assert.ok(!run.calls.some((call) => call.startsWith('git revert')), 'a kept merge is not reverted');
	});

	test('the dashboard repo is pinned, and the record runs from the pinned tree', () => {
		const run = fake({}, { ...pinnable, repoDir: '/dashboard', dashboardHome: '/dashboard' });
		assert.equal(runAutopilotMerge(run.input).ok, true);
		const added = run.calls.find((call) => call.startsWith('git worktree add --detach')) ?? '';
		assert.ok(added, 'the dashboard repo is pinned before git merges');
		const pinnedDir = /--detach (\S+) HEAD/.exec(added)?.[1] ?? '';
		assert.match(run.calls.find((call) => call.includes('pending.ts')) ?? '', new RegExp(`^bun ${pinnedDir}/apps/cli/pending\\.ts `));
		assert.ok(run.calls.includes('bun /installed/apps/cli/daemon.ts restart'), 'the restart is the installed dashboard');
	});

	test('a dashboard checkout inside the merge repo is refused before git merges (never run unpinned)', () => {
		const run = fake({}, { ...pinnable, repoDir: '/parent', dashboardHome: '/parent/vendor/dashboard' });
		const outcome = runAutopilotMerge(run.input);
		assert.equal(outcome.ok, false);
		if (!outcome.ok) assert.match(outcome.message, /inside \/parent \(at vendor\/dashboard\)/);
		assert.ok(!run.calls.some((call) => call.startsWith('git merge --no-ff') || call.includes('worktree')));
	});

	test('a dashboard checkout beside the merge repo (a name that only shares a prefix) is not inside it', () => {
		const run = fake({}, { ...pinnable, repoDir: '/game', dashboardHome: '/game-dashboard' });
		assert.equal(runAutopilotMerge(run.input).ok, true);
		assert.ok(!run.calls.some((call) => call.includes('worktree')));
	});

	test('a pin that fails still merges nothing for the dashboard repo', () => {
		const run = fake({ 'git worktree add': failed('no room', 128) }, { ...pinnable, repoDir: '/dashboard', dashboardHome: '/dashboard' });
		const outcome = runAutopilotMerge(run.input);
		assert.equal(outcome.ok, false);
		assert.ok(!run.calls.some((call) => call.startsWith('git merge --no-ff')));
	});
});

describe('the record names the repo it reads git in', () => {
	const recordOf = (run: Fake): string => run.calls.find((call) => call.includes('pending.ts')) ?? '';

	test('--repo is added to the record of an autopilot merge (--merged)', () => {
		const run = fake({}, { recordRepo: 'fe' });
		assert.equal(runAutopilotMerge(run.input).ok, true);
		assert.match(recordOf(run), / --merged a{40} .* --trace new --repo fe$/);
	});

	test("--repo is added to the record of a user-approved merge (--commits), the dashboard's checkout by its flag", () => {
		const head = 'd'.repeat(40);
		const card: ApprovalCard = { id: 'r-9', kind: 'review', status: 'pickup', outcome: 'user-complete', title: 'peer-branch', body: 'peer-branch', commits: `${'e'.repeat(40)}..${head}`, completedByUser: true };
		const run = fake({}, { autopilot: { on: false, owner: 'project apd' }, approval: { card: 'r-9', item: card, usedBy: null, branchHead: head }, recordRepo: '@dashboard' });
		assert.equal(runAutopilotMerge(run.input).ok, true);
		assert.match(recordOf(run), / --commits c{40}\.\.a{40} .* --repo @dashboard$/);
	});

	test('--merge-repo carries the folder of a repo the project does not list, on both record forms', () => {
		const run = fake({}, { recordMergeRepo: '/games/fe' });
		assert.equal(runAutopilotMerge(run.input).ok, true);
		assert.match(recordOf(run), / --merged a{40} .* --trace new --merge-repo \/games\/fe$/);
		assert.ok(!recordOf(run).includes('--repo '));
	});

	test('with no repo named the record has no --repo', () => {
		const run = fake();
		runAutopilotMerge(run.input);
		assert.ok(!recordOf(run).includes('--repo'));
	});

	test('a record refused for its repo stops before git merges (nothing merged, nothing to revert)', () => {
		const run = fake({}, { recordCheck: { ok: false, exitCode: 1, message: '/stranger is not one of the project repos' } });
		const outcome = runAutopilotMerge(run.input);
		assert.equal(outcome.ok, false);
		if (!outcome.ok) assert.equal(outcome.step, 'record-check');
		assert.ok(!run.calls.some((call) => call.startsWith('git merge')));
	});
});
