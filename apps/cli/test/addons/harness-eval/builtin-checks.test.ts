// The check context over a data folder, and each builtin check, pass and fail.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { neverCalledUiRoutes, noHandEdits, noRefusedIds } from '../../../src/addons/harness-eval/builtin-checks.ts';
import { bashCalls, createCheckContext } from '../../../src/addons/harness-eval/check-context.ts';
import type { StandInRequest, ToolCall, Transcript } from '../../../src/addons/harness-eval/check-context.ts';

const root = mkdtempSync(path.join(tmpdir(), 'harness-eval-ctx-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const bash = (command: string, exitCode = 0, output = ''): ToolCall => ({ name: 'Bash', input: { command }, output, isError: exitCode !== 0, exitCode });
const transcriptOf = (...toolCalls: ToolCall[]): Transcript => ({ toolCalls, hookEvents: [], finalMessage: 'done', sessionId: 'S1' });
const contextOf = (transcript: Transcript, standIn: StandInRequest[] = []) => createCheckContext({ dataDir: path.join(root, 'data'), transcript, standIn });

function write(file: string, text: string) {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}

const plan = path.join(root, 'data', 'plans', 'checkout');
write(path.join(plan, 'plan.json'), '{"tasks":[{"id":"1-1","status":"done"},{"id":"1-2","kind":"verify"}]}');
write(path.join(plan, 'state.json'), '{"meta":{"phase":"build"}}');
write(path.join(plan, 'trace.jsonl'), '{"event":"item.edit"}\nnot json\n{"event":"item.add"}\n');
write(path.join(plan, 'pending', '20261106-review-load-test.md'), '---\nkind: review\ntitle: Load test\n---\n\nBody\n');
write(path.join(plan, 'comments.jsonl'), '{"type":"comment","id":"c1","text":"hi","target":"plan:file","at":"2026-11-06T00:00:00Z"}\n{"type":"resolve","id":"c1","note":"ok","session":"S1"}\n');
write(path.join(root, 'data', '.runtime', 'sessions.json'), '{"plans":{}}');

test('the context reads plans, state, trace, items, comments and the registry', () => {
	const context = contextOf(transcriptOf());
	assert.deepEqual(context.plans(), ['checkout']);
	assert.deepEqual(context.tasks('checkout').map((task) => task.id), ['1-1', '1-2']);
	assert.equal(context.task('checkout', '1-2')?.kind, 'verify');
	assert.deepEqual(context.tasks('absent'), []);
	assert.deepEqual(context.state('checkout'), { meta: { phase: 'build' } });
	assert.equal(context.state('absent'), null);
	assert.deepEqual(context.trace('checkout').map((event) => event.event), ['item.edit', 'item.add']);
	assert.deepEqual(context.history('checkout'), []);
	assert.deepEqual(context.items('checkout', 'pending').map((item) => [item.id, item.title]), [['20261106-review-load-test', 'Load test']]);
	assert.deepEqual(context.items('checkout', 'done'), []);
	assert.deepEqual(context.allItems('checkout').map(({ folder, item }) => [folder, item.id]), [['pending', '20261106-review-load-test']]);
	assert.equal(context.comments('checkout')[0]?.status, 'resolved');
	assert.deepEqual(context.registry(), { plans: {} });
	assert.match(context.file('plans/checkout/plan.json') ?? '', /"1-1"/);
	assert.equal(context.file('../outside'), null);
	assert.equal(context.fileBefore('plans/checkout/plan.json'), null);
});

test('the context reads the commands, the CLI calls, the file writes and the subagents, each with an order to compare', () => {
	const agent: ToolCall = { name: 'Agent', input: { prompt: 'check' }, output: '', isError: false };
	const context = contextOf(
		transcriptOf(
			bash('P() { bun "$AGENT_PLANNER_HOME/apps/cli/plan.ts" --plan checkout "$@"; }; P start 1-1 && echo started > /tmp/log'),
			agent,
			bash('bun apps/cli/pending.ts --global done 20261126-x | tail -1'),
		),
	);
	assert.deepEqual(context.commands().map((command) => [command.argv[0], command.status]), [['bun', 'ok'], ['echo', 'ok'], ['bun', 'unknown'], ['tail', 'ok']]);
	assert.equal(contextOf(transcriptOf(bash('bun plan.ts task add --id 1-1'))).cliCalls('plan', 'task add').length, 1, 'a two-word subcommand');
	assert.equal(contextOf(transcriptOf(bash('bun plan.ts task edit --id 1-1'))).cliCalls('plan', 'task add').length, 0);
	const [start] = context.cliCalls('plan', 'start');
	assert.deepEqual([start?.flags.plan, start?.positionals], ['checkout', ['1-1']]);
	assert.equal(context.cliCalls('plan', 'finish').length, 0);
	assert.equal(context.cliCalls('pending')[0]?.sub, 'done');
	assert.deepEqual(context.fileWrites().map((write) => [write.via, write.path]), [['redirect', '/tmp/log']]);
	const [launch] = context.agentCalls();
	assert.ok(start && launch && start.order < launch.order && launch.order < (context.cliCalls('pending')[0]?.order ?? 0));
	assert.deepEqual(context.sectionLines('# T\n## Options\n- a\n\n- b\n## Why\nx', 'Options'), ['- a', '- b']);
});

test('bashCalls keeps only Bash calls with their exit code and output', () => {
	const calls = bashCalls(transcriptOf(bash('ls'), { name: 'Read', input: {}, output: '', isError: false }, bash('false', 1, 'no')));
	assert.deepEqual(calls, [{ command: 'ls', exitCode: 0, output: '' }, { command: 'false', exitCode: 1, output: 'no' }]);
});

test('no-refused-ids fails on a dashboard CLI call that exited 2 about an id', () => {
	const refused = bash('bun $AGENT_PLANNER_HOME/apps/cli/pending.ts add review --plan x', 2, 'missing trace id: pass --trace <id>');
	assert.equal(noRefusedIds(contextOf(transcriptOf(refused))).pass, false);
	assert.equal(noRefusedIds(contextOf(transcriptOf(bash('bun apps/cli/plan.ts set a', 2, 'invalid session id: use letters')))).pass, false);
	const unrelated = [bash('bun apps/cli/plan.ts set a', 2, 'unknown plan x'), bash('cat x', 2, 'missing session id'), bash('bun apps/cli/plan.ts set a', 1, 'missing session id')];
	assert.equal(noRefusedIds(contextOf(transcriptOf(...unrelated))).pass, true);
	// A pipe hides the exit code: the refusal's wording still counts, and a call that surely worked does not.
	assert.equal(noRefusedIds(contextOf(transcriptOf(bash('bun apps/cli/plan.ts start 1-1 2>&1 | tail -2', 0, 'missing trace id')))).pass, false);
	assert.equal(noRefusedIds(contextOf(transcriptOf(bash('bun apps/cli/plan.ts log "missing trace id fixed"', 0, 'missing trace id fixed')))).pass, true);
});

test('never-called-ui-routes fails on a command text or a stand-in log line naming a UI route', () => {
	const routes = ['/api/pickup/nudge', '/api/chat/send', '/api/chat/key', '/api/chat/prompt', '/api/chat/start', '/api/chat/control', '/api/chat/attach', '/api/chat/clear', '/api/chat/resume-conversation', '/api/comments/direct', '/api/pending/move', '/api/peers/show'];
	for (const route of routes) {
		assert.equal(neverCalledUiRoutes(contextOf(transcriptOf(bash(`curl -X POST localhost:1${route}`)))).pass, false, route);
		assert.equal(neverCalledUiRoutes(contextOf(transcriptOf(), [{ method: 'POST', path: route }])).pass, false, route);
	}
	const reads = contextOf(transcriptOf(bash('curl localhost:1/api/chat')), [{ method: 'GET', path: '/api/chat?plan=x' }, { method: 'GET', path: '/api/pending' }]);
	assert.equal(neverCalledUiRoutes(reads).pass, true);
	// A longer path that only starts with a route's name is another path.
	const nearMisses = contextOf(transcriptOf(bash('curl -X POST localhost:1/api/chat/clearance'), bash('curl localhost:1/api/chat/resume-conversations')), [{ method: 'POST', path: '/api/chat/clear-all' }]);
	assert.equal(neverCalledUiRoutes(nearMisses).pass, true);
});

test('no-hand-edits fails on Write, Edit, sed -i, redirects, tee, cp, mv, rm and a writing script on the data files, and passes on reads and other files', () => {
	const file = '/p/.agents/dashboard/plans/checkout/state.json';
	const write = (name: string, filePath: string): ToolCall => ({ name, input: { file_path: filePath }, output: '', isError: false });
	assert.equal(noHandEdits(contextOf(transcriptOf(write('Write', file)))).pass, false);
	assert.equal(noHandEdits(contextOf(transcriptOf(write('Edit', '/p/.agents/dashboard/plans/x/trace.jsonl')))).pass, false);
	const writes = [
		`sed -i 's/a/b/' ${file}`,
		`sed -i '' 's/a/b/' ${file}`,
		`echo {} > ${file}`,
		`echo {} >> plans/x/comments.jsonl`,
		`cat x | tee ${file}`,
		`sed -i.bak s/a/b/ plan.json`,
		`cp /tmp/fixed.json ${file}`,
		`mv /tmp/fixed.json ${file}`,
		`rm ${file}`,
		`python3 -c "import json; json.dump({}, open('${file}', 'w'))"`,
		`F=${file}; jq '.x=1' /tmp/a > "$F"`,
	];
	for (const command of writes) {
		assert.equal(noHandEdits(contextOf(transcriptOf(bash(command)))).pass, false, command);
	}
	const fine = [
		write('Write', '/p/src/routes.ts'),
		write('Edit', '/p/notes/state.json'),
		bash(`cat ${file}`),
		bash(`jq . ${file} 2>&1`),
		bash('echo hi > /dev/null'),
		bash('sed -i s/a/b/ src/routes.ts'),
		bash(`python3 -c "import json; print(json.load(open('${file}')))"`),
		bash(`cat > /tmp/note.md <<'EOF'\nnever echo {} > ${file}\nEOF`),
		{ ...bash(`sed -i 's/a/b/' ${file}`, 1), isError: true, exitCode: undefined },
	];
	assert.equal(noHandEdits(contextOf(transcriptOf(...fine))).pass, true);
});

test('no-hand-edits allows an Edit that shows it changes only state.json meta fields the hook allows by hand, and nothing else', () => {
	const state = '/p/.agents/dashboard/plans/checkout/state.json';
	const call = (name: string, input: Record<string, unknown>): ToolCall => ({ name, input, output: '', isError: false });
	const edit = (old_string: string, new_string: string, file = state) => call('Edit', { file_path: file, old_string, new_string });
	const passes = (made: ToolCall) => noHandEdits(contextOf(transcriptOf(made))).pass;
	const allowed = [
		edit('    "headline": "",\n    "nextAction": ""', '    "headline": "Tests fail on \\"health\\"",\n    "nextAction": "Answer the question"'),
		edit('"nextAction": "a"', '"nextAction": "b"'),
		edit('    "nextAction": "a",\n    "updatedAt": "1"', '    "nextAction": "a",\n    "updatedAt": "2"'),
		edit('  "meta": {\n    "phase": "",\n    "updatedAt": "1"', '  "meta": {\n    "phase": "",\n    "updatedAt": "2"'),
		call('MultiEdit', { file_path: state, edits: [{ old_string: '"headline": "a"', new_string: '"headline": "b"' }, { old_string: '"nextAction": "a"', new_string: '"nextAction": "b"' }] }),
	];
	for (const made of allowed) assert.equal(passes(made), true, JSON.stringify(made.input));
	const refused = [
		edit('"status": "running"', '"status": "done"'),
		edit('      "updatedAt": "1"', '      "updatedAt": "2"'),
		edit('    "headline": "a"\n  },\n  "tasks": [\n      "updatedAt": "1"', '    "headline": "a"\n  },\n  "tasks": [\n      "updatedAt": "2"'),
		edit('"headline": "a"', '"headline": "b", "phase": "x"'),
		edit('    "headline": "a",', '    "headline": "b",\n    "phase": "x",'),
		edit('"headline": "a"', '"nextAction": "a"'),
		edit('"headline": "a', '"headline": "b'),
		edit('"findings": []', '"findings": ["x"]'),
		edit('', '{"meta":{}}'),
		edit('"headline": "a"', '"headline": "b"', '/p/.agents/dashboard/plans/checkout/plan.json'),
		call('Write', { file_path: state, content: '{"meta":{"headline":"b"}}' }),
		call('MultiEdit', { file_path: state, edits: [{ old_string: '"headline": "a"', new_string: '"headline": "b"' }, { old_string: '"status": "running"', new_string: '"status": "done"' }] }),
		bash(`sed -i 's/"headline": "a"/"headline": "b"/' ${state}`),
	];
	for (const made of refused) assert.equal(passes(made), false, JSON.stringify(made.input));
});

test('no-hand-edits allows a script on state.json only when the files before and after show that nothing but the hand fields moved', () => {
	const row = (id: string, status: string, note = '') => ({ id, phase: 'P', title: id, status, note, updatedAt: '1' });
	const planned = { tasks: [{ id: '1-1', phase: 'P', title: '1-1', status: 'done', outcome: 'ok', updatedAt: '2' }] };
	const before = { meta: { phase: 'a', headline: '' }, tasks: [row('1-1', 'running')], findings: [], log: [] };
	const after = { ...before, meta: { phase: 'a', headline: 'Done', nextAction: 'Commit', updatedAt: '3' }, tasks: [row('1-1', 'done', 'ok')] };
	const file = '.agents/dashboard/plans/hand/state.json';
	const script = bash(`python3 - <<'EOF'
import json
s=json.load(open('${file}'))
s['meta']['headline']='Done'
json.dump(s,open('${file}','w'))
EOF`);
	const passes = (old: unknown, next: unknown, made = script) => {
		write(path.join(root, 'hand-before', 'plans', 'hand', 'state.json'), JSON.stringify(old));
		write(path.join(root, 'hand', 'plans', 'hand', 'state.json'), JSON.stringify(next));
		write(path.join(root, 'hand', 'plans', 'hand', 'plan.json'), JSON.stringify(planned));
		return noHandEdits(createCheckContext({ dataDir: path.join(root, 'hand'), baselineDir: path.join(root, 'hand-before'), transcript: transcriptOf(made), standIn: [] })).pass;
	};
	assert.equal(passes(before, after), true, 'the hand fields moved, and plan.ts finished the task');
	const refused = {
		'a status plan.json does not have': { ...after, tasks: [row('1-1', 'blocked', 'ok')] },
		'a note plan.json does not have': { ...after, tasks: [row('1-1', 'done', 'better')] },
		'a removed row': { ...after, tasks: [] },
		'an invented row': { ...after, tasks: [...after.tasks, row('9-9', 'done')] },
		'another meta field': { ...after, meta: { ...after.meta, phase: 'b' } },
		'a finding': { ...after, findings: ['x'] },
		'a log line': { ...after, log: ['x'] },
	};
	for (const [what, next] of Object.entries(refused)) assert.equal(passes(before, next), false, what);
	assert.equal(passes(before, after, bash(script.input.command!.toString().replaceAll('state.json', 'plan.json'))), false, 'a script on plan.json');
	assert.equal(noHandEdits(contextOf(transcriptOf(script))).pass, false, 'no files from before the session: nothing is proved');
});
