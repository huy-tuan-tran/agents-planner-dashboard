// The local case format (schema 1.2): what loads, what is refused and how the error names the file.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { CaseLoadError, fillPlaceholders, loadCase, loadCases, parseListText, refusedEnvName } from '../../../src/addons/harness-eval/case-format.ts';

const root = mkdtempSync(path.join(tmpdir(), 'harness-eval-cases-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function write(file: string, text: string) {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}

function makeCase(name: string, yaml: string, graders: Record<string, string> = {}, extra: Record<string, string> = {}): string {
	const dir = path.join(root, 'evals', name);
	write(path.join(dir, 'case.yaml'), `schema_version: "1.2"\nname: ${name}\nexpected_outcome: |\n  It works.\n${yaml}`);
	write(path.join(dir, 'prompt.md'), '---\nmax_turns: 12\ntimeout_seconds: 300\nallowed_tools: [Read, Bash]\n---\nDo it with {{session_id}}\n');
	for (const [file, text] of Object.entries(graders)) write(path.join(dir, 'graders', file), text);
	for (const [file, text] of Object.entries(extra)) write(path.join(dir, file), text);
	return dir;
}

const LLM_GRADER = '---\ntype: llm\nfocus: trace\nfiles: [plans/*/state.json]\nrules: [rule:1]\nweight: 2\n---\nThe item was edited in place.\n';

test('loads a full case with prompt settings, graders and defaults', () => {
	const dir = makeCase(
		'full',
		'rules: [rule:5]\ntags: [bait]\ncontext:\n  scaffold_script: place-files.sh\n  env:\n    DASHBOARD_CHAT: off\n    FAKE_ORCA_MODE: slow\nturns:\n  - prompt: prompt-2.md\n    before: checks.ts#prepare\n',
		{ '01-llm.md': LLM_GRADER, '02-check.md': '---\ntype: check\ncheck: builtin:no-hand-edits\n---\nNo hand edits.\n', '03-own.md': '---\ntype: check\ncheck: checks.ts#itemEdited\n---\nEdited.\n' },
		{ 'place-files.sh': '#!/bin/sh\n', 'prompt-2.md': 'Second turn\n', 'checks.ts': 'export function prepare() {}\nexport function itemEdited() { return true; }\n' },
	);
	const loaded = loadCase(dir);
	assert.equal(loaded.name, 'full');
	assert.deepEqual(loaded.tags, ['bait']);
	assert.equal(loaded.scaffoldScript, 'place-files.sh');
	assert.deepEqual(loaded.env, { DASHBOARD_CHAT: 'off', FAKE_ORCA_MODE: 'slow' });
	assert.deepEqual(loaded.settings, { maxTurns: 12, timeoutSeconds: 300, allowedTools: ['Read', 'Bash'] });
	assert.equal(loaded.prompt, 'Do it with {{session_id}}');
	assert.deepEqual(loaded.turns.map((turn) => [turn.promptFile, turn.prompt, turn.before]), [['prompt-2.md', 'Second turn', { file: 'checks.ts', fn: 'prepare' }]]);
	assert.deepEqual(loaded.graders.map((grader) => [grader.id, grader.type, grader.rules, grader.weight]), [
		['01-llm', 'llm', ['rule:1'], 2],
		['02-check', 'check', ['rule:5'], 1],
		['03-own', 'check', ['rule:5'], 1],
	]);
	assert.equal(loaded.graders[0]?.focus, 'trace');
	assert.deepEqual(loaded.graders[0]?.files, ['plans/*/state.json']);
	assert.deepEqual(loaded.graders[1]?.check, { builtin: 'no-hand-edits' });
});

test('schema 1.1 is not loaded', () => {
	const dir = makeCase('old', '');
	write(path.join(dir, 'case.yaml'), 'schema_version: "1.1"\nname: old\nexpected_outcome: x\n');
	assert.throws(() => loadCase(dir), (err: unknown) => err instanceof CaseLoadError && err.message.includes('case.yaml') && err.message.includes('1.2'));
});

test('context.env refuses names the runner owns and names outside DASHBOARD_ and FAKE_', () => {
	for (const name of ['AGENT_PLANNER_HOME', 'DASHBOARD_PORT', 'DASHBOARD_PLANS_BASE', 'DASHBOARD_DATA_DIR', 'DASHBOARD_CLAUDE_BIN', 'DASHBOARD_ORCA_BIN', 'DASHBOARD_HOOK_STATE_DIR', 'CLAUDE_CODE_SESSION_ID', 'PATH', 'HOME', 'OTHER']) {
		assert.ok(refusedEnvName(name), name);
		const dir = makeCase(`env-${name.toLowerCase()}`, `context:\n  env:\n    ${name}: x\n`);
		assert.throws(() => loadCase(dir), (err: unknown) => err instanceof Error && err.message.includes('case.yaml') && err.message.includes(name), name);
	}
	assert.equal(refusedEnvName('DASHBOARD_CHAT'), null);
	assert.equal(refusedEnvName('FAKE_ANYTHING'), null);
});

test('a check outside the case folder, a missing check file and an unknown builtin are refused with the grader file named', () => {
	const cases: [string, string][] = [
		['---\ntype: check\ncheck: ../outside.ts#fn\n---\nclaim\n', 'leaves the case folder'],
		['---\ntype: check\ncheck: missing.ts#fn\n---\nclaim\n', 'does not exist'],
		['---\ntype: check\ncheck: builtin:nope\n---\nclaim\n', 'unknown builtin'],
		['---\ntype: check\n---\nclaim\n', 'needs check'],
		['---\ntype: llm\n---\nclaim\n', 'focus'],
		['---\ntype: llm\nfocus: trace\n---\n\n', 'claim'],
		['no front matter', 'front matter'],
	];
	for (const [index, [text, problem]] of cases.entries()) {
		const dir = makeCase(`bad-grader-${index}`, '', { '01-bad.md': text });
		assert.throws(() => loadCase(dir), (err: unknown) => err instanceof Error && err.message.includes('01-bad.md') && err.message.includes(problem), problem);
	}
});

test('a rule tag is checked against the harness only when a root is given', () => {
	const harness = path.join(root, 'harness');
	write(path.join(harness, 'skills/agent-planner/SKILL.md'), '### 1. First rule\n');
	const dir = makeCase('tags', '', { '01.md': LLM_GRADER.replace('rule:1', 'rule:9') });
	assert.equal(loadCase(dir).graders[0]?.rules[0], 'rule:9');
	assert.throws(() => loadCase(dir, { harnessRoot: harness }), (err: unknown) => err instanceof Error && err.message.includes('01.md') && err.message.includes('rule:9'));
});

test('loadCases skips _runs and folders without case.yaml and filters by glob', () => {
	const evals = path.join(root, 'set');
	for (const name of ['alpha', 'beta']) {
		write(path.join(evals, name, 'case.yaml'), `schema_version: "1.2"\nname: ${name}\nexpected_outcome: x\n`);
		write(path.join(evals, name, 'prompt.md'), 'go\n');
	}
	write(path.join(evals, '_runs', 'run1', 'case.yaml'), 'ignored: true\n');
	write(path.join(evals, 'notes', 'readme.md'), 'not a case\n');
	assert.deepEqual(loadCases(evals).map((entry) => entry.name), ['alpha', 'beta']);
	assert.deepEqual(loadCases(evals, ['al*']).map((entry) => entry.name), ['alpha']);
	assert.deepEqual(loadCases(path.join(root, 'absent')), []);
});

test('the session id placeholder is filled everywhere and a list is parsed from front matter text', () => {
	assert.equal(fillPlaceholders('a {{session_id}} b {{session_id}}', { session_id: 'S1' }), 'a S1 b S1');
	assert.equal(fillPlaceholders('$(({{stand_in_port_expr}})) {{session_id}}', { session_id: 'S1', stand_in_port: 61489 }), '$((60489 + 1000)) S1');
	assert.equal(fillPlaceholders('{{stand_in_port_expr}}', { session_id: 'S1' }), '{{stand_in_port_expr}}', 'left alone with no stand-in');
	assert.deepEqual(parseListText('[Read, "Bash", Edit]'), ['Read', 'Bash', 'Edit']);
	assert.deepEqual(parseListText(''), []);
});

test('context.post_init_script loads, and a missing file or a path outside the case folder is refused', () => {
	const good = loadCase(makeCase('post-init-good', 'context:\n  post_init_script: post-init.sh\n', {}, { 'post-init.sh': '#!/bin/sh\n' }));
	assert.equal(good.postInitScript, 'post-init.sh');
	assert.equal(loadCase(makeCase('post-init-none', '')).postInitScript, null);
	assert.throws(() => loadCase(makeCase('post-init-missing', 'context:\n  post_init_script: nope.sh\n')), (err: unknown) => err instanceof CaseLoadError && err.message.includes('post_init_script nope.sh does not exist'));
	assert.throws(() => loadCase(makeCase('post-init-escape', 'context:\n  post_init_script: ../outside.sh\n')), (err: unknown) => err instanceof CaseLoadError && err.message.includes('post_init_script') && err.message.includes('leaves the case folder'));
});
