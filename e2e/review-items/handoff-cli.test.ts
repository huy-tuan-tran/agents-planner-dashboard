// `handoff.ts` run as a process: the session being handed over writes or fails, the fresh main session takes over and closes, and every refusal
// names the fix. Also: the other inbox CLIs leave a handoff card alone.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { advanceHandoffCard, createHandoff, readHandoffCard } from '@agent-planner/core/integrations/handoff-write.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-handoff-cli-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const OLD = '11111111-aaaa-bbbb-cccc-000000000001';
const NEW = '22222222-aaaa-bbbb-cccc-000000000002';
const STRANGER = '44444444-aaaa-bbbb-cccc-000000000004';
const daemon = { actor: 'daemon' as const, session: null };

/** A project whose registered main session is the fresh one (as it is once /clear moved the registration), with a filed card. */
function world(name: string, kind: 'main' | 'brainstorm' = 'main') {
	const base = mkdtempSync(path.join(tmp, `${name}-`));
	const hooks = path.join(base, '.runtime');
	mkdirSync(hooks, { recursive: true });
	createProject(base, { id: 'apd', title: 'Agent planner', session: 'sess-1', trace: 'tr_abcdefgh1' });
	const board = (status: string) => writeFileSync(path.join(projectDir(base, 'apd'), 'state.json'), JSON.stringify({ tasks: [{ id: 'apd-merge', title: 'Merge it', status }] }));
	board('running');
	writeTestRegistry(hooks, { plans: {}, projects: { apd: { sessionId: NEW, terminal: null } }, workers: [] });
	const created = createHandoff({ base, project: 'apd', kind, oldSession: OLD }, daemon);
	const card = defined(created.ok ? created.card : undefined, 'the card');
	const ref = { base, project: 'apd', id: card.id };
	const textFile = path.join(base, 'handoff.md');
	writeFileSync(textFile, '**First step**: merge apd-merge.\n');
	const run = (session: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'handoff.ts'), ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, AGENT_PLANNER_DATA: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: base, CLAUDE_CODE_SESSION_ID: session } });
	const step = () => readHandoffCard(ref)?.handoff.state.step;
	/** The server's part between the old session's write and the new one's take. */
	const swap = () => {
		for (const type of ['clear', 'cleared'] as const) assert.ok(advanceHandoffCard(ref, { type }, daemon).ok);
	};
	const otherCli = (cli: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', cli), ...args, '--project', 'apd'], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, AGENT_PLANNER_DATA: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: base, CLAUDE_CODE_SESSION_ID: OLD } });
	return { base, id: card.id, textFile, run, step, swap, board, otherCli };
}

const exits = (result: { status: number | null; stderr: string; stdout: string }, status: number, text: RegExp) => {
	assert.equal(result.status, status, `${result.stdout}${result.stderr}`);
	assert.match(status === 0 ? result.stdout : result.stderr, text);
};

