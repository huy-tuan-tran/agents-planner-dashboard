import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'dashboard-docs-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cliDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const root = path.join(dir, 'root');
mkdirSync(root, { recursive: true });
const src = path.join(dir, 'notes.md');
writeFileSync(src, '# Notes\n');

const run = (script: string, args: string[]) => spawnSync(process.execPath, [path.join(cliDir, script), ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_ROOT: root, DASHBOARD_PLAN: 'tera', CLAUDE_CODE_SESSION_ID: 'sess-docs-1' } });

test('docs add copies into docs/ under its own name, takes its title from the heading, prints the dashboard location, traces it', () => {
	const result = run('apps/cli/docs.ts', ['add', src, '--trace', 'new']);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /Docs tab -> notes\.md/);
	const stored = readFileSync(path.join(root, 'docs', 'notes.md'), 'utf8');
	assert.match(stored, /^---\ntitle: Notes\nkind: decision\ntarget: plan\n/);
	assert.ok(stored.endsWith('---\n\n# Notes\n'), 'the file is kept as the body');
	assert.match(readFileSync(path.join(root, 'trace.jsonl'), 'utf8'), /doc\.add/);
	assert.match(run('apps/cli/docs.ts', ['list', '--trace', 'new']).stdout, /notes {2}\[md, decision\] {2}plan {2}Notes/);
});

test('docs add refuses overwrite, traversal names, non-markdown, missing trace', () => {
	assert.equal(run('apps/cli/docs.ts', ['add', src, '--trace', 'new']).status, 1, 'existing doc');
	assert.equal(run('apps/cli/docs.ts', ['add', src, '--name', '../evil.md', '--trace', 'new']).status, 1);
	assert.equal(run('apps/cli/docs.ts', ['add', src, '--name', 'a/b.md', '--trace', 'new']).status, 1);
	assert.equal(run('apps/cli/docs.ts', ['add', src, '--name', 'x.txt', '--trace', 'new']).status, 1);
	assert.equal(run('apps/cli/docs.ts', ['add', src, '--name', 'x.html', '--trace', 'new']).status, 2, 'the name\'s extension must match the file');
	assert.equal(run('apps/cli/docs.ts', ['add', src, '--name', 'other.md']).status, 2, 'no trace id');
	assert.ok(!existsSync(path.join(dir, 'evil.md')) && !existsSync(path.join(root, 'evil.md')));
	assert.equal(run('apps/cli/docs.ts', ['add', src, '--force', '--trace', 'new']).status, 0, '--force replaces');
	assert.equal(run('apps/cli/docs.ts', ['add', path.join(root, 'docs', 'notes.md'), '--trace', 'new']).status, 0);
});

test('pending add warns about an invisible .agents path but still adds', () => {
	const body = path.join(dir, 'body.md');
	writeFileSync(body, '## Summary\nDrafts are in .agents/docs/drafts.md');
	const result = run('apps/cli/pending.ts', ['add', 'report', 'Drafts', '--body-file', body, '--trace', 'new']);
	assert.equal(result.status, 0, result.stderr);
	assert.ok(result.stderr.includes(`${cliCommand('docs', 'tera')} add .agents/docs/drafts.md`));
	assert.match(result.stdout, /^added /);
});
