// What the task's "Autopilot trail" section shows for each row (apps/web/ui/addons/autopilot/trail-view.ts): its label, the untrusted text kept as text,
// its marks and the links (a card's detail page, where Reopen is; a peer's window; the main session's chat for a subagent).
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { TRAIL_EMPTY_TEXT, taskTrailUrl, trailRows, trailTaskOf, type TrailEntry } from '../../ui/addons/autopilot/trail-view.ts';

const SHA = 'a'.repeat(40);
const REVERT = 'b'.repeat(40);
const at = '2026-12-03T10:00:00.000Z';
const row = (entry: TrailEntry) => {
	const [only] = trailRows([entry]);
	assert.ok(only);
	return only;
};

describe('trailRows', () => {
	test('a take says the option autopilot took and links its card, where Reopen is', () => {
		const shown = row({ at, kind: 'take', title: 'Which way? <b>x</b>', item: 'q-1', option: 'The first way', takeKind: 'routine' });
		assert.equal(shown.label, 'Autopilot took "The first way"');
		assert.equal(shown.text, 'Which way? <b>x</b>');
		assert.deepEqual(shown.links, [{ text: 'card (Reopen there)', href: '#review/q-1' }]);
		assert.deepEqual(shown.marks, ['routine']);
		const reopened = row({ at, kind: 'take', title: 't', item: 'q-1', option: 'A', reopened: true });
		assert.ok(reopened.marks.includes('reopened'));
		assert.deepEqual(reopened.links, [{ text: 'card', href: '#review/q-1' }]);
	});

	test('a merge with no record card says so, with its revert; a kept one lists its checks', () => {
		const refused = row({ at, kind: 'merge', title: 'Merge x', sha: SHA, noRecord: true, revertedBy: REVERT });
		assert.equal(refused.label, 'Merged aaaaaaaa');
		assert.deepEqual(refused.marks, ['no record card', 'reverted by bbbbbbbb']);
		assert.equal(refused.warn, true);
		const kept = row({ at, kind: 'merge', title: 'Merge x', sha: SHA, item: 'r-1', checks: ['typecheck: pass', 'tests: pass'] });
		assert.deepEqual(kept.checks, ['typecheck: pass', 'tests: pass']);
		assert.deepEqual(kept.links, [{ text: 'record card', href: '#review/r-1' }]);
		assert.equal(kept.warn, false);
	});

	test('a restart says whether it ran with --force; a revert names what it reverts', () => {
		assert.deepEqual(row({ at, kind: 'restart', title: 'restarted with --force', sha: SHA, forced: true }).marks, ['--force']);
		assert.equal(row({ at, kind: 'restart', title: 'restarted', sha: SHA, forced: false }).label, 'Restarted: aaaaaaaa live');
		assert.equal(row({ at, kind: 'revert', title: 'Revert "Merge x"', sha: REVERT, reverts: SHA }).label, 'Reverted aaaaaaaa (bbbbbbbb)');
	});

	test('a peer links its window; a subagent the main session chat, where its Agent row opens the transcript', () => {
		assert.deepEqual(row({ at, kind: 'peer', title: 'peer.link', detail: 'linked', peer: 'cccccccc' }).links, [{ text: 'transcript', href: '#chats/cccccccc' }]);
		const agent = row({ at, kind: 'agent', title: 'subagent', agent: 'trail-builder', agentKind: 'subagent' });
		assert.equal(agent.label, 'Subagent trail-builder');
		assert.deepEqual(agent.links, [{ text: 'transcript (its Agent row in the chat)', href: '#main' }]);
	});

	test('status moves, steps and cards read plainly, and a card id that is not an id is not linked', () => {
		assert.equal(row({ at, kind: 'status', title: 'running → waiting-user', detail: 'question q-1' }).label, 'Status running → waiting-user');
		assert.equal(row({ at, kind: 'step', title: 'item.complete', detail: 'x', item: 'q-1' }).label, 'item.complete');
		assert.equal(row({ at, kind: 'card', title: 'Ask', detail: 'question', item: 'q-1' }).label, 'Question card');
		assert.deepEqual(row({ at, kind: 'card', title: 'Ask', detail: 'question', item: 'bad id"' }).links, []);
	});
});

test('the request names the page and the task, encoded', () => {
	assert.equal(taskTrailUrl('p-demo', 'p-trail'), '/api/task-trail?plan=p-demo&task=p-trail');
	assert.equal(taskTrailUrl('project:apd', 'apd-1'), '/api/task-trail?project=apd&task=apd-1');
	assert.ok(TRAIL_EMPTY_TEXT.length > 0);
});

test('a review item reads the trail of the task it names, bare or with its plan', () => {
	assert.deepEqual(trailTaskOf('p-trail', 'p-demo'), { page: 'p-demo', task: 'p-trail' });
	assert.deepEqual(trailTaskOf('p-sub:t1', 'p-demo'), { page: 'p-sub', task: 't1' });
	assert.deepEqual(trailTaskOf('apd:apd-1', 'project:apd'), { page: 'project:apd', task: 'apd-1' });
	assert.equal(trailTaskOf('', 'p-demo'), null);
	assert.equal(trailTaskOf('p-demo:', 'p-demo'), null);
});
