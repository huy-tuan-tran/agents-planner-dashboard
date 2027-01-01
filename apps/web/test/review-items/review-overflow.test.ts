// A long unbroken line on a review card wraps or is shortened, so the Review sidebar never scrolls sideways (apps/web/ui/lib/format.ts shortShas,
// used by apps/web/ui/addons/autopilot/autopilot-view.ts takenByAutopilot, and the card styles in apps/web/ui/review/Pending.svelte).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'bun:test';
import { shortShas } from '../../ui/lib/format.ts';
import { takenByAutopilot } from '../../ui/addons/autopilot/autopilot-view.ts';

const SHA = '7d88af1e72f93844fac1f6c7cff5ad7b7463adef';

test('a full merge sha in the "taken by autopilot" line shows as its first 7 digits', () => {
	const taken = takenByAutopilot({ id: 'p1', outcome: 'autopilot', reason: `taken by autopilot: merge ${SHA}` });
	assert.equal(taken?.option, 'merge 7d88af1');
	assert.doesNotMatch(taken?.note ?? '', new RegExp(SHA));
	assert.equal(shortShas(`merged by autopilot: ${SHA}`), 'merged by autopilot: 7d88af1');
	assert.equal(shortShas(`merge ${SHA.toUpperCase()}, then ${'a'.repeat(64)}`), 'merge 7D88AF1, then aaaaaaa');
});

test('short shas, hex inside a longer word and plain words are left as they are', () => {
	for (const text of ['merge 7d88af1', `x${SHA}`, `${SHA}0`, 'option A: keep it']) assert.equal(shortShas(text), text);
});

test('every line of a card wraps: the card breaks long words and no badge is kept on one line', () => {
	const styles = readFileSync(new URL('../../ui/review/Pending.svelte', import.meta.url), 'utf8').split('<style>')[1] ?? '';
	const tagStyles = readFileSync(new URL('../../ui/review/ItemTags.svelte', import.meta.url), 'utf8').split('<style>')[1] ?? '';
	const rule = (selector: string) => styles.match(new RegExp(`^\\s*${selector.replace('.', '\\.')} \\{([^}]*)\\}`, 'm'))?.[1] ?? '';
	assert.match(rule('.item'), /overflow-wrap: anywhere/);
	assert.doesNotMatch(tagStyles, /white-space: nowrap/);
	assert.match(tagStyles, /max-width: 100%/);
	// The "Superseded by <title>" link on an archived card is a link in the shared stylesheet: it wraps too.
	const followup = readFileSync(new URL('../../public/style.css', import.meta.url), 'utf8').match(/^\.comment-followup-link \{([^}]*)\}/m)?.[1] ?? '';
	assert.doesNotMatch(followup, /white-space: nowrap/);
	assert.match(followup, /overflow-wrap: anywhere/);
});