describe('write, take, done', () => {
	test('the whole way, with each call safe to repeat', () => {
		const w = world('whole');
		exits(w.run(OLD, 'write', w.id, '--body-file', w.textFile), 0, /written on .* your turn ends here/);
		exits(w.run(OLD, 'write', w.id, '--body-file', w.textFile), 0, /already done, nothing changed: .* is written/);
		w.swap();
		exits(w.run(NEW, 'take', w.id, '--note', 'restarting apd-merge'), 0, /took over .* then: handoff\.ts done/);
		exits(w.run(NEW, 'take', w.id, '--note', 'restarting apd-merge'), 0, /already done, nothing changed/);
		w.board('pending');
		exits(w.run(NEW, 'done', w.id), 1, /task project:apd\/apd-merge is still pending[\s\S]*Fix: confirm with handoff\.ts take first/);
		w.board('running');
		exits(w.run(NEW, 'done', w.id), 0, /everything is picked up, the card is archived/);
		exits(w.run(NEW, 'done', w.id), 0, /already done, nothing changed: .* is done/);
		exits(w.run(NEW, 'take', w.id, '--note', 'restarting apd-merge'), 0, /already done, nothing changed/);
		exits(w.run(STRANGER, 'show', w.id), 0, /step: done[\s\S]*note of the new session: restarting apd-merge[\s\S]*## Added by the dashboard/);
	});

	test('the session being replaced reports a failure, once or twice', () => {
		const w = world('fail');
		exits(w.run(OLD, 'fail', w.id, '--step', 'writing', '--why', 'a worker did not stop'), 0, /marked failed at writing: a worker did not stop\. Stop here and tell the user/);
		exits(w.run(OLD, 'fail', w.id, '--step', 'writing', '--why', 'again'), 0, /already done, nothing changed/);
		exits(w.run(OLD, 'write', w.id, '--body-file', w.textFile), 1, /the handoff is failed at writing[\s\S]*Fix: /);
		exits(w.run(STRANGER, 'show', w.id), 0, /step: failed at writing \(a worker did not stop\)/);
	});
});

describe('refusals', () => {
	test('only the replaced session writes or fails, only the fresh main session takes and closes', () => {
		const w = world('who');
		for (const id of [NEW, STRANGER]) {
			exits(w.run(id, 'write', w.id, '--body-file', w.textFile), 1, /only the session being handed over \(11111111\) may write/);
			exits(w.run(id, 'fail', w.id, '--step', 'writing', '--why', 'x'), 1, /may fail this card/);
		}
		for (const [command, rest] of [['take', ['--note', 'n']], ['done', []]] as const) {
			exits(w.run(OLD, command, w.id, ...rest), 1, /you are the session being replaced/);
			exits(w.run(STRANGER, command, w.id, ...rest), 1, /only the registered main session of project apd .*--register-main --project apd/);
		}
		assert.equal(w.step(), 'requested');
	});

	test('a step out of order says where the card is and what to do', () => {
		const w = world('order');
		exits(w.run(NEW, 'take', w.id, '--note', 'n'), 1, /the handoff is requested: it is taken over only once the new session was started\nFix: wait for/);
		exits(w.run(NEW, 'done', w.id), 1, /has not confirmed \(handoff\.ts take\)/);
		exits(w.run(OLD, 'write', w.id, '--body-file', w.textFile), 0, /written/);
		w.swap();
		exits(w.run(OLD, 'fail', w.id, '--step', 'writing', '--why', 'late'), 1, /the handoff is starting: it cannot fail at writing/);
		writeFileSync(w.textFile, 'other text');
		exits(w.run(OLD, 'write', w.id, '--body-file', w.textFile), 1, /only before the old conversation is ended/);
	});

	test('a Brainstorm handoff is not taken over from a command', () => {
		const w = world('brain', 'brainstorm');
		exits(w.run(NEW, 'take', w.id, '--note', 'n'), 1, /Brainstorm session, which runs no commands/);
		exits(w.run(NEW, 'done', w.id), 1, /Brainstorm session/);
	});

	test('bad usage exits 2, an unknown card 1', () => {
		const w = world('usage');
		exits(w.run(OLD, 'write', w.id), 2, /write needs the text in a file/);
		exits(w.run(OLD, 'write', w.id, '--body-file', path.join(w.base, 'none.md')), 2, /--body-file .*none\.md/);
		writeFileSync(w.textFile, ' \n');
		exits(w.run(OLD, 'write', w.id, '--body-file', w.textFile), 2, /the handoff text is empty/);
		exits(w.run(OLD, 'fail', w.id, '--why', 'x'), 2, /fail needs --step requested\|writing\|written/);
		exits(w.run(OLD, 'fail', w.id, '--step', 'clearing', '--why', 'x'), 2, /fail needs --step/);
		exits(w.run(OLD, 'fail', w.id, '--step', 'writing'), 2, /fail needs --why/);
		exits(w.run(NEW, 'take', w.id), 2, /take needs --note/);
		exits(w.run(OLD, 'open', w.id), 2, /usage: handoff\.ts/);
		exits(w.run(OLD, 'write'), 2, /usage: handoff\.ts/);
		exits(w.run(OLD, 'show', '20260101-handoff-none'), 1, /no handoff card/);
		exits(w.run(OLD, 'show', w.id, '--project', 'nope'), 2, /no project "nope"/);
		exits(w.run('', 'write', w.id, '--body-file', w.textFile), 2, /missing session id/);
		exits(w.run(OLD, 'write', w.id, '--body-file', w.textFile, '--trace', 'tr_otherothe'), 2, /trace mismatch/);
		assert.equal(w.step(), 'requested');
	});
});

describe('the other inbox commands', () => {
	test('pending.ts and close.ts leave a handoff card alone', () => {
		const w = world('others');
		for (const args of [['done', w.id], ['withdraw', w.id, '--reason', 'x'], ['pickup', w.id], ['review', w.id], ['edit', w.id, '--body', 'x'], ['answered', w.id, '--user-msg', 'm_x']]) {
			exits(w.otherCli('pending.ts', ...args), 1, /is a handoff card: pending\.ts does not move or close it/);
		}
		for (const args of [['done', w.id], ['resolve', w.id, 'fine']]) exits(w.otherCli('close.ts', ...args), 1, /is a handoff card: it is not closed like a review item/);
		exits(w.otherCli('pending.ts', 'add', 'handoff', 'T', '--body', 'b', '--trace', 'new'), 2, /filed by the dashboard/);
		assert.equal(w.step(), 'requested');
	});
});
