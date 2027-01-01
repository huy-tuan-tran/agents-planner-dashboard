// Which repo an ask's baseline is read in, and the HEAD-only baseline the server writes (specs/core/data-and-inbox.md, "Brainstorm"): the server and the
// CLI choose the same folder through askRepoFolder, so the HEAD the server records is the HEAD the CLI's pickup compares with.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { MISSING_REPO_BASELINE, askRepoFolder, baselineProblem, listings, pickupBaseline, recordedBaseline, repoBaseline, repoBaselineAsync } from '../../src/integrations/ask-baseline.ts';
import { isPartialBaseline } from '../../src/domain/ask.ts';
import { createProject, setProjectRepos } from '../../src/storage/projects.ts';
import { createPendingStore } from '../../src/storage/pending-store.ts';
import { createPlan } from '../../src/storage/plans.ts';
import type { ProjectRepo } from '../../src/types/projects.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'ask-baseline-repo-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const git = (folder: string, ...args: string[]) => spawnSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
const [home, fe] = ['home', 'fe'].map((name) => path.join(tmp, name)) as [string, string];
for (const [folder, text] of [[home, 'home'], [fe, 'frontend']] as const) {
	mkdirSync(folder, { recursive: true });
	git(folder, 'init', '-q');
	writeFileSync(path.join(folder, 'a.txt'), `${text}\n`);
	git(folder, 'add', '.');
	git(folder, 'commit', '-q', '-m', text);
}
const base = path.join(home, '.agents', 'dashboard');
createProject(base, { id: 'terra', title: 'Terrarium', session: 's1', trace: 'tr_abcdefgh1' });
const repos: ProjectRepo[] = [{ name: 'home', path: home, home: true }, { name: 'fe', path: fe }];
setProjectRepos(base, 'terra', repos, undefined, { session: 's1', trace: 'tr_abcdefgh1' });
const head = (folder: string) => git(folder, 'rev-parse', 'HEAD').stdout.trim();

describe('one repo choice for the server and the CLI', () => {
	test('the ask\'s own repo wins, no name is the home repo, and a name that is not on disk is null (no silent fallback)', () => {
		assert.equal(askRepoFolder({ base, scope: 'project:terra', repo: 'fe', fallback: home }), fe);
		assert.equal(askRepoFolder({ base, scope: 'project:terra', repo: undefined, fallback: home }), home);
		assert.equal(askRepoFolder({ base, scope: 'project:terra', repo: 'nope', fallback: home }), null);
	});

	test('a missing repo records `missing-repo`, which a pickup and an answer refuse with a clear message', async () => {
		assert.equal(await recordedBaseline(null, base), MISSING_REPO_BASELINE);
		const full = `${head(home)} 0123456789abcdef`;
		const pick = pickupBaseline({ recorded: MISSING_REPO_BASELINE, now: full });
		assert.match('problem' in pick ? pick.problem : '', /repo this ask names is not on disk/);
		assert.match(baselineProblem({ recorded: MISSING_REPO_BASELINE, now: full }) ?? '', /not on disk/);
		assert.match(baselineProblem({ recorded: full, now: MISSING_REPO_BASELINE }) ?? '', /not on disk/, 'a repo that went missing later refuses too');
	});

	test('the server\'s async baseline of a repo is exactly the CLI\'s, and differs between repos', async () => {
		const folder = askRepoFolder({ base, scope: 'project:terra', repo: 'fe', fallback: home });
		assert.ok(folder);
		const server = await repoBaselineAsync(folder, base);
		assert.equal(server, repoBaseline(folder, base));
		assert.match(server, new RegExp(`^${head(fe)} [0-9a-f]{16}$`));
		assert.notEqual(head(fe), head(home));
		assert.notEqual(server, repoBaseline(home, base));
	});
});

