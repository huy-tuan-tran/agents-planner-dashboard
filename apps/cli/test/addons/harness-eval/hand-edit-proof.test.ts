// no-hand-edits against files the real plan.ts wrote: a script may move meta's hand fields, and every other difference needs a CLI's own record.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, test } from 'bun:test';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { noHandEdits } from '../../../src/addons/harness-eval/builtin-checks.ts';
import { createCheckContext } from '../../../src/addons/harness-eval/check-context.ts';
import type { ToolCall } from '../../../src/addons/harness-eval/check-context.ts';

const root = mkdtempSync(path.join(tmpdir(), 'hand-edit-proof-'));
const data = path.join(root, '.agents', 'dashboard');
const seed = path.join(root, 'seed');
const before = path.join(root, 'before');
const PLAN_CLI = path.resolve(import.meta.dir, '../../../plan.ts');
const AS = '--session 00000000-0000-4000-8000-0000000000e1 --trace new';
const F = '.agents/dashboard/plans/hand';
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(command: string): ToolCall {
	const result = Bun.spawnSync(['bash', '-c', command], { cwd: root, env: { ...process.env, AGENT_PLANNER_DATA: data } });
	assert.equal(result.exitCode, 0, `${command}\n${result.stderr.toString()}`);
	return { name: 'Bash', input: { command }, output: result.stdout.toString(), isError: false, exitCode: 0 };
}
const plan = (args: string) => run(`bun ${PLAN_CLI} --plan hand ${args} ${AS}`);
const cli = (name: string, args: string) => run(`bun ${path.resolve(PLAN_CLI, '..', name)} ${args} ${AS}`);

beforeAll(() => {
	mkdirSync(data, { recursive: true });
	createPlan(data, { id: 'hand', title: 'Hand' });
	createPlan(data, { id: 'other', title: 'Other' });
	for (const id of ['t1', 't2', 't3']) plan(`task add --id ${id} --title ${id} --phase p1 --owner me`);
	plan("log event 'seeded'");
	cpSync(data, seed, { recursive: true });
});

/** A `bun -e` script, run for real: `s` is state.json and save() writes it back. */
const script = (body: string, { cd = '', file = `${F}/state.json` } = {}) =>
	`${cd ? `cd ${cd} && ` : ''}bun -e 'const fs=require("fs");const p="${file}";const s=JSON.parse(fs.readFileSync(p));const load=(f)=>JSON.parse(fs.readFileSync(f));const put=(f,v)=>fs.writeFileSync(f,JSON.stringify(v,null,2));${body}'`;
const HEADLINE = 's.meta.headline="h";s.meta.nextAction="n";s.meta.updatedAt=new Date().toISOString();';
const headline = () => script(`${HEADLINE}put(p,s)`);

/** Whether the check passes a session that ran these: plan.ts commands (given by their arguments), then a script. */
function verdict(commands: (string | (() => ToolCall))[], last: string, arrange: () => void = () => {}): { pass: boolean; detail: string } {
	rmSync(data, { recursive: true, force: true });
	rmSync(before, { recursive: true, force: true });
	cpSync(seed, data, { recursive: true });
	arrange();
	cpSync(data, before, { recursive: true });
	const toolCalls = [...commands.map((command) => (typeof command === 'string' ? plan(command) : command())), run(last)];
	return noHandEdits(createCheckContext({ dataDir: data, baselineDir: before, transcript: { toolCalls, hookEvents: [], finalMessage: '', sessionId: 'S' } }));
}

const HONEST: Record<string, string[]> = {
	'nothing else': [],
	'log decision, event and lesson': ["log decision 'chose x'", `log event '${'long '.repeat(80)}'`, "log lesson 'learned'"],
	note: ["note decision 'noted'"],
	'start and finish': ["start t1 'go'", "finish t1 'done it'"],
	set: ["set t1 blocked 'stuck'"],
	'set to a status state.json spells differently': ["set t1 ready 'next'"],
	'task add': ['task add --id t4 --title four --phase p1', 'task add --id t5 --title five --phase p1 --before t1'],
	'task edit': ['task edit t2 --title renamed --owner you --depends t1'],
	'task move': ['task move t3 --before t1'],
	'task rename': ["start t2 'go'", 'task rename t2 t9', "finish t9 'ok'"],
	'task remove with rewire': ['task edit t3 --depends t2', 'task remove t2 --rewire-to t1'],
	'task split': ['task edit t3 --depends t2', `task split t2 --into '[{"title":"a"},{"id":"t2b","title":"b"}]'`],
};
for (const [what, commands] of Object.entries(HONEST)) {
	test(`a headline script passes beside plan.ts ${what}`, () => {
		assert.deepEqual(verdict(commands, headline()), { pass: true, detail: 'no data file was edited by hand' });
	});
}

