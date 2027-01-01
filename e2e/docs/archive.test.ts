// `docs.ts remove|restore`: duplicates are moved out of the Docs tab, never deleted, and nothing can leave the folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-archive-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const root = path.join(tmp, 'root');
mkdirSync(path.join(root, 'docs'), { recursive: true });
const cli = (script: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, script), ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_ROOT: root, CLAUDE_CODE_SESSION_ID: 'main-s' } });

const idOf = (result: { stdout: string }) => captured(/([^/\s]+)\.md {2}\[/, result.stdout);
const listedIds = () => parseJson<{ id: string }[]>(cli('apps/cli/docs.ts', 'list', '--json').stdout).map((doc) => doc.id).sort();

describe('docs.ts remove / restore', () => {
	const ids: string[] = [];
	const idAt = (index: number) => defined(ids[index], `doc ${index + 1}`);
	test('remove needs a session and a trace, takes a valid doc only, moves the file, traces it, and the list drops it', () => {
		for (const title of ['Dup one', 'Dup two']) ids.push(idOf(cli('apps/cli/docs.ts', 'add', '--title', title, '--body', 'body', '--trace', 'new')));
		assert.equal(cli('apps/cli/docs.ts', 'remove', idAt(0)).status, 2, 'a trace is required');
		assert.equal(cli('apps/cli/docs.ts', 'remove', '../x', '--trace', 'new').status, 2);
		assert.equal(cli('apps/cli/docs.ts', 'remove', '20200101-0000-nope', '--trace', 'new').status, 1);
		const done = cli('apps/cli/docs.ts', 'remove', idAt(0), '--trace', 'new');
		assert.equal(done.status, 0, done.stderr);
		assert.ok(existsSync(path.join(root, 'docs', 'archive', `${idAt(0)}.md`)) && !existsSync(path.join(root, 'docs', `${idAt(0)}.md`)));
		assert.ok(!listedIds().includes(idAt(0)) && listedIds().includes(idAt(1)), 'only the other one is listed');
		const event = defined(readTraceEvents(root).find((entry) => entry.action === 'doc.remove'), 'event');
		assert.deepEqual([event.actor, event.session, event.target], ['agent', 'main-s', `doc:${idAt(0)}.md`]);
		assert.equal(cli('apps/cli/docs.ts', 'remove', idAt(0), '--trace', 'new').status, 1, 'already archived');
	});
	test('restore brings it back', () => {
		assert.equal(cli('apps/cli/docs.ts', 'restore', idAt(0), '--trace', 'new').status, 0);
		assert.ok(listedIds().includes(idAt(0)));
		assert.ok(readTraceEvents(root).some((entry) => entry.action === 'doc.restore'));
	});
	test('a stray doc without metadata is archived and restored too; plan-status.md and bad names are refused', () => {
		writeFileSync(path.join(root, 'docs', 'keep.md'), 'keep');
		writeFileSync(path.join(root, 'docs', 'stray-full.md'), 'stray');
		writeFileSync(path.join(root, 'docs', 'plan-status.md'), 'generated');
		assert.equal(cli('apps/cli/docs.ts', 'remove', 'stray-full.md').status, 2, 'a trace is required');
		for (const bad of ['../x.md', 'a/b.md', '.hidden.md', 'plan-status.md']) assert.equal(cli('apps/cli/docs.ts', 'remove', bad, '--trace', 'new').status, 2, bad);
		assert.ok(existsSync(path.join(root, 'docs', 'plan-status.md')));
		assert.equal(cli('apps/cli/docs.ts', 'remove', 'ghost.md', '--trace', 'new').status, 1);
		const removed = cli('apps/cli/docs.ts', 'remove', 'stray-full.md', '--trace', 'new');
		assert.equal(removed.status, 0, removed.stderr);
		assert.match(removed.stdout, /removed \(archived\) doc stray-full\.md/);
		assert.equal(readFileSync(path.join(root, 'docs', 'archive', 'stray-full.md'), 'utf8'), 'stray', 'content kept');
		assert.ok(listedIds().includes('keep') && !listedIds().includes('stray-full'));
		assert.ok(!readdirSync(path.join(root, 'docs')).includes('stray-full.md'));
		assert.ok(readTraceEvents(root).some((entry) => entry.action === 'doc.remove' && entry.target === 'doc:stray-full.md'));
		assert.equal(cli('apps/cli/docs.ts', 'restore', 'stray-full.md', '--trace', 'new').status, 0);
		assert.ok(listedIds().includes('stray-full'));
	});
});
