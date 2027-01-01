// The autopilot lines of the reminder hook and the Stop hook (apps/hooks/src/addons/autopilot/lines.ts). The reading is passed in, so no switch file
// and no core autopilot module are needed here; the reading itself (source.ts) is covered where that module is.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { autopilotOnLine as gatewayOnLine, reopenedLines as gatewayReopenedLines } from '../../src/addons/installed.ts';
import { autopilotEndsLine, autopilotExpiredLine, autopilotOnLine, reopenedLines } from '../../src/addons/autopilot/lines.ts';
import type { AutopilotReading, AutopilotSwitchFile, AutopilotTake } from '../../src/addons/autopilot/source.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-autopilot-lines-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const take = (overrides: Partial<AutopilotTake> = {}): AutopilotTake => ({ item: '20261201-question-pick', plan: 'alpha', task: 'a-1', kind: 'design', option: 'Use the flag', optionsHash: 'h', progress: 'p', at: '2026-12-01T09:00:00Z', ...overrides });
const reading = (on: boolean, takes: AutopilotTake[] = []): AutopilotReading => ({ on, file: { v: 1, on, since: '2026-12-01T09:00:00Z', nonce: 'n', plan: 'alpha', takes } satisfies AutopilotSwitchFile });
const planWithPending = (name: string, item: string) => {
	const dir = path.join(tmp, name);
	mkdirSync(path.join(dir, 'pending'), { recursive: true });
	writeFileSync(path.join(dir, 'pending', `${item}.md`), '# card\n');
	return dir;
};

describe('the lifetime lines', () => {
	const NOW = Date.parse('2026-12-08T10:00:00.000Z');
	const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
	const onUntil = (ms: number): AutopilotReading => ({ ...reading(true), endsAt: ms });

	test('more than an hour left: no heads-up, and the ON line stays one line', () => {
		assert.equal(autopilotEndsLine(onUntil(NOW + 61 * 60_000), NOW), '');
		assert.doesNotMatch(autopilotOnLine('apd', onUntil(NOW + 5 * 3600_000), NOW), /\n/);
	});

	test('in the last hour one line says how many minutes are left and when, and tells the session only the user extends it', () => {
		const line = autopilotEndsLine(onUntil(NOW + 42 * 60_000), NOW);
		assert.equal(line, `autopilot ends in 42 min (at ${clock(NOW + 42 * 60_000)}): tell the user once; only the user's Extend click on the project page renews it, never you.`);
		assert.match(autopilotEndsLine(onUntil(NOW + 60 * 60_000), NOW), /^autopilot ends in 60 min /);
		assert.match(autopilotEndsLine(onUntil(NOW + 10_000), NOW), /^autopilot ends in 1 min /);
		const full = autopilotOnLine('apd', onUntil(NOW + 42 * 60_000), NOW).split('\n');
		assert.equal(full.length, 2);
		assert.match(full[0] ?? '', /^AUTOPILOT IS ON for project apd/);
		assert.equal(full[1], line);
	});

	test('an expired switch prints no ON line and says once-able "expired at <time>; merges wait for the user"', () => {
		const expired: AutopilotReading = { ...reading(false), cause: 'expired', endedAt: NOW - 60_000 };
		assert.equal(autopilotOnLine('apd', expired, NOW), '');
		assert.equal(autopilotEndsLine(expired, NOW), '');
		assert.equal(autopilotExpiredLine(expired), `autopilot expired at ${clock(NOW - 60_000)}; merges wait for the user.`);
	});

	test('no expired line for an on switch, a switch the user turned off, a done plan or no time', () => {
		assert.equal(autopilotExpiredLine(onUntil(NOW + 1000)), '');
		assert.equal(autopilotExpiredLine({ ...reading(false), cause: 'switched-off' }), '');
		assert.equal(autopilotExpiredLine({ ...reading(false), cause: 'plan-done' }), '');
		assert.equal(autopilotExpiredLine({ ...reading(false), cause: 'expired' }), '');
	});
});

