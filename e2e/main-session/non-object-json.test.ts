// The Stop hook remembers the leftovers it raised in .runtime/.finish-seen.json. A file that holds valid JSON of the wrong shape (null, a
// number, a string, an array) is read exactly like a missing one: the hook still raises the leftovers, instead of going silent for good.
// Runs the real hook against a temp data folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import type { StopHookReply } from '@agent-planner/test-support/payloads.ts';

const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'hooks', 'finish-check.ts');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-finish-non-object-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const SESSION = 'abcdef12-aaaa-bbbb-cccc-000000000002';

/** The Stop hook's reply for a main session with one item waiting in pickup, its seen file holding `seen` (undefined: no seen file). */
function stopReply(seen: string | undefined): StopHookReply {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const stateDir = mkdtempSync(path.join(tmp, 'state-'));
	const root = path.join(base, 'plans', 'alpha');
	for (const sub of ['docs', 'pending', 'pickup', 'done']) mkdirSync(path.join(root, sub), { recursive: true });
	writeFileSync(path.join(root, 'plan-meta.json'), JSON.stringify({ title: 'Alpha' }));
	writeFileSync(path.join(root, 'pickup', '20260101-question-x.md'), '---\nkind: question\ntitle: X\ntrace: tr_abcdefgh12\n---\nbody');
	writeTestRegistry(stateDir, { plans: { alpha: { sessionId: SESSION } }, workers: [] });
	if (seen !== undefined) writeFileSync(path.join(stateDir, '.finish-seen.json'), seen);
	const result = spawnSync(process.execPath, [hook], { input: JSON.stringify({ session_id: SESSION }), encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: stateDir, DASHBOARD_REPO_ROOT: base } });
	return parseJson<StopHookReply>(result.stdout);
}

test('a .finish-seen.json holding no object is read like a missing one: the leftovers are raised', () => {
	const missing = stopReply(undefined);
	assert.equal(missing.decision, 'block');
	assert.match(missing.reason ?? '', /20260101-question-x/);
	for (const content of ['null', '42', '"text"', '[1, 2]']) assert.deepEqual(stopReply(content), missing, content);
});
