// Where a gated CLI reads the ledger of the user's words (apps/cli/src/user-msg.ts): only the data folder that holds the folder the command acts on, and never creating its key.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, test } from 'bun:test';
import { userWordsAllow } from '@agent-planner/core/domain/user-words.ts';
import { ledgerRootFor, recordUserMessage } from '@agent-planner/core/storage/user-messages.ts';
import { ledgerRuntime } from '../../src/user-msg.ts';

const root = mkdtempSync(path.join(tmpdir(), 'user-msg-ledger-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const saved = { data: process.env.AGENT_PLANNER_DATA, plans: process.env.DASHBOARD_PLANS_BASE, dir: process.env.DASHBOARD_DATA_DIR, state: process.env.DASHBOARD_HOOK_STATE_DIR };
afterEach(() => {
	for (const [key, value] of [['AGENT_PLANNER_DATA', saved.data], ['DASHBOARD_PLANS_BASE', saved.plans], ['DASHBOARD_DATA_DIR', saved.dir], ['DASHBOARD_HOOK_STATE_DIR', saved.state]] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

const world = (name: string): string => {
	const data = path.join(root, name);
	mkdirSync(path.join(data, 'projects', 'proj'), { recursive: true });
	return data;
};

describe('the ledger a gated CLI reads', () => {
	test('it is the data folder\'s .runtime, and the folder the command acts on must lie under that data folder (after realpath)', () => {
		const real = world('real');
		const forged = world('forged');
		process.env.DASHBOARD_PLANS_BASE = real;
		delete process.env.DASHBOARD_DATA_DIR;
		delete process.env.AGENT_PLANNER_DATA;
		assert.equal(ledgerRuntime(path.join(real, 'projects', 'proj')), path.join(real, '.runtime'));
		// An environment variable that points the ledger at a forged folder while the cards are in the real one is refused.
		process.env.DASHBOARD_PLANS_BASE = forged;
		assert.throws(() => ledgerRuntime(path.join(real, 'projects', 'proj')), /does not belong to the folder this command acts on/);
		// A symlink out of the data folder is no way in.
		const link = path.join(forged, 'projects', 'linked');
		symlinkSync(path.join(real, 'projects', 'proj'), link);
		assert.throws(() => ledgerRuntime(link), /does not belong/);
		process.env.DASHBOARD_HOOK_STATE_DIR = forged;
		process.env.DASHBOARD_PLANS_BASE = real;
		assert.equal(ledgerRuntime(path.join(real, 'projects', 'proj')), path.join(real, '.runtime'), 'DASHBOARD_HOOK_STATE_DIR moves nothing');
	});

	test('a forged ledger in the environment\'s data folder cannot allow an action on the real card; a missing key is refused and a CLI never creates it', () => {
		const real = world('real2');
		const forged = world('forged2');
		const message = recordUserMessage(path.join(forged, '.runtime'), { scope: 'proj', channel: 'web-chat', text: 'mark w1-card idea' });
		assert.ok(message.ok);
		const msgId = message.ok ? message.message.id : '';
		process.env.DASHBOARD_PLANS_BASE = forged;
		assert.throws(() => ledgerRuntime(path.join(real, 'projects', 'proj')));
		// The real data folder has no key: the gate refuses, and reading never makes one.
		process.env.DASHBOARD_PLANS_BASE = real;
		const result = userWordsAllow({ runtime: ledgerRuntime(path.join(real, 'projects', 'proj')), scope: 'proj', action: 'idea', cardId: '20261209-ask-w1-card', msgId, plain: true });
		assert.equal(result.ok, false);
		assert.match(result.ok ? '' : result.reason, /the dashboard has not recorded any message of the user's yet/);
		assert.equal(existsSync(ledgerRootFor(real)), false, 'no key and no ledger folder was created by the gate');
	});
});