describe('the working-tree fingerprint', () => {
	test('an untracked file, a size change and a commit change it; the data folder inside the repo does not', async () => {
		const repo = path.join(tmp, 'fp');
		const data = path.join(repo, '.agents', 'dashboard');
		mkdirSync(data, { recursive: true });
		git(repo, 'init', '-q');
		writeFileSync(path.join(repo, 'a.txt'), 'one\n');
		git(repo, 'add', 'a.txt');
		git(repo, 'commit', '-q', '-m', 'init');
		const first = await repoBaselineAsync(repo, data);
		assert.equal(first, repoBaseline(repo, data));
		writeFileSync(path.join(data, 'trace.jsonl'), 'written by a CLI\n');
		assert.equal(await repoBaselineAsync(repo, data), first, 'the data folder is left out');
		writeFileSync(path.join(repo, 'new.txt'), 'untracked\n');
		const untracked = await repoBaselineAsync(repo, data);
		assert.notEqual(untracked, first, 'an untracked file');
		assert.equal(untracked, repoBaseline(repo, data));
		writeFileSync(path.join(repo, 'a.txt'), 'one two three\n');
		assert.notEqual(await repoBaselineAsync(repo, data), untracked, 'a tracked file changed size');
		git(repo, 'commit', '-q', '-am', 'second');
		assert.notEqual((await repoBaselineAsync(repo, data)).split(' ')[0], first.split(' ')[0]);
	});

	test('past the file cap the digest is `unknown-large`, the same in the server and the CLI', async () => {
		const folder = askRepoFolder({ base, scope: 'project:terra', repo: 'fe', fallback: home });
		assert.ok(folder);
		assert.equal(await repoBaselineAsync(folder, base, { filesMax: 0 }), `${head(fe)} unknown-large`);
		assert.equal(repoBaseline(folder, base, { filesMax: 0 }), `${head(fe)} unknown-large`);
		const large = `${head(fe)} unknown-large`;
		assert.match(baselineProblem({ recorded: large, now: large }) ?? '', /this repo is too large to check that the answer changed nothing \(over 50000 files\); answer by comment instead/, 'equal sentinels never match');
		const pick = pickupBaseline({ recorded: large, now: large });
		assert.match('problem' in pick ? pick.problem : '', /too large to check/);
	});
});

