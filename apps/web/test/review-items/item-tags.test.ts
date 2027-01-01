// The one item tag system (apps/web/ui/review/item-tags.ts): every kind in every lane says the same words, and no other file draws a kind badge by hand.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'bun:test';
import { itemTags, laneLabel, outcomeTag } from '../../ui/review/item-tags.ts';

const KINDS = ['question', 'review', 'summary', 'ask', 'ticket', 'comments'] as const;
const WORD: Record<string, string> = { question: 'question', review: 'review', summary: 'summary', ask: 'ask', ticket: 'ticket', comments: 'comments' };
const lanes = [
	{ name: 'Pending review', fields: { status: 'pending' } },
	{ name: 'Ready for pickup', fields: { status: 'pickup' } },
	{ name: 'Picked up (in progress)', fields: { status: 'pickup', working: { at: 'x' } } },
	{ name: 'Archived', fields: { status: 'done', outcome: 'user-closed' } },
];

test('every kind in every lane: the kind word, then the lane word on the full size; a live ask is in Brainstorm and never says review', () => {
	for (const kind of KINDS) {
		for (const lane of lanes) {
			const item = { kind, ...lane.fields } as never;
			const compact = itemTags(item, { size: 'compact' });
			const full = itemTags(item, { size: 'full' });
			assert.equal(compact[0]?.text.toLowerCase(), WORD[kind], `${kind} compact kind`);
			assert.equal(compact[0]?.role, 'kind');
			assert.equal(
				compact.some((tag) => tag.role === 'lane'),
				false,
			);
			const expected = kind === 'ask' && lane.name !== 'Archived' ? 'Brainstorm' : lane.name;
			assert.equal(full[1]?.text, expected, `${kind} in ${lane.name}`);
			assert.equal(laneLabel(item), expected);
			if (kind === 'ask' && expected === 'Brainstorm') assert.ok(!full.some((tag) => /review/i.test(tag.text)), 'a live ask never says review');
		}
	}
});

test('an ask: its state next to the kind; a transform request and how an item ended are flags', () => {
	const words = (fields: object) => itemTags({ kind: 'ask', status: 'pending', ...fields } as never).map((tag) => tag.text);
	assert.deepEqual(words({}), ['Ask', 'Open']);
	assert.deepEqual(words({ status: 'pickup', askTransformRequested: '2026-01-01T00:00:00.000Z' }), ['Ask', 'Open', 'turn into a task requested']);
	assert.equal(outcomeTag({ status: 'done', outcome: 'user-read' } as never)?.text, 'read by you');
	assert.equal(outcomeTag({ status: 'done', outcome: 'merged' } as never)?.text, 'merged into a newer summary');
	assert.equal(outcomeTag({ status: 'done' } as never), null);
	const taken = itemTags({ kind: 'question', status: 'done' } as never, { size: 'compact', taken: { tag: 'taken by autopilot', option: 'A', note: 'n' } });
	assert.deepEqual(
		taken.map((tag) => tag.text),
		['question', 'taken by autopilot: A'],
	);
	assert.equal(itemTags({ kind: 'summary', status: 'pending', edited: 'x' } as never, { size: 'full' }).at(-1)?.text, 'edited');
});

function sources(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return name === 'dist' || name === 'node_modules' ? [] : sources(path);
		return /\.(svelte|ts)$/.test(name) ? [path] : [];
	});
}

test('no file other than ItemTags.svelte draws an item kind badge by hand', () => {
	const root = new URL('../../ui', import.meta.url).pathname;
	const offenders = sources(root).filter((file) => /class="pill"[^>]*data-kind=|kindLabel\(item\)\}<\/span>|>Summary<\/span>/.test(readFileSync(file, 'utf8')) && !file.endsWith('ItemTags.svelte'));
	assert.deepEqual(offenders, []);
	const panel = readFileSync(join(root, 'detail/DetailPanel.svelte'), 'utf8');
	assert.ok(panel.includes('<ItemTags'));
	assert.ok(!panel.includes('The command that turns it into a task'));
});
