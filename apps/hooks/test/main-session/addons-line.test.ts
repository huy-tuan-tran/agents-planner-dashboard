// The line the SessionStart hook adds naming the add-ons that are off (apps/hooks/src/addons-line.ts): nothing while all are on, the off ones
// after a flip, and only for the dashboard whose switch flipped.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { ADDONS } from '@agent-planner/core/domain/addons.ts';
import { addonFlipper } from '@agent-planner/test-support/addon-flip.ts';
import { addonsLine } from '../../src/addons-line.ts';

const flipper = addonFlipper();
const root = mkdtempSync(path.join(tmpdir(), 'addons-line-'));
afterAll(() => {
	flipper.stop();
	rmSync(root, { recursive: true, force: true });
});

test('all on prints nothing; off names exactly the off add-ons; the other dashboard is unaffected; on again prints nothing', () => {
	const shop = path.join(root, 'shop');
	const blog = path.join(root, 'blog');
	assert.equal(addonsLine(shop), null);

	assert.equal(flipper.flip(shop, 'math', false).status, 0);
	assert.equal(flipper.flip(shop, 'library', false).status, 0);
	const line = addonsLine(shop);
	assert.ok(line);
	assert.equal(line.split('\n').length, 1);
	assert.match(line, /^\[dashboard\] Add-ons off on this dashboard: math, library\. /);
	assert.equal(addonsLine(blog), null, 'blog keeps every add-on on');

	assert.equal(flipper.flip(shop, 'math', true).status, 0);
	assert.equal(flipper.flip(shop, 'library', true).status, 0);
	assert.equal(addonsLine(shop), null);
});

test('every add-on marker in the agent-planner skill names a real add-on and each one is closed', () => {
	const skill = path.join(import.meta.dir, '..', '..', '..', '..', 'skills', 'agent-planner');
	const ids = new Set<string>(ADDONS.map((addon) => addon.id));
	for (const file of ['SKILL.md', 'references/playbook.md', 'references/toolbox.md']) {
		const text = readFileSync(path.join(skill, file), 'utf8');
		const opens = [...text.matchAll(/<!-- addon:([a-z-]+) -->/g)].map((match) => match[1] ?? '');
		const closes = [...text.matchAll(/<!-- \/addon:([a-z-]+) -->/g)].map((match) => match[1] ?? '');
		assert.deepEqual(opens, closes, `${file}: markers open and close in the same order`);
		for (const id of opens) assert.ok(ids.has(id), `${file}: ${id} is an add-on`);
	}
});