describe('the baseline of a folder git cannot read, and its completion', () => {
	test('not a checkout or a missing folder is `none none`', async () => {
		const plain = path.join(tmp, 'plain');
		mkdirSync(plain);
		assert.equal(await repoBaselineAsync(plain, base), 'none none');
		assert.equal(await repoBaselineAsync(path.join(tmp, 'missing'), base), 'none none');
	});

	test('an answer waits for the pickup to complete a HEAD-only baseline', () => {
		const partial = `${head(home)} unknown`;
		assert.equal(isPartialBaseline(partial), true);
		assert.equal(isPartialBaseline(`${head(home)} 0123456789abcdef`), false);
		assert.match(baselineProblem({ recorded: partial, now: `${head(home)} 0123456789abcdef` }) ?? '', /holds only HEAD.*pending\.ts pickup/);
	});

	test('a pickup refuses a changed repo, completes a partial baseline with the same HEAD, and confirms an unchanged complete one', () => {
		const full = `${head(home)} 0123456789abcdef`;
		assert.deepEqual(pickupBaseline({ recorded: full, now: full }), { baseline: full });
		const changed = pickupBaseline({ recorded: full, now: `${head(home)} ffffffffffffffff` });
		assert.match('problem' in changed ? changed.problem : '', /the repo changed since this ask was added \(the working tree differs\)/);
		const moved = pickupBaseline({ recorded: full, now: `${'b'.repeat(40)} 0123456789abcdef` });
		assert.match('problem' in moved ? moved.problem : '', /HEAD [0-9a-f]{9} -> bbbbbbbbb/);
		assert.deepEqual(pickupBaseline({ recorded: `${head(home)} unknown`, now: full }), { baseline: full });
		const partialMoved = pickupBaseline({ recorded: `${'a'.repeat(40)} unknown`, now: full });
		assert.match('problem' in partialMoved ? partialMoved.problem : '', /the repo changed since this ask was added \(HEAD aaaaaaaaa -> /);
		assert.deepEqual(pickupBaseline({ recorded: undefined, now: full }), { baseline: full });
	});

	test('a card added where git could not be read (none none, as under the card profile) records the repo at its first pickup', () => {
		const full = `${head(home)} 0123456789abcdef`;
		assert.deepEqual(pickupBaseline({ recorded: 'none none', now: full }), { baseline: full });
		assert.ok('problem' in pickupBaseline({ recorded: 'none none', now: 'none none' }), 'still refused when the repo is unreadable now');
		assert.match(baselineProblem({ recorded: 'none none', now: full }) ?? '', /no baseline recorded.*pending\.ts pickup/);
		const dir = createPlan(base, { id: 'p-unread', title: 'Unread' });
		const store = createPendingStore({ root: dir, useDb: false });
		const id = store.addItem({ kind: 'ask', title: 'Q', body: 'b', trace: 'tr_unread1', session: 's' });
		assert.equal(store.recordAsk(id, { baseline: 'none none' }), true);
		assert.equal(store.recordAsk(id, { baseline: full }), true);
		assert.equal(store.readItem(id)?.askBaseline, full, 'a real fingerprint replaces none none');
		assert.equal(store.recordAsk(id, { baseline: `${'d'.repeat(40)} 1111111111111111` }), true);
		assert.equal(store.readItem(id)?.askBaseline, full, 'and a real one is kept, first write wins');
	});

	test('a partial baseline is completed only by a full one with the same HEAD, never replaced by another partial', () => {
		const dir = createPlan(base, { id: 'p1', title: 'P1' });
		const store = createPendingStore({ root: dir, useDb: false });
		const id = store.addItem({ kind: 'ask', title: 'Q', body: 'Q', trace: 'tr_basrepo01' });
		const headA = 'a'.repeat(40);
		assert.ok(store.recordAsk(id, { baseline: `${headA} unknown` }));
		assert.ok(store.recordAsk(id, { baseline: `${'b'.repeat(40)} unknown` }));
		assert.equal(store.readItem(id)?.askBaseline, `${headA} unknown`, 'another partial does not replace it');
		assert.ok(store.recordAsk(id, { baseline: `${'b'.repeat(40)} def4567890abcdef` }));
		assert.equal(store.readItem(id)?.askBaseline, `${headA} unknown`, 'a full baseline of another HEAD does not complete it');
		assert.ok(store.recordAsk(id, { baseline: `${headA} def4567890abcdef` }));
		assert.equal(store.readItem(id)?.askBaseline, `${headA} def4567890abcdef`, 'the same HEAD completes it');
		assert.ok(store.recordAsk(id, { baseline: `${headA} 0000000000000000` }));
		const other = store.addItem({ kind: 'ask', title: 'Q2', body: 'Q', trace: 'tr_basrepo02' });
		store.recordAsk(other, { baseline: `${headA} unknown-large` });
		store.recordAsk(store.addItem({ kind: 'ask', title: 'Q3', body: 'Q', trace: 'tr_basrepo03' }), { baseline: 'missing-repo' });
		assert.equal(store.readItem(other)?.askBaseline, `${headA} unknown-large`, 'the hyphen survives the file');
		assert.equal(store.readItem(id)?.askBaseline, `${headA} def4567890abcdef`, 'a complete baseline is never reset');
	});
});

describe('fail closed: a baseline that is not a real fingerprint never counts as a match', () => {
	const real = `${'c'.repeat(40)} 0123456789abcdef`;
	const sentinels = ['none none', `none unknown`, `${'c'.repeat(40)} unknown`, `${'c'.repeat(40)} unknown-large`, MISSING_REPO_BASELINE, `${'c'.repeat(40)} none`];

	test('an answer is refused for every sentinel on either side, even when the two strings are equal', () => {
		for (const sentinel of sentinels) {
			assert.ok(baselineProblem({ recorded: sentinel, now: sentinel }), `equal: ${sentinel}`);
			assert.ok(baselineProblem({ recorded: sentinel, now: real }), `recorded: ${sentinel}`);
			assert.ok(baselineProblem({ recorded: real, now: sentinel }), `now: ${sentinel}`);
		}
		assert.match(baselineProblem({ recorded: 'none none', now: 'none none' }) ?? '', /not a git checkout/);
		assert.equal(baselineProblem({ recorded: real, now: real }), null, 'a real fingerprint still matches itself');
	});

	test('a pickup is refused when the state of now is a sentinel, so a partial is never replaced by a partial', () => {
		for (const sentinel of sentinels) {
			assert.ok('problem' in pickupBaseline({ recorded: undefined, now: sentinel }), `no baseline, now ${sentinel}`);
			assert.ok('problem' in pickupBaseline({ recorded: `${'c'.repeat(40)} unknown`, now: sentinel }), `partial, now ${sentinel}`);
			assert.ok('problem' in pickupBaseline({ recorded: sentinel, now: real }) || sentinel === `${'c'.repeat(40)} unknown` || sentinel === 'none none', `recorded ${sentinel}`);
		}
		assert.deepEqual(pickupBaseline({ recorded: `${'c'.repeat(40)} unknown`, now: real }), { baseline: real }, 'a partial is completed by a real one');
	});

	test('one failed listing records `unknown` (completable); an overflow records `unknown-large`', () => {
		assert.deepEqual(listings('failed', { out: '' }, ''), { word: 'unknown' });
		assert.deepEqual(listings({ out: 'a\0' }, 'failed', ''), { word: 'unknown' });
		assert.deepEqual(listings('failed', 'failed', ''), { word: 'unknown' });
		assert.deepEqual(listings('overflow', { out: '' }, ''), { word: 'unknown-large' });
		assert.deepEqual(listings({ out: '' }, 'overflow', ''), { word: 'unknown-large' });
		assert.deepEqual(listings('overflow', 'failed', ''), { word: 'unknown-large' });
		assert.deepEqual(listings({ out: 'a\0b\0' }, { out: 'c\0' }, ''), { files: [['T', ['a', 'b']], ['U', ['c']]], count: 3 });
	});
});
