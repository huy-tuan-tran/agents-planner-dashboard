// "Send to agent now": the one line typed into the main session, naming the place and how to look at it (apps/server/src/direct-note.ts).
// The route itself runs in e2e/comments/direct-note.test.ts.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { directNoteMessage, placeOf } from '../../src/direct-note.ts';
import type { NotePlan } from '../../src/direct-note.ts';
import type { ListedDoc } from '../../src/types.ts';

describe('directNoteMessage', () => {
	// The docs carry their format too, as listed docs do; placeOf reads only what NotePlan names.
	const docs: Pick<ListedDoc, 'id' | 'name' | 'kind' | 'title' | 'format'>[] = [{ name: '20261014-0700-shots.md', id: '20261014-0700-shots', title: 'Screens', kind: 'report', format: 'md' }, { name: '20261014-0800-page.html', id: '20261014-0800-page', title: 'Page', kind: 'report', format: 'html' }, { name: 'decisions.md', id: 'decisions', title: 'Decisions', kind: 'decision', format: 'md' }];
	const plan: NotePlan = {
		id: 'alpha',
		state: { tasks: [{ id: '5-22', title: 'Settings dialog' }], findings: [{ title: 'Spacing drift' }] },
		docs,
		pending: [{ id: 'item-one', title: 'Round 4', status: 'pickup' }, { id: 'item-two', title: 'Old', status: 'done' }],
		planDoc: { path: '.agents/plans/20261012-refactor.md', content: 'Line one\nSecond line has words\nThird' },
	};
	const msg = (doc: string, extra: Partial<Parameters<typeof directNoteMessage>[0]> = {}) => directNoteMessage({ plan, doc, block: null, row: null, whole: false, quote: '', text: 'fix it', nonce: '[direct:abc123]', ...extra });

	test('every kind of place says what it is and how to look at it', () => {
		assert.deepEqual(placeOf('state:tasks:5-22', plan), { label: 'task 5-22 ("Settings dialog")', where: 'plan.ts --plan alpha show 5-22  (the Task board row, plans/alpha/state.json)' });
		assert.equal(placeOf('state:findings:0', plan).where, 'plans/alpha/state.json, findings[0]');
		assert.match(placeOf('state:tasks:5-22', { ...plan, project: 'apd' }).where, /^plan\.ts --project apd show 5-22 /, 'a project task is shown with --project');
		assert.match(placeOf('state:findings:0', plan).label, /finding #0 \("Spacing drift"\)/);
		assert.equal(placeOf('20261014-0700-shots.md', plan).where, 'docs.ts --plan alpha show 20261014-0700-shots.md  (file plans/alpha/docs/20261014-0700-shots.md)');
		assert.match(placeOf('20261014-0800-page.html', plan).where, /\.html\)$/);
		assert.deepEqual(placeOf('report:20261014-0700-shots', plan), placeOf('20261014-0700-shots.md', plan), 'a comment made when reports were separate still finds its doc');
		assert.match(placeOf('pending:item-one', plan).label, /review item item-one \("Round 4"\), now in Ready for pickup/);
		assert.doesNotMatch(placeOf('pending:item-one', plan).where, /in place/, 'only a Pending-review item gets the in-place edit hint');
		assert.doesNotMatch(placeOf('pending:item-two', plan).where, /in place/);
		assert.match(placeOf('pending:item-two', plan).where, /plans\/alpha\/done\/item-two\.md/);
		assert.deepEqual(placeOf('decisions.md', plan), { label: 'doc decisions.md ("Decisions")', where: 'docs.ts --plan alpha show decisions.md  (file plans/alpha/docs/decisions.md)' });
		assert.deepEqual(placeOf('other.md', plan), { label: 'doc other.md', where: 'docs.ts --plan alpha show other.md  (file plans/alpha/docs/other.md)' });
	});

	// The targets of a comment on the plan document, as the page writes them and isKnownTarget accepts them: plan:file, plan:L<n>, plan:L<n>-<m>.
	test('a comment on the plan document names the plan file, and its line or lines with the first line\'s text', () => {
		assert.deepEqual(placeOf('plan:file', plan), { label: 'the whole plan document', where: '.agents/plans/20261012-refactor.md' });
		assert.deepEqual(placeOf('plan:L2', plan), { label: 'plan line 2 ("Second line has words")', where: '.agents/plans/20261012-refactor.md, line 2' });
		assert.deepEqual(placeOf('plan:L1-3', plan), { label: 'plan lines 1-3 ("Line one")', where: '.agents/plans/20261012-refactor.md, lines 1-3' });
		assert.equal(msg('plan:L2', { block: 3 }), 'Direct note from the user (plan alpha) on plan line 2 ("Second line has words"). Look at: .agents/plans/20261012-refactor.md, line 2. Note: fix it [direct:abc123]');
	});

	test('a saved note names its comment id and the reply command (project scope too)', () => {
		assert.match(msg('state:tasks:5-22', { commentId: 'c_abc1' }), /Note: fix it Comment c_abc1: answer it by running comments\.ts --plan alpha reply c_abc1 "<your answer>" --session <your session id>/);
		assert.match(msg('state:tasks:5-22', { commentId: 'c_abc1', plan: { ...plan, project: 'apd' } }), /comments\.ts --project apd reply c_abc1/);
		assert.doesNotMatch(msg('state:tasks:5-22'), /reply/, 'no comment id, no reply line');
	});

	test('the block, the row, the whole-document flag and the selected text come before the note, on one line', () => {
		const text = msg('20261014-0700-shots.md', { block: 4, row: 1, quote: 'blue button' });
		assert.equal(text, 'Direct note from the user (plan alpha) on report 20261014-0700-shots.md ("Screens"). Look at: docs.ts --plan alpha show 20261014-0700-shots.md  (file plans/alpha/docs/20261014-0700-shots.md). Place: block 4, row 1. Selected text: "blue button". Note: fix it [direct:abc123]');
		assert.match(msg('20261014-0700-shots.md', { whole: true }), /Place: the whole thing\. Note: fix it/);
		assert.doesNotMatch(msg('state:tasks:5-22', { block: 3 }), /Place:/, 'a task or plan line has no block');
		assert.doesNotMatch(text, /\n/);
	});
});