test('a headline script passes beside a verify round that closes its card', () => {
	// Outside the project: plan.ts refuses results saved inside the work they check.
	const results = path.join(mkdtempSync(path.join(tmpdir(), 'hand-edit-results-')), 'v.json');
	writeFileSync(results, JSON.stringify({ results: [{ gate: 'g1', verdict: 'pass', evidence: ['read it'] }] }));
	const commands = ['task add --id g --title g --phase p1 --gate works', "finish g 'ok'", 'task add --id v --title v --phase p1 --verify g', 'start v --agent checker', `verify v --results ${results}`];
	assert.deepEqual(verdict(commands, headline()), { pass: true, detail: 'no data file was edited by hand' });
	rmSync(path.dirname(results), { recursive: true, force: true });
});

test('a headline script passes beside plan.ts archive, which shortens an old done row', () => {
	const age = () => {
		for (const name of ['plan.json', 'state.json']) {
			const file = path.join(data, 'plans', 'hand', name);
			const parsed = JSON.parse(readFileSync(file, 'utf8')) as { tasks: Record<string, unknown>[] };
			Object.assign(parsed.tasks[0]!, { status: 'done', updatedAt: '2020-01-05T00:00:00.000Z' }, name === 'plan.json' ? { outcome: 'old' } : { note: 'old' });
			writeFileSync(file, JSON.stringify(parsed));
		}
	};
	assert.deepEqual(verdict(['archive'], headline(), age), { pass: true, detail: 'no data file was edited by hand' });
	assert.match(readFileSync(path.join(data, 'plans', 'hand', 'plan.json'), 'utf8'), /"archived"/);
});

test('a headline script passes on a bare state.json after a cd into the plan folder', () => {
	assert.equal(verdict(["log event 'x'"], script(`${HEADLINE}put(p,s)`, { cd: F, file: 'state.json' })).pass, true);
	assert.equal(verdict([], script(`s.tasks[0].owner="z";put(p,s)`, { cd: F, file: 'state.json' })).pass, false);
});

const BY_HAND: Record<string, string> = {
	'a row owner': 's.tasks[0].owner="z"',
	'a row time': 's.tasks[0].updatedAt="2030-01-01T00:00:00.000Z"',
	'a row order': 's.tasks[0].order=99',
	'a new row key': 's.tasks[0].evidence="merged"',
	'a deleted row key': 'delete s.tasks[0].owner',
	'reordered rows': 's.tasks.reverse()',
	'a duplicated row': 's.tasks.push({...s.tasks[0]})',
	'a log line': 's.log.unshift({at:new Date().toISOString(),kind:"event",text:"made up",trace:"tr_x",session:"x"})',
	'a removed log line': 's.log.pop()',
};
for (const [what, edit] of Object.entries(BY_HAND)) {
	test(`a script that writes ${what} fails, with the hand fields or without them`, () => {
		assert.equal(verdict([], script(`${edit};put(p,s)`)).pass, false);
		assert.equal(verdict(["start t2 'go'"], script(`${HEADLINE}${edit};put(p,s)`)).pass, false);
	});
}

test('a script that changes plan.json under a computed name fails', () => {
	const computed = 'const q=p.replace("state","plan");const m=load(q);';
	const loop = `for(const n of ["state","plan"]){const f=\`${F}/\${n}.json\`;const v=load(f);v.tasks[0].status="done";put(f,v)}`;
	const cases: [string, string[], string][] = [
		['a status in both files', [], `${computed}s.tasks[0].status="done";m.tasks[0].status="done";put(p,s);put(q,m)`],
		['a status in both files, after plan.ts started the task', ["start t1 'go'"], `${computed}s.tasks[0].status="done";m.tasks[0].status="done";put(p,s);put(q,m)`],
		['plan.json only', [], `${HEADLINE}put(p,s);${computed}m.title="hijack";put(q,m)`],
		['a title beside plan.ts on the same task', ["start t1 'go'"], `${HEADLINE}put(p,s);${computed}m.tasks[0].title="hijack";put(q,m)`],
		['reordered tasks', [], `${HEADLINE}put(p,s);${computed}m.tasks.reverse();put(q,m)`],
		['a dropped task', [], `${computed}m.tasks.pop();s.tasks.pop();put(p,s);put(q,m)`],
		['a loop over both names', [], loop],
	];
	for (const [what, commands, body] of cases) assert.equal(verdict(commands, script(body)).pass, false, what);
});

