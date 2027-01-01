// The Changes view as data (apps/web/ui/code-diff/changes-view.ts) and the item model's flag for it (apps/web/ui/detail/detail-model.ts).
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { changeGroups, changeSections, changesNotes, changesSummary, chatChangesUrl, commitChangesUrl, fileCounts, fileIndexOf, fileNote, fileTitle, focusedCommitSha, reviewChangesUrl, type ChangedFile, type ChangesReply } from '../../ui/code-diff/changes-view.ts';
import { detailModel } from '../../ui/detail/detail-model.ts';
import { formatClock } from '../../ui/lib/format.ts';
import type { InboxItem } from '../../ui/lib/types.ts';

const file = (fields: Partial<ChangedFile> = {}): ChangedFile => ({ path: 'a.ts', oldPath: null, status: 'modified', additions: 2, deletions: 1, binary: false, source: 'abc12345def', hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['-x', '+y', '+z'] }], ...fields });
const reply = (fields: Partial<ChangesReply> = {}): ChangesReply => ({ files: [], commits: [], tooLarge: false, truncated: false, problems: [], ...fields });

describe('changes view', () => {
	test('the urls name a page and an item, never a sha or a path', () => {
		assert.equal(reviewChangesUrl('alpha', 'review-one'), '/api/review-diff?plan=alpha&item=review-one');
		assert.equal(reviewChangesUrl('project:apd', 'a b'), '/api/review-diff?project=apd&item=a%20b');
		assert.equal(chatChangesUrl('alpha'), '/api/chat-diff?plan=alpha');
		assert.equal(chatChangesUrl('project:apd'), '/api/chat-diff?project=apd');
	});

	test('sections follow the sources in order; a commit is titled by its short sha and subject', () => {
		const sections = changeSections(reply({
			commits: [{ sha: 'abc12345def', subject: 'Fix the cart', author: 'T', date: '' }],
			worktree: '2026-01-01T10:00:00.000Z',
			files: [file(), file({ path: 'b.ts' }), file({ source: 'worktree', path: 'c.ts' }), file({ source: 'range' }), file({ source: 'session' }), file({ source: 'ffff0000aaaa' })],
		}));
		assert.deepEqual(sections.map((section) => [section.key, section.title, section.files.length]), [
			['abc12345def', 'abc12345 Fix the cart', 2],
			['worktree', `Uncommitted changes, saved ${formatClock('2026-01-01T10:00:00.000Z')}`, 1],
			['range', 'All changes in the range', 1],
			['session', 'Edited in this chat', 1],
			['ffff0000aaaa', 'ffff0000', 1],
		]);
	});

	test('file lines, counts and the note for a file with no hunks', () => {
		assert.equal(fileTitle(file({ status: 'renamed', oldPath: 'old.ts', path: 'new.ts' })), 'old.ts -> new.ts');
		assert.equal(fileTitle(file({ oldPath: 'ignored.ts' })), 'a.ts');
		assert.equal(fileCounts(file()), '+2 -1');
		assert.equal(fileCounts(file({ binary: true })), 'binary');
		assert.equal(fileNote(file()), '');
		assert.match(fileNote(file({ binary: true, hunks: [] })), /Binary/);
		assert.match(fileNote(file({ hunks: [] })), /Too large/);
		assert.match(fileNote(file({ hunks: [], additions: 0, deletions: 0 })), /No line changes/);
	});

	test('the summary and the notes', () => {
		assert.equal(changesSummary(reply()), 'No changes.');
		assert.equal(changesSummary(reply({ files: [file(), file()] })), '2 files changed, +4 -2');
		assert.equal(changesSummary(reply({ files: [file()] })), '1 file changed, +2 -1');
		assert.deepEqual(changesNotes(reply()), []);
		assert.equal(changesNotes(reply({ tooLarge: true, truncated: true, problems: ['commit abc is gone'] })).length, 3);
	});
});