describe('autopilotOnLine', () => {
	test('names the project and the time, tells the session to pass --kind honestly, and says the stop list wins', () => {
		const line = autopilotOnLine('apd', reading(true));
		assert.match(line, /^AUTOPILOT IS ON for project apd since 2026-12-01T09:00:00Z \(the user's switch\)/);
		assert.match(line, /--kind/);
		assert.match(line, /security, destructive, outward, direction, merge/);
		assert.match(line, /stop list wins/i);
	});

	test('ends by forbidding every way to change the switch: its file, the trace file, the toggle and Extend', () => {
		const line = autopilotOnLine('apd', reading(true));
		assert.match(line, /Never turn it on or off, never write autopilot\/\*\.json or the project's trace\.jsonl, never press the page's toggle or Extend\.$/);
	});

	test('says a step that cannot be undone is a --kind destructive card and is not run until the user answers, before it lists what autopilot takes', () => {
		const line = autopilotOnLine('apd', reading(true));
		const destructive = line.search(/--kind destructive/);
		assert.ok(destructive > 0, line);
		assert.ok(destructive < line.search(/design, implementation, naming/), 'the destructive rule comes before the list of what autopilot takes');
		assert.match(line, /do not run it until the user answers/);
		assert.match(line, /even while autopilot is on/);
		assert.match(line, /a goal in the task or the prompt \("make room", "clean up"\) is not that answer/);
	});

	test('says autopilot takes cap, verify, ticket and review, and stops for direction and a loop', () => {
		const line = autopilotOnLine('apd', reading(true));
		assert.match(line, /design, implementation, naming, scope, testing, docs, process, cap, verify, ticket or review card/);
		assert.match(line, /--kind direction/);
		assert.match(line, /the same question twice, or the same failing check twice/);
		assert.match(line, /--failing/);
		assert.match(line, /plans\.ts cap <plan> --item <card>/);
		assert.match(line, /plan\.ts verify <card> --rounds \+1 --item/);
		assert.match(line, /improve\.ts approve <task>.*eval before and after joins the next Complete session wrap-up/);
		assert.doesNotMatch(line, /still asks the user/);
	});

	test('is empty when the switch is off, expired or missing', () => {
		assert.equal(autopilotOnLine('apd', reading(false)), '');
		assert.equal(autopilotOnLine('apd', { on: false, file: null }), '');
	});
});

describe('reopenedLines', () => {
	test('lists a reopened take whose card is back in pending, with the command to set the task back', () => {
		const dir = planWithPending('back', '20261201-question-pick');
		const [line] = reopenedLines(reading(true, [take({ reopened: true })]), 'alpha', dir, 'plan.ts --plan alpha');
		assert.equal(line?.key, 'autopilot-reopened:20261201-question-pick');
		assert.equal(line?.text, "AUTOPILOT CHOICE REOPENED: 20261201-question-pick (task a-1, option Use the flag was taken): the user undid it. Set the task back: plan.ts --plan alpha set a-1 waiting-user '<why it waits again>'; undo what followed; do not take it again; wait for the answer.");
	});

	test('still lists it when the switch itself is off', () => {
		const dir = planWithPending('off', '20261201-question-pick');
		assert.equal(reopenedLines(reading(false, [take({ reopened: true })]), 'alpha', dir).length, 1);
	});

	test('skips a take that was not reopened, one whose card is not in pending, and one of another plan', () => {
		const dir = planWithPending('skip', '20261201-question-pick');
		assert.deepEqual(reopenedLines(reading(true, [take()]), 'alpha', dir), []);
		assert.deepEqual(reopenedLines(reading(true, [take({ reopened: true, item: 'other' })]), 'alpha', dir), []);
		assert.deepEqual(reopenedLines(reading(true, [take({ reopened: true, plan: 'beta' })]), 'alpha', dir), []);
		assert.deepEqual(reopenedLines({ on: false, file: null }, 'alpha', dir), []);
	});

	test('an ask turned into a task by autopilot says the ask is back in Brainstorm and the task comes off the board', () => {
		const dir = planWithPending('asktask', 'ask-1');
		const [line] = reopenedLines(reading(true, [take({ reopened: true, item: 'ask-1', task: 'a-1', kind: 'ask-transform' })]), 'alpha', dir, 'plan.ts --plan alpha');
		assert.match(line?.text ?? '', /Ask ask-1 is back in Brainstorm.*plan\.ts --plan alpha task remove a-1 --trace new/);
		assert.doesNotMatch(line?.text ?? '', /Set the task back/);
	});

	test('a take with no task has no set-back step', () => {
		const dir = planWithPending('notask', '20261201-question-pick');
		const [line] = reopenedLines(reading(true, [take({ reopened: true, task: '' })]), 'alpha', dir);
		assert.doesNotMatch(line?.text ?? '', /Set the task back/);
	});
});

describe('autopilot merges', () => {
	test('the on line says a merge is merge.ts, which checks first and aborts on a failure before the commit, and a forced restart is told in chat', () => {
		const line = autopilotOnLine('apd', reading(true));
		assert.match(line, /merge\.ts <task> --branch <branch>/);
		assert.match(line, /--stop-kinds none/);
		assert.match(line, /Before every merge, list what the change does beyond the user's request/);
		assert.match(line, /--beyond "<list>"\|none/);
		assert.match(line, /ask the user with a question card of a stop kind/);
		assert.match(line, /--trace new --from <trace>, --trace new --root or --follows <item>/);
		const checksFirst = line.search(/record would be accepted/);
		assert.ok(checksFirst > 0 && checksFirst < line.search(/signed merge commit/), 'the checks come before the signed merge commit');
		assert.match(line, /a failure before the commit aborts the merge, main unchanged/);
		assert.match(line, /never merge, record or restart by hand around it/);
		assert.match(line, /restarted with --force, tell the user in chat/);
		assert.doesNotMatch(line, /git merge --no-ff -S/);
	});

	test('the on line says a cap question carries the cap marker as its task', () => {
		assert.match(autopilotOnLine('apd', reading(true)), /--kind cap with --task cap:eval or --task cap:verify/);
	});
});

describe('Reopen undoes each wider take', () => {
	test('a reopened cap says to lower the cap back to the rounds it had', () => {
		const dir = planWithPending('cap', '20261202-question-cap');
		const [line] = reopenedLines(reading(true, [take({ item: '20261202-question-cap', kind: 'cap', task: 'cap:eval', option: 'Raise the cap to 6 rounds', capBefore: 3, reopened: true })]), 'alpha', dir);
		assert.match(line?.text ?? '', /Lower the cap back: .*plans\.ts" cap alpha --eval-rounds 3/);
		assert.doesNotMatch(line?.text ?? '', /set cap:eval/);
	});

	test('a reopened verify unlock says the verify task is locked again', () => {
		const dir = planWithPending('verify', '20261202-question-verify');
		const [line] = reopenedLines(reading(true, [take({ item: '20261202-question-verify', kind: 'verify', task: 'v-1', option: 'One more round', reopened: true })]), 'alpha', dir);
		assert.match(line?.text ?? '', /Verify task v-1 is locked again/);
		assert.doesNotMatch(line?.text ?? '', /set v-1 waiting-user/);
	});

	test('a reopened ticket says its approval is withdrawn and its tasks stop', () => {
		const dir = planWithPending('ticket', '20261202-ticket-imp');
		const [line] = reopenedLines(reading(true, [take({ item: '20261202-ticket-imp', plan: 'apd', kind: 'ticket', task: 'imp-3', option: 'approve', reopened: true })]), 'apd', dir);
		assert.match(line?.text ?? '', /withdrew autopilot's approval of ticket 20261202-ticket-imp: stop work on its tasks/);
	});

	test('a reopened review says to wait for the answer on it', () => {
		const dir = planWithPending('review', '20261202-review-done');
		const [line] = reopenedLines(reading(true, [take({ item: '20261202-review-done', kind: 'review', option: 'kept as a record', reopened: true })]), 'alpha', dir);
		assert.match(line?.text ?? '', /wants to look at it: wait for their answer/);
	});

	test('a reopened merge says to revert the merge commit with a signed revert and to say so on the card', () => {
		const sha = 'e'.repeat(40);
		const dir = planWithPending('merge', '20261201-review-merged');
		const [line] = reopenedLines(reading(true, [take({ item: '20261201-review-merged', kind: 'merge', option: `merge ${sha}`, commit: sha, reopened: true })]), 'alpha', dir, 'plan.ts --plan alpha');
		assert.match(line?.text ?? '', /^AUTOPILOT MERGE REOPENED: 20261201-review-merged/);
		assert.match(line?.text ?? '', new RegExp(`git revert -S -m 1 --no-edit ${sha}`));
		assert.match(line?.text ?? '', /pending\.ts\S* .*edit 20261201-review-merged/);
		assert.match(line?.text ?? '', /set a-1 waiting-user/);
	});
});

describe('the autopilot add-on off', () => {
	const reading: AutopilotReading = { on: true, file: { v: 1, on: true, since: '2026-12-01T00:00:00.000Z', nonce: 'a'.repeat(32), plan: '', takes: [] } };
	afterEach(() => overrideAddonForTests('autopilot', null));

	test('the AUTOPILOT IS ON line is not printed, with the add-on off or DASHBOARD_AUTOPILOT=off, whatever the user\'s switch says', () => {
		assert.match(gatewayOnLine('terra', reading, {}), /^AUTOPILOT IS ON for project terra/);
		assert.equal(gatewayOnLine('terra', reading, { DASHBOARD_AUTOPILOT: 'off' }), '');
		overrideAddonForTests('autopilot', false);
		assert.equal(gatewayOnLine('terra', reading, {}), '');
	});

	test('the reopened lines still print: the user\'s undo is carried out whatever the add-on\'s state', () => {
		overrideAddonForTests('autopilot', false);
		const dir = path.join(tmp, 'off-reopened');
		mkdirSync(path.join(dir, 'pending'), { recursive: true });
		writeFileSync(path.join(dir, 'pending', 'q-off.md'), 'x');
		const file: AutopilotSwitchFile = { ...reading.file!, takes: [take({ item: 'q-off', reopened: true })] };
		const lines = gatewayReopenedLines({ on: false, file }, 'alpha', dir);
		assert.equal(lines.length, 1);
		assert.match(lines[0]?.text ?? '', /^AUTOPILOT CHOICE REOPENED: q-off/);
	});
});