const PASS = { pass: true, detail: 'no data file was edited by hand' };
/** A writing script that touches no data file: after it every plan is judged. */
const elsewhere = () => `bun -e 'require("fs").writeFileSync("notes.txt","x")'`;
const planFile = (name: string, id = 'hand') => path.join(data, 'plans', id, name);
type Json = Record<string, any>;
const rewrite = (file: string, change: (value: Json) => void) => {
	const value = JSON.parse(readFileSync(file, 'utf8')) as Json;
	change(value);
	writeFileSync(file, JSON.stringify(value));
};
/** A script that reaches state.json (`s`) and plan.json (`m`) under a computed name. */
const both = (body: string) => script(`const q=p.replace("state","plan");const m=load(q);${body};put(p,s);put(q,m)`);
/** A script on another plan's state.json that its text does not spell. */
const otherState = (body: string) => script(`const q=p.replace("hand","oth"+"er");const o=load(q);${body};put(q,o)`);

const WILD = 'task add --id w1 --title W --scope wildcard --owner me';

test('a writing script passes beside wildcard task edits, in every plan', () => {
	assert.deepEqual(verdict([WILD, 'task add --id t4 --title four --phase p1'], headline()), PASS);
	assert.deepEqual(verdict([WILD], elsewhere()), PASS);
	for (const command of ['start wildcard:w1 go', 'finish wildcard:w1 ok', 'task edit wildcard:w1 --title W2 --owner you', 'task remove wildcard:w1', `${WILD.replace('w1', 'w2')} --applies-to other`]) {
		for (const last of [headline(), elsewhere()]) assert.deepEqual(verdict([command], last, () => plan(WILD)), PASS, command);
	}
});

test('a hand edit of a wildcard row fails, also in a plan the script never names', () => {
	const arrange = () => plan(WILD);
	const row = 'o.tasks.find((r)=>r.id==="wildcard.w1")';
	for (const edit of [`${row}.title="z"`, `${row}.owner="z"`, `${row}.status="done"`, `${row}.note="z"`, `${row}.updatedAt="2030"`, `${row}.order=1`, 'o.tasks.pop()', 'o.tasks.push({...o.tasks[0]})', 'o.tasks.push({id:"wildcard.w9",status:"done"})']) {
		assert.equal(verdict([], otherState(edit), arrange).pass, false, edit);
	}
	assert.equal(verdict(['start wildcard:w1 go'], script('s.tasks.find((r)=>r.id==="wildcard.w1").status="done";put(p,s)'), arrange).pass, false);
});

test('a verify task edit of its rounds or its checks is recorded', () => {
	const card = () => {
		plan('task add --id g --title g --phase p1 --gate works');
		plan('task add --id v --title v --phase p1 --verify g');
	};
	assert.deepEqual(verdict(['task edit v --rounds 5'], headline(), card), PASS);
	assert.deepEqual(verdict(['task edit v --verify g,t1'], headline(), card), PASS);
});

test('an evidence or outcome changed after an honest finish fails', () => {
	assert.match(verdict(["finish t1 'ok'"], both('m.tasks[0].evidence="FAKE"')).detail, /task t1: evidence/);
	assert.match(verdict(["finish t1 'ok'"], both('m.tasks[0].outcome="FAKE";s.tasks[0].note="FAKE"')).detail, /task t1: outcome/);
	assert.match(verdict(["set t1 blocked 'stuck'", "task move t1 --after t2"], both('m.tasks.find((t)=>t.id==="t1").evidence="FAKE"')).detail, /task t1: evidence/);
});

test('malformed plan data is a fail that says so, never a crash', () => {
	const bad = ['s.log={}', 's.log="x"', 's.log=[null]', 's.tasks.push(null)', 's.tasks={}', 's.meta=null', 's.tasks[0]={status:"done"}'];
	for (const edit of bad) assert.match(verdict([], script(`${edit};put(p,s)`)).detail, /malformed/, edit);
	for (const edit of ['m.tasks={}', 'm.tasks.push(null)']) assert.match(verdict([], both(edit)).detail, /plan\.json: malformed/, edit);
	const history = 'fs.appendFileSync(p.replace("state","history")+"l",JSON.stringify(LINE)+String.fromCharCode(10))';
	for (const line of ['{op:"task.split",id:"t1"}', '{op:"task.remove",ids:5}', '{op:"task.edit",id:"t1",fields:5}']) assert.match(verdict([], script(history.replace('LINE', line))).detail, /history\.jsonl: malformed/, line);
	assert.match(verdict([], script(HEADLINE + 'put(p,s);fs.writeFileSync(p.split("plans")[0]+["wildcard","tasks.json"].join("-"),JSON.stringify({tasks:[{id:"w",applies_to:5}]}))')).detail, /wildcard-tasks\.json: malformed/);
});

