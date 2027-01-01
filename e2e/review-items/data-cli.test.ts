// `data.ts` (specs/core/data-lifecycle.md): archive search and index rebuild, and prune, which deletes history and so runs only on the user's words.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { ledgerRuntimeOf, userSays } from '@agent-planner/test-support/user-says.ts';
import { recordUserMessage } from '@agent-planner/core/storage/user-messages.ts';
import { appendArchiveEntry, rebuildArchiveIndex } from '@agent-planner/core/storage/archive-index.ts';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps/cli/data.ts');
const base = mkdtempSync(path.join(tmpdir(), 'dashboard-data-cli-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const project = path.join(base, 'projects', 'apd');
mkdirSync(path.join(base, 'plans'), { recursive: true });
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { env: { ...process.env, AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: ledgerRuntimeOf(base), CLAUDE_CODE_SESSION_ID: 'test-session' }, encoding: 'utf8' });

for (const [id, month] of [['card-ancient', '2026-02'], ['card-recent', '2026-12']] as const) {
	mkdirSync(path.join(project, 'done', month), { recursive: true });
	writeFileSync(path.join(project, 'done', month, `${id}.md`), `---\nkind: question\ntitle: Title of ${id}\n---\nbody\n`);
	mkdirSync(path.join(project, 'attachments', id), { recursive: true });
	writeFileSync(path.join(project, 'attachments', id, 'a.png'), 'png');
	appendArchiveEntry(path.join(project, 'done'), { id, title: `Title of ${id}`, kind: 'question', archivedAt: `${month}-02T00:00:00.000Z`, trace: '', task: '', outcome: 'resolved', scope: 'apd', month });
}

test('archive lists newest first, searches the index and rebuilds it from the cards', () => {
	const all = run('archive', '--project', 'apd');
	assert.equal(all.status, 0, all.stderr);
	assert.ok(all.stdout.indexOf('card-recent') < all.stdout.indexOf('card-ancient'));
	assert.match(run('archive', '--project', 'apd', '--search', 'ancient').stdout, /card-ancient[\s\S]*1 archived card/);
	assert.equal(run('archive', '--project', 'apd', '--rebuild-index').status, 2, 'a change needs a trace id');
	assert.match(run('archive', '--project', 'apd', '--rebuild-index', '--trace', 'new').stdout, /2 indexed/);
	assert.equal(rebuildArchiveIndex(path.join(project, 'done'), 'apd'), 2);
});

test('a dry run prints what would go and removes nothing', () => {
	const dry = run('prune', '--project', 'apd', '--older-than', '3m', '--dry-run');
	assert.equal(dry.status, 0, dry.stderr);
	assert.match(dry.stdout, /would remove/);
	assert.match(dry.stdout, /1 archived card\(s\)/);
	assert.ok(existsSync(path.join(project, 'attachments', 'card-ancient')));
});

test('a real prune is refused without the user\'s words, whatever the flags, and removes nothing', () => {
	for (const args of [['--older-than', '3m'], ['--older-than', '3m', '--pictures-only'], ['--older-than', '1m', '--yes']]) {
		const refused = run('prune', '--project', 'apd', ...args, '--trace', 'new');
		assert.equal(refused.status, 3, refused.stderr);
		assert.match(refused.stderr, /only the user can start it/);
	}
	assert.equal(run('prune', '--project', 'apd', '--older-than', '3m').status, 2, 'no trace id');
	assert.equal(run('prune', '--project', 'apd', '--older-than', '90').status, 2, 'the unit is explicit');
	assert.ok(existsSync(path.join(project, 'attachments', 'card-ancient')) && existsSync(path.join(project, 'done', '2026-02', 'card-ancient.md')));
	// Words about another project or another number do not unlock it either.
	const other = userSays(base, 'apd', 'prune other older than 3 months');
	assert.equal(run('prune', '--project', 'apd', '--older-than', '3m', '--user-msg', other, '--trace', 'new').status, 3);
	const number = userSays(base, 'apd', 'prune apd older than 12 months');
	assert.equal(run('prune', '--project', 'apd', '--older-than', '3m', '--user-msg', number, '--trace', 'new').status, 3);
	assert.equal(run('prune', '--project', 'apd', '--older-than', '3m', '--user-msg', 'm_notarealmessage', '--trace', 'new').status, 3, 'an id that is not in the ledger');
});

test('a forged ledger named by DASHBOARD_HOOK_STATE_DIR cannot approve a prune: the ledger is the data folder\'s own', () => {
	const forged = mkdtempSync(path.join(tmpdir(), 'dashboard-forged-ledger-'));
	try {
		const recorded = recordUserMessage(forged, { scope: 'apd', channel: 'terminal', text: 'prune apd older than 3 months', now: new Date() });
		assert.ok(recorded.ok);
		const id = recorded.ok ? recorded.message.id : '';
		const attempt = spawnSync(process.execPath, [cli, 'prune', '--project', 'apd', '--older-than', '3m', '--user-msg', id, '--trace', 'new'], { env: { ...process.env, AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: forged, CLAUDE_CODE_SESSION_ID: 'test-session' }, encoding: 'utf8' });
		assert.equal(attempt.status, 3, attempt.stdout + attempt.stderr);
		assert.ok(existsSync(path.join(project, 'done', '2026-02', 'card-ancient.md')), 'nothing was removed');
	} finally {
		rmSync(forged, { recursive: true, force: true });
	}
});

test('with the user\'s exact words it prunes once, records a trace line, and the same words cannot be used again', () => {
	const said = userSays(base, 'apd', 'prune apd older than 3 months');
	const done = run('prune', '--project', 'apd', '--older-than', '3m', '--user-msg', said, '--trace', 'new');
	assert.equal(done.status, 0, done.stderr);
	assert.match(done.stdout, /removed/);
	assert.ok(!existsSync(path.join(project, 'attachments', 'card-ancient')) && !existsSync(path.join(project, 'done', '2026-02', 'card-ancient.md')));
	assert.ok(existsSync(path.join(project, 'attachments', 'card-recent')) && existsSync(path.join(project, 'done', '2026-12', 'card-recent.md')));
	assert.equal(run('prune', '--project', 'apd', '--older-than', '3m', '--user-msg', said, '--trace', 'new').status, 3, 'the claim is spent');
	assert.match(run('archive', '--project', 'apd').stdout, /1 archived card/);
});
