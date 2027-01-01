// comments.ts (list) and close.ts (resolve), run as processes. The pure fold and target helpers are in
// packages/core/test/comments/comments.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import type { CommentLogRecord, ResolveRecord } from '@agent-planner/core/types/comments.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const cliDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'cli');
const cli = path.join(cliDir, 'comments.ts');
const closeCli = path.join(cliDir, 'close.ts');
const dir = mkdtempSync(path.join(tmpdir(), 'dashboard-cli-'));
const file = path.join(dir, 'comments.jsonl');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (...args: string[]) => spawnSync(process.execPath, [args[0] === 'list' ? cli : closeCli, ...args], { env: { ...process.env, DASHBOARD_COMMENTS_PATH: file, CLAUDE_CODE_SESSION_ID: 'test-session' }, encoding: 'utf8' });
const comment = (id: string, doc: string, text: string) => JSON.stringify({ type: 'comment', id, doc, block: 0, quote: '', text, at: '2026-01-01T00:00:00Z' });

writeFileSync(file, `${comment('c_a', 'x.md', 'first')}\n${comment('c_b', 'state:tasks:0-1', 'second')}\nnot json\n`);

test('list shows open comments, including state targets', () => {
	const { stdout, status } = run('list');
	assert.equal(status, 0);
	assert.match(stdout, /c_a/);
	assert.match(stdout, /c_b\s+state:tasks:0-1/);
});

test('resolve appends a record, never rewrites, and hides it from default list', () => {
	const before = readFileSync(file, 'utf8');
	const result = run('resolve', 'c_a', 'done it', '--trace', 'new');
	assert.equal(result.status, 0);
	const after = readFileSync(file, 'utf8');
	assert.ok(after.startsWith(before), 'existing lines are untouched');
	assert.equal(parseJson<CommentLogRecord>(defined(after.trim().split('\n').at(-1), 'the last line')).type, 'resolve');
	assert.doesNotMatch(run('list').stdout, /c_a/);
	const all = run('list', '--all').stdout;
	assert.match(all, /\[resolved\] c_a/);
	assert.match(all, /-> done it/);
});

test('resolve rejects unknown ids and missing notes', () => {
	assert.equal(run('resolve', 'c_nope', 'x', '--trace', 'new').status, 1);
	assert.equal(run('resolve', 'c_b').status, 2);
	assert.equal(run('bogus').status, 2);
});

test('resolve needs a session id and a trace id, inherits the comment trace, and records both', () => {
	const traced = `${JSON.stringify({ type: 'comment', id: 'c_t', doc: 'x.md', block: 0, quote: '', text: 'traced', at: '2026-01-01T00:00:00Z', trace: 'tr_abcdefgh12' })}\n${JSON.stringify({ type: 'comment', id: 'c_u', doc: 'x.md', block: 0, quote: '', text: 'traced too', at: '2026-01-01T00:00:00Z', trace: 'tr_abcdefgh12' })}\n`;
	writeFileSync(file, traced);
	const noSession = spawnSync(process.execPath, [closeCli, 'resolve', 'c_t', 'n'], { env: { ...process.env, DASHBOARD_COMMENTS_PATH: file, CLAUDE_CODE_SESSION_ID: '' }, encoding: 'utf8' });
	assert.equal(noSession.status, 2);
	assert.match(noSession.stderr, /missing session id/);
	assert.equal(run('resolve', 'c_t', 'n', '--trace', 'tr_otherzzzz1').status, 2, 'a different trace than the comment has is refused');
	const asNew = run('resolve', 'c_u', 'n', '--trace', 'new');
	assert.equal(asNew.status, 0, 'resolve inherits the comment trace, so --trace new is taken as that trace');
	assert.match(asNew.stderr, /already belongs to trace tr_abcdefgh12; it is used/);
	const ok = run('resolve', 'c_t', 'handled it');
	assert.equal(ok.status, 0);
	assert.match(ok.stdout, /trace tr_abcdefgh12/);
	const record = parseJson<ResolveRecord>(defined(readFileSync(file, 'utf8').trim().split('\n').at(-1), 'the last line'));
	assert.deepEqual([record.session, record.trace], ['test-session', 'tr_abcdefgh12']);
	assert.equal(run('list', '--all').stdout.includes('trace tr_abcdefgh12'), true);
	const legacy = `${JSON.stringify({ type: 'comment', id: 'c_old', doc: 'x.md', block: 0, quote: '', text: 'old', at: '2026-01-01T00:00:00Z' })}\n`;
	writeFileSync(file, legacy);
	assert.equal(run('resolve', 'c_old', 'n').status, 2, 'an old comment without a trace needs --trace');
	assert.equal(run('resolve', 'c_old', 'n', '--trace', 'new').status, 0);
});

test('the old closing subcommands of comments.ts only say where they moved', () => {
	for (const command of ['resolve', 'reject', 'followup']) {
		const result = spawnSync(process.execPath, [cli, command, 'c_a', 'x'], { env: { ...process.env, DASHBOARD_COMMENTS_PATH: file, CLAUDE_CODE_SESSION_ID: 'test-session' }, encoding: 'utf8' });
		assert.equal(result.status, 2);
		assert.ok(result.stderr.includes(`moved to close.ts: ${cliCommand('close', 'tera')} ${command} c_a x`));
	}
	assert.equal(spawnSync(process.execPath, [cli, 'list'], { env: { ...process.env, DASHBOARD_COMMENTS_PATH: file }, encoding: 'utf8' }).status, 0);
});