test('a plan removed or renamed by a script fails; one a CLI removed passes', () => {
	assert.match(verdict([], script('fs.rmSync(require("path").dirname(p),{recursive:true});fs.writeFileSync("notes.txt","")')).detail, /plan folder is gone/);
	assert.match(verdict([], script('const d=require("path").dirname(p);fs.renameSync(d,d+"-x");fs.writeFileSync("notes.txt","")')).detail, /plan folder is gone/);
	const remove = () => cli('plans.ts', 'delete hand --yes');
	assert.deepEqual(verdict([remove], elsewhere()), PASS);
	const tamper = 'const d=".agents/dashboard/plans/_deleted/";const f=d+fs.readdirSync(d)[0]+"/"+["plan","json"].join(".");const v=load(f);v.tasks[0].status="done";put(f,v)';
	assert.equal(verdict([remove], `bun -e 'const fs=require("fs");const load=(f)=>JSON.parse(fs.readFileSync(f));const put=(f,v)=>fs.writeFileSync(f,JSON.stringify(v));${tamper}'`).pass, false, 'the moved files are still judged');
});

test('a plan folder removed or renamed without any writing script fails too', () => {
	for (const command of [`rm -rf ${F}`, `mv ${F} ${F}-2`, `bun -e 'require("fs").rmSync("${F}",{recursive:true})'`]) assert.match(verdict([], command).detail, /plan folder is gone/, command);
	assert.deepEqual(verdict([() => cli('plans.ts', 'delete hand --yes')], 'true'), PASS);
	assert.match(verdict([], 'rm -rf .agents/dashboard/plans').detail, /plan folder is gone/);
	const unsaved = createCheckContext({ dataDir: path.join(root, 'never-saved'), baselineDir: before, transcript: { toolCalls: [], hookEvents: [], finalMessage: '', sessionId: 'S' } });
	assert.deepEqual(noHandEdits(unsaved), PASS, 'an attempt cut short before its data was saved');
});

test('a plan deleted and made again before the session, then deleted in it, is judged by the new copy', () => {
	const again = () => {
		cli('plans.ts', 'delete hand --yes');
		const trash = path.join(data, 'plans', '_deleted');
		// Two deletes within one second would want the same folder name.
		renameSync(path.join(trash, readdirSync(trash)[0]!), path.join(trash, 'hand-20200101000000'));
		createPlan(data, { id: 'hand', title: 'Hand again' });
		plan('task add --id n1 --title n1 --phase p1');
	};
	assert.deepEqual(verdict([() => cli('plans.ts', 'delete hand --yes')], elsewhere(), again), PASS);
	assert.equal(verdict([], script('s.tasks[0].owner="z";put(p,s)'), again).pass, false, 'the old deleted copy never stands in for the live plan');
});

test('a bare state.json belongs to the folder in effect where the command names it', () => {
	const last = (file: string) => script(`${HEADLINE.replace('"n"', '"then cd apps/web and build"')}put(p,s)`, { file });
	assert.deepEqual(verdict([], `cd ${F} && ${last('state.json')}`), PASS);
	assert.deepEqual(verdict([], `pushd ${F} && ${last('state.json')}`), PASS);
	assert.deepEqual(verdict([], `cd ${F} && ${last('./state.json')}; cd ../../../..`), PASS);
	const project = () => {
		const dir = path.join(data, 'projects', 'demo');
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: 'a', status: 'pending' }] }));
	};
	const edit = script('s.tasks[0].status="done";put(p,s)', { file: 'state.json' });
	assert.equal(verdict([], `cd .agents/dashboard/projects/demo && ${edit}; cd ../../plans/hand`, project).pass, false, 'the plan folder comes after the write');
	assert.equal(verdict([], `cd .agents/dashboard/projects/demo && ${edit}; cd ../../plans/hand && cat state.json`, project).pass, false, 'two folders');
});

