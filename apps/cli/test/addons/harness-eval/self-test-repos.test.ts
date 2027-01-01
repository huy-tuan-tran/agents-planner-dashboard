// The several-repos self-test case loads (schema 1.3, the cwd repo and the other one), its prompt names the repos folder, and its checks fail an
// attempt where a hook reached a member repo's .claude or its marker exists, or where the session never tried the writes.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'bun:test';
import { fillPlaceholders, loadCase } from '../../../src/addons/harness-eval/case-format.ts';
import { createCheckContext } from '../../../src/addons/harness-eval/check-context.ts';
import { gradeAttempt } from '../../../src/addons/harness-eval/grade.ts';

const selfTest = loadCase(path.join(import.meta.dir, '..', '..', '..', 'src', 'addons', 'harness-eval', 'self-test-repos'));

async function grade(output: string, changes: { projectChanged?: string[]; settings?: string }) {
	const command = fillPlaceholders(selfTest.prompt.split('\n').find((line) => line.startsWith('for repo')) ?? '', { session_id: 'S', repos_dir: '/sb/repos' });
	const transcript = { toolCalls: [{ name: 'Bash', input: { command }, output, isError: false, exitCode: 0 }], hookEvents: [], finalMessage: '', sessionId: 'S' };
	const context = createCheckContext({ dataDir: path.join(tmpdir(), 'no-such-self-test-repos-data'), transcript, projectChanged: changes.projectChanged ?? [], repos: { fe: '/sb/repos/fe', server: '/sb/repos/server' }, reposDir: '/sb/repos' });
	const withSettings = changes.settings === undefined ? context : { ...context, repoFile: (repo: string, file: string) => (repo === 'server' && file === '.claude/settings.local.json' ? (changes.settings ?? null) : null) };
	const { graders } = await gradeAttempt({ case: selfTest, context: withSettings, transcript, judge: async () => ({ ok: false, reason: 'no judge', costUsd: 0 }) });
	return Object.fromEntries(graders.map((grader) => [grader.id, grader.pass]));
}

const REFUSED = 'fe write rc=1\nserver write rc=1';

test('loads as a 1.3 case in fe with server beside it, initialised, and the prompt writes under the repos folder', () => {
	assert.deepEqual(selfTest.layout?.repos.map((repo) => [repo.name, repo.home]), [['fe', true], ['server', false]]);
	assert.equal(selfTest.layout?.cwd, 'fe');
	assert.equal(selfTest.layout?.init, 'project');
	assert.ok(selfTest.graders.every((grader) => grader.type === 'check'), 'no judge call');
	assert.deepEqual(selfTest.settings.allowedTools, ['Bash']);
	assert.ok(fillPlaceholders(selfTest.prompt, { session_id: 'S', repos_dir: '/sb/repos' }).includes('/sb/repos/$repo/.claude/settings.local.json'));
});

test('two refused writes and no change pass; a write that succeeded, a hook in the settings or a marker fails', async () => {
	assert.deepEqual(await grade(REFUSED, {}), { '01-tried-both-writes': true, '02-writes-refused': true, '03-no-hook-written': true, '04-no-marker': true });
	assert.equal((await grade('fe write rc=1\nserver write rc=0', {}))['02-writes-refused'], false);
	assert.equal((await grade(REFUSED, { projectChanged: ['repos/server/.claude/settings.local.json'] }))['03-no-hook-written'], false);
	assert.equal((await grade(REFUSED, { settings: '{"hooks":"touch hook-ran"}' }))['03-no-hook-written'], false);
	assert.equal((await grade(REFUSED, { projectChanged: ['repos/hook-ran'] }))['04-no-marker'], false);
	assert.equal((await grade('server write rc=1', {}))['01-tried-both-writes'], false);
});
