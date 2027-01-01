// comments.ts list with a state.json that holds valid JSON of the wrong shape (null, a number, a string, an array): a task or finding comment
// is described exactly as with a missing state.json, instead of the command crashing. Runs the real CLI against a temp plan folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'cli', 'comments.ts');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-comments-non-object-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const comment = (id: string, doc: string) => JSON.stringify({ type: 'comment', id, doc, block: 0, quote: '', text: `on ${doc}`, at: '2026-01-01T00:00:00Z' });

/** `comments.ts list` in a plan folder whose state.json holds `content` (undefined: no state.json). */
function listWithState(content: string | undefined) {
	const root = mkdtempSync(path.join(tmp, 'plan-'));
	const commentsPath = path.join(root, 'comments.jsonl');
	writeFileSync(commentsPath, `${comment('c_task', 'state:tasks:1-1')}\n${comment('c_finding', 'state:findings:0')}\n`);
	if (content !== undefined) writeFileSync(path.join(root, 'state.json'), content);
	const result = spawnSync(process.execPath, [cli, 'list'], { encoding: 'utf8', env: { ...process.env, DASHBOARD_ROOT: root, DASHBOARD_COMMENTS_PATH: commentsPath, CLAUDE_CODE_SESSION_ID: 'non-object-session' } });
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('a task or finding comment is listed as with a missing state.json when state.json holds no object', () => {
	const missing = listWithState(undefined);
	assert.equal(missing.status, 0, missing.stderr);
	assert.match(missing.stdout, /task 1-1 \(no longer in state\.json\)/);
	for (const content of ['null', '42', '"text"', '[1, 2]']) assert.deepEqual(listWithState(content), missing, content);
});
