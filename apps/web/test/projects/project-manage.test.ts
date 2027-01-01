// The project form's logic (ui/project/project-manage.ts, plan j-one-port j-17): a preview's body has no token and its Confirm carries the
// preview's, the home is never offered for a detach, and Confirm is offered only for a preview that would change something.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { attachable, confirmLabel, describeManageReply, detachable, endpointFor, lookedLine, manageBody } from '../../ui/project/project-manage.ts';

describe('the project form', () => {
	test('a preview sends no token; its Confirm sends apply with the token', () => {
		const request = { action: 'rename' as const, project: 'terra', title: 'Terrarium' };
		assert.deepEqual(manageBody(request, null), request);
		assert.deepEqual(manageBody(request, 'abc'), { ...request, apply: true, token: 'abc' });
	});

	test('the home is never offered for a detach', () => {
		assert.deepEqual(detachable([{ name: 'workspace', home: true }, { name: 'fe', home: false }, { name: 'server', home: false }]), ['fe', 'server']);
	});

	test('Confirm is offered for a preview that would change something, not for one with nothing to do, a refusal or a finished change', () => {
		assert.equal(describeManageReply({ lines: ['project terra title: would rename to T'], token: 't' }, true, false).canConfirm, true);
		const nothing = describeManageReply({ lines: ['project terra title: unchanged'], token: 't' }, true, false);
		assert.deepEqual([nothing.canConfirm, nothing.status], [false, 'Nothing to change.']);
		const refused = describeManageReply({ error: 'refused: 1 item is in pickup', refusals: ['refused: 1 item is in pickup'] }, false, false);
		assert.deepEqual([refused.canConfirm, refused.lines, refused.status], [false, ['refused: 1 item is in pickup'], 'refused: 1 item is in pickup']);
		assert.equal(describeManageReply({ lines: ['project terra title: renamed to T'] }, true, true).status, 'Done.');
	});

	test('a stale Confirm shows the new preview and may confirm it', () => {
		const stale = describeManageReply({ error: 'the project changed since the preview', lines: ['project terra repos: would set workspace'], token: 'new' }, false, true);
		assert.deepEqual([stale.canConfirm, stale.lines], [true, ['project terra repos: would set workspace']]);
		assert.equal(confirmLabel('remove'), 'Confirm remove (move to _deleted)');
	});

	test('create and attach go to the setup route, the others to manage; attach offers found repos the project does not hold yet', () => {
		assert.deepEqual((['create', 'attach', 'rename', 'detach', 'remove'] as const).map(endpointFor), ['setup', 'setup', 'manage', 'manage', 'manage']);
		assert.deepEqual(attachable([{ name: 'workspace' }, { name: 'fe' }, { name: 'design' }], [{ name: 'workspace' }, { name: 'fe' }]), ['design']);
	});

	test('the form says where it looked, and how to add a repo it did not find', () => {
		assert.equal(lookedLine(null), 'Looking for repos...');
		assert.match(lookedLine({ looked: ['~/code'], repos: [] }), /^Repos found next to the known ones, in ~\/code\. A repo elsewhere: set it up once with init\.ts --project/);
		assert.match(lookedLine({ looked: [], repos: [] }), /No folder to look in yet/);
	});

	test('a preview folds the steps already done into one line', () => {
		const shown = describeManageReply({ lines: ['a: data folder: unchanged', 'b: settings: would write x', 'project p: unchanged'], token: 't' }, true, false);
		assert.deepEqual(shown.lines, ['b: settings: would write x', '(2 steps already done)']);
	});
});
