// The verify task lines of the reminder hook (remind.ts) and the Stop hook (finish-check.ts), run as processes against a scratch data folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { newVerifyCard } from '@agent-planner/core/domain/verify-cards.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { writeVerifyChoice } from '@agent-planner/core/storage/verify-choice.ts';
import type { ManifestTask, VerifyCard } from '@agent-planner/core/types/plans.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import type { StopHookReply } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-verify-hooks-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const SESSION = '11111111-aaaa-bbbb-cccc-000000000001';
const planCommand = cliCommand('plan', 'alpha');

const base = mkdtempSync(path.join(tmp, 'base-'));
const hooks = mkdtempSync(path.join(tmp, 'state-'));
const projects = mkdtempSync(path.join(tmp, 'projects-'));
mkdirSync(path.join(projects, 'p1'));
writeFileSync(path.join(projects, 'p1', `${SESSION}.jsonl`), '{}');
const planDir = createPlan(base, { id: 'alpha', title: 'Alpha' });
writeTestRegistry(hooks, { plans: { alpha: { sessionId: SESSION } }, workers: [] });
const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects, DASHBOARD_REPO_ROOT: tmp, CLAUDE_CODE_SESSION_ID: '' };

const remind = () => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'remind.ts')], { input: JSON.stringify({ session_id: SESSION, prompt: 'hi' }), encoding: 'utf8', env }).stdout;
const stop = () => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'finish-check.ts')], { input: JSON.stringify({ session_id: SESSION }), encoding: 'utf8', env }).stdout;
const resetSeen = () => rmSync(path.join(hooks, '.finish-seen.json'), { force: true });

const card = (verify: Partial<VerifyCard>): ManifestTask => ({ id: 'v-1', status: 'pending', kind: 'verify', depends_on: ['1-1'], verify: { ...newVerifyCard(['1-1']), ...verify } });
const board = (...tasks: ManifestTask[]) => writeFileSync(path.join(planDir, 'plan.json'), JSON.stringify({ tasks }));
const sentBack: ManifestTask = { id: '1-1', status: 'needs-rerun', outcome: 'failed verification (card v-1, round 1 of 3): g1 `bun test` 3 errors' };
const done: ManifestTask = { id: '1-1', status: 'done' };

const FAILED = `VERIFICATION FAILED (verify task v-1, round 1 of 3): task 1-1 needs a rerun: g1 \`bun test\` 3 errors. Fix it, finish it again, then run the verify task again with a fresh subagent: ${planCommand} start v-1 --agent <name>`;
const WAITING = `[verify] verify task v-1 is waiting on the user (question q-9 in Pending review). Do not rerun it; when their answer reaches you as a pickup item, carry it out with ${planCommand} verify v-1 ... --item q-9`;
const REQUESTED = `[verify] the user asked to verify the result of plan alpha: add a verify task with ${planCommand} task add --id <id> --phase "<phase>" --title "<title>" --verify <task ids> --gate '\`<command>\`'`;

describe('the reminder hook', () => {
	test('a failed round names the task, the reason and the command to run the card again, after every other line', () => {
		board(sentBack, card({ round: 1 }));
		const lines = remind().trimEnd().split('\n');
		assert.equal(lines.at(-1), `>>> ${FAILED}`);
		assert.ok(lines.findIndex((line) => line.startsWith('[dashboard sync: plan "alpha"]')) < lines.length - 1);
	});

	test('a gate that failed in two rounds says so on the failed line, so the repeat is seen as a process problem', () => {
		const round = (n: number) => ({ round: n, at: '2026-11-26T00:00:00Z', verdict: 'fail' as const, failing: ['g1'], unsure: [], gates: 'h', code: null });
		board(sentBack, card({ round: 2, rounds: [round(1), round(2)] }));
		const line = remind().trimEnd().split('\n').at(-1) ?? '';
		assert.match(line, /^>>> VERIFICATION FAILED \(verify task v-1, round 1 of 3\)/);
		assert.ok(line.endsWith(' g1 failed in rounds 1 and 2: the same cause again is a process problem: also add a task for what lets it through (verify-cards skill, "After every verdict")'), line);
	});

	test('a waiting card is named with its question, and its tasks are not sent back again', () => {
		board(sentBack, card({ round: 3, state: 'waiting-user', question: 'q-9' }));
		const text = remind();
		assert.ok(text.split('\n').includes(WAITING));
		assert.doesNotMatch(text, /VERIFICATION FAILED/);
	});

	test('the user chose Add and the plan has no card: one line asks for it; with an old skip file, or once a verify task exists, nothing', () => {
		board(done);
		writeVerifyChoice(planDir, 'add');
		assert.ok(remind().split('\n').includes(REQUESTED));
		board(done, card({ state: 'passed' }));
		assert.doesNotMatch(remind(), /\[verify\]/);
		board(done);
		writeFileSync(path.join(planDir, 'verify-choice.json'), JSON.stringify({ choice: 'skip', at: 'x' }));
		assert.doesNotMatch(remind(), /\[verify\]|VERIFICATION/);
		writeVerifyChoice(planDir, null);
	});
});

describe('the Stop hook', () => {
	test('a failed round blocks once per card, round and task', () => {
		resetSeen();
		board(sentBack, card({ round: 1 }));
		const first = parseJson<StopHookReply>(stop());
		assert.equal(first.decision, 'block');
		assert.ok(first.reason?.includes(`- ${FAILED}`), first.reason ?? '');
		assert.equal(stop(), '', 'asked once');
		board({ ...sentBack, outcome: 'failed verification (card v-1, round 2 of 3): g1 `bun test` 1 error' }, card({ round: 2 }));
		assert.equal(parseJson<StopHookReply>(stop()).decision, 'block', 'a new round is a new leftover');
	});

	test('the request for a card blocks once; nothing after an old skip file', () => {
		resetSeen();
		board(done);
		writeVerifyChoice(planDir, 'add');
		const first = parseJson<StopHookReply>(stop());
		assert.equal(first.decision, 'block');
		assert.ok(first.reason?.includes(`- ${REQUESTED}`), first.reason ?? '');
		assert.equal(stop(), '', 'asked once');
		resetSeen();
		writeFileSync(path.join(planDir, 'verify-choice.json'), JSON.stringify({ choice: 'skip', at: 'x' }));
		assert.equal(stop(), '');
		writeVerifyChoice(planDir, null);
	});

	test('a card waiting on the user only warns', () => {
		resetSeen();
		board(card({ round: 3, state: 'waiting-user', question: 'q-9' }));
		const reply = parseJson<StopHookReply>(stop());
		assert.equal(reply.decision, undefined);
		assert.equal(reply.reason, undefined);
		assert.ok(reply.systemMessage?.includes(`- ${WAITING}`), reply.systemMessage ?? '');
	});
});