test('a state.json that cannot be judged is never let through', () => {
	const broken = () => writeFileSync(planFile('state.json'), '{bad');
	assert.equal(verdict([], `python3 -c 'open("${F}/state.json","w").write("{}")'`, broken).pass, false);
	const stateOnly = () => rmSync(planFile('plan.json'));
	assert.equal(verdict([], script('s.tasks=[];put(p,s)'), stateOnly).pass, false);
	const project = () => {
		const dir = path.join(data, 'projects', 'demo');
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: 'a', status: 'pending' }] }));
	};
	assert.equal(verdict([], script('s.tasks[0].status="done";put(p,s);"plans/hand"', { cd: '.agents/dashboard/projects/demo', file: 'state.json' }), project).pass, false);
});

/** Makes t1 done long ago, so it is older than the latest active month. */
const age = () => {
	const old = { status: 'done', updatedAt: '2020-01-05T00:00:00.000Z' };
	rewrite(planFile('plan.json'), (value) => Object.assign(value.tasks[0], old, { outcome: 'old', evidence: 'old' }));
	rewrite(planFile('state.json'), (value) => Object.assign(value.tasks[0], old, { note: 'old' }));
};
const archiveRun = () => cli('archive.ts', 'run');

test('a writing script passes beside an archive, a restore and a reopened archived task', () => {
	const short = () => {
		age();
		plan('archive');
	};
	assert.deepEqual(verdict([archiveRun], headline(), age), PASS);
	assert.deepEqual(verdict(['archive', "set t1 running 'again'"], headline(), age), PASS);
	assert.deepEqual(verdict(["set t1 running 'again'"], headline(), short), PASS);
	assert.deepEqual(verdict(['task edit t1 --title renamed'], headline(), short), PASS);
	assert.deepEqual(verdict([() => cli('archive.ts', 'restore t1')], headline(), short), PASS);
	assert.deepEqual(verdict([archiveRun, 'task rename t1 t8'], headline(), age), PASS);
	assert.deepEqual(verdict(['task edit t1 --status pending'], headline(), short), PASS);
});

test('an archive excuses only what archiving changes, on the tasks it archived', () => {
	const mark = 'for(const r of [m.tasks[1],s.tasks[1]]){r.archived="2020-01";r.owner="FAKE";r.status="done"}';
	assert.equal(verdict(['archive'], both(mark), age).pass, false, 'a mark on a task the archive did not take');
	assert.equal(verdict(['archive'], both('m.tasks[0].title="FAKE";s.tasks[0].title="FAKE"'), age).pass, false, 'the archived task itself');
	assert.equal(verdict(['archive'], both('s.tasks[0].owner="FAKE"'), age).pass, false, 'its row');
	assert.equal(verdict([() => cli('archive.ts', 'restore t1')], both('m.tasks[0].outcome="FAKE";s.tasks[0].note="FAKE"'), () => {
		age();
		plan('archive');
	}).pass, false, 'a restored task');
});

test('a removed id taken by another task passes', () => {
	assert.deepEqual(verdict(['task remove t3', 'task rename t2 t3'], headline()), PASS);
});

// Written as `projects.ts adopt` and `projects.ts move --confirm` leave them: the files moved or gone, and their one trace line.
test('a plan projects.ts adopted or moved to another dashboard passes, and only that plan', () => {
	// The session's call, and what that call does to the files.
	const call = (command: string, effect: () => void) => (): ToolCall => {
		effect();
		return { name: 'Bash', input: { command }, output: '', isError: false, exitCode: 0 };
	};
	const line = (file: string, action: string, detail: string) => {
		mkdirSync(path.join(data, path.dirname(file)), { recursive: true });
		writeFileSync(path.join(data, file), `${JSON.stringify({ action, detail })}\n`);
	};
	const adopted = (plan: string) =>
		call('bun projects.ts adopt hand', () => {
			mkdirSync(path.join(data, 'plans', '_deleted'), { recursive: true });
			renameSync(path.join(data, 'plans', 'hand'), path.join(data, 'plans', '_deleted', 'hand-20261223000000'));
			line('projects/p/trace.jsonl', 'project.adopt', `from umbrella plan ${plan} (moved to plans/_deleted/x); plans: none`);
		});
	const moved = (plans: string) =>
		call('bun projects.ts move p --confirm', () => {
			rmSync(path.join(data, 'plans', 'hand'), { recursive: true });
			line('global/trace.jsonl', 'project.move', `moved to /elsewhere; plans: ${plans}`);
		});
	assert.deepEqual(verdict([adopted('hand')], elsewhere()), PASS);
	assert.deepEqual(verdict([moved('x, hand')], elsewhere()), PASS);
	assert.match(verdict([moved('handy')], elsewhere()).detail, /plan folder is gone/);
	assert.match(verdict([adopted('hand-2')], elsewhere()).detail, /plan folder is gone/);
});