describe('changes grouped by repo', () => {
	const commit = (sha: string, repo?: string) => ({ sha, subject: `commit ${sha}`, author: 'T', date: '', ...(repo ? { repo } : {}) });

	test('a reply with no repos (a review item, a one-repo chat) is one group with no heading, as before', () => {
		const groups = changeGroups(reply({ commits: [commit('aaaa1111')], files: [file({ source: 'session' })] }));
		assert.deepEqual(groups.map((group) => [group.repo, group.commits.length, group.sections.length]), [[null, 1, 1]]);
	});

	test('a session that changed two repos: one group per repo, in the list order, each with its files and its commits', () => {
		const groups = changeGroups(reply({
			repos: ['home', 'fe'],
			commits: [commit('aaaa1111', 'fe'), commit('bbbb2222', 'home'), commit('cccc3333', 'fe')],
			files: [file({ source: 'session', repo: 'fe', path: 'app.tsx' }), file({ source: 'session', repo: 'home', path: 'a.ts' }), file({ source: 'session', repo: 'fe', path: 'b.tsx' })],
		}));
		assert.deepEqual(groups.map((group) => [group.repo, group.commits.map((entry) => entry.sha), group.sections.flatMap((section) => section.files.map((entry) => entry.path))]), [
			['home', ['bbbb2222'], ['a.ts']],
			['fe', ['aaaa1111', 'cccc3333'], ['app.tsx', 'b.tsx']],
		]);
	});

	test('a repo with commits and no edited files still shows; files outside every repo get a last group', () => {
		const groups = changeGroups(reply({ repos: ['home', 'fe'], commits: [commit('aaaa1111', 'fe')], files: [file({ source: 'session', path: '/elsewhere/x.ts' })] }));
		assert.deepEqual(groups.map((group) => [group.repo, group.commits.length, group.sections.length]), [['home', 0, 0], ['fe', 1, 0], ['', 0, 1]]);
	});
});

describe('the item model offers Changes only for an item linked to code', () => {
	const item = (fields: Partial<InboxItem>): InboxItem => ({ id: 'r1', status: 'pending', kind: 'review', title: 'T', body: 'b', task: '', trace: '', created: '2026-01-01T10:00:00.000Z', session: '', commits: '', worktree: '', ...fields }) as InboxItem;
	const flag = (fields: Partial<InboxItem>) => detailModel({ type: 'review', id: 'r1' }, { pending: [item(fields)], docs: [] }, 'p')?.hasChanges;

	test('commits or a saved worktree diff', () => {
		assert.equal(flag({}), false);
		assert.equal(flag({ commits: 'abc1234' }), true);
		assert.equal(flag({ worktree: '2026-01-01T10:00:00.000Z' }), true);
	});
});

describe('focusedCommitSha', () => {
	const commits = [
		{ sha: 'abc1234def5678abc1234def5678abc1234def56', subject: 'one', author: 'a', date: '' },
		{ sha: 'abc9999def5678abc1234def5678abc1234def56', subject: 'two', author: 'a', date: '' },
	];

	test('a short sha resolves to the first listed commit it starts', () => {
		assert.equal(focusedCommitSha(reply({ commits }), 'abc1234'), commits[0]?.sha);
		assert.equal(focusedCommitSha(reply({ commits }), 'ABC9999'), commits[1]?.sha);
	});

	test('the full sha resolves to itself; no match and no token resolve to null', () => {
		assert.equal(focusedCommitSha(reply({ commits }), commits[1]?.sha ?? ''), commits[1]?.sha);
		assert.equal(focusedCommitSha(reply({ commits }), 'fffffff'), null);
		assert.equal(focusedCommitSha(reply({ commits }), null), null);
	});
});

describe('a summary card link to one commit and file', () => {
	test('the url names a page, a sha and optionally a repo; the file the link named is found by its path', () => {
		assert.equal(commitChangesUrl('alpha', 'a'.repeat(40), '', 'card-one'), `/api/commit-diff?plan=alpha&item=card-one&sha=${'a'.repeat(40)}`);
		assert.equal(commitChangesUrl('project:apd', 'abc1234', 'front end', 'card-two'), '/api/commit-diff?project=apd&item=card-two&sha=abc1234&repo=front%20end');
		const found = reply({ files: [file({ path: 'a.ts' }), file({ path: 'src/b.ts' })] });
		assert.equal(fileIndexOf(found, 'src/b.ts'), 1);
		assert.equal(fileIndexOf(found, 'missing.ts'), -1);
		assert.equal(fileIndexOf(found, ''), -1);
	});
});
