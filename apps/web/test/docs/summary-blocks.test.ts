// What the summary card's blocks and a body's mermaid fences draw (apps/web/ui/docs/summary-blocks-view.ts, doc-blocks.ts): the timeline's order, day breaks
// and latest ten; the bars; and a ```mermaid fence in a card or doc body, drawn only while the chat-visuals add-on is on.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'bun:test';
import type { Component } from 'svelte';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { parseTimeline } from '@agent-planner/core/domain/summary-blocks.ts';
import type { TimelineEvent } from '@agent-planner/core/domain/summary-blocks.ts';
import { clearRegistryForTests, registerRenderer, rendererFor } from '../../ui/addons/registry.ts';
import { MERMAID_BLOCKS_PER_BODY, MERMAID_TEXT_MAX, diagramBlocks, isMermaidFence } from '../../ui/docs/doc-blocks.ts';
import { CHIP_LABELS, TIMELINE_SHOWN, changeWidths, chipClass, earlierLabel, progressPercent, timelineView } from '../../ui/docs/summary-blocks-view.ts';
import { parseMarkdown } from '../../ui/lib/markdown.ts';

afterEach(() => {
	overrideAddonForTests('chat-visuals', null);
	clearRegistryForTests();
});

const event = (at: string, label = at): TimelineEvent => ({ at, kind: 'wait', label, href: '' });

test('the timeline keeps oldest first, puts a day row before each day, and shows the latest ten with "show N earlier"', () => {
	const events = Array.from({ length: 14 }, (_, n) => event(`2026-12-0${n < 6 ? 1 : 2}T${String(10 + (n % 6)).padStart(2, '0')}:00`));
	const view = timelineView(events, false);
	assert.equal(view.earlier, 14 - TIMELINE_SHOWN);
	assert.equal(earlierLabel(view.earlier), 'show 4 earlier');
	const shown = view.rows.filter((row) => row.type === 'event');
	assert.equal(shown.length, TIMELINE_SHOWN);
	assert.deepEqual(view.rows.filter((row) => row.type === 'day').map((row) => (row.type === 'day' ? row.day : '')), ['2026-12-01', '2026-12-02']);
	assert.equal(view.rows[0]?.type, 'day');
	assert.deepEqual(timelineView(events, true).earlier, 0);
	assert.equal(timelineView(events, true).rows.filter((row) => row.type === 'event').length, 14);
});

test('rows are drawn in the order the parser gives, so an unsorted block still reads oldest first, with the time as HH:MM', () => {
	const events = parseTimeline('2026-12-02T09:05 | merge | later | -\n2026-12-01T23:59 | decision | earlier | -');
	const rows = timelineView(events, false).rows;
	assert.deepEqual(rows.map((row) => (row.type === 'day' ? row.day : `${row.time} ${row.event.label}`)), ['2026-12-01', '23:59 earlier', '2026-12-02', '09:05 later']);
});

test('a few events show no "earlier" and an empty timeline no rows', () => {
	assert.equal(timelineView([event('2026-12-01T10:00')], false).earlier, 0);
	assert.deepEqual(timelineView([], false), { rows: [], earlier: 0 });
});

test('progress and change bars are bounded and chips use the dashboard\'s status colours', () => {
	assert.equal(progressPercent({ label: 'p', done: 1, total: 3 }), 33);
	assert.equal(progressPercent({ label: 'p', done: 0, total: 0 }), 0);
	assert.equal(progressPercent({ label: 'p', done: 9, total: 3 }), 100);
	const entries = [{ label: 'a', added: 30, removed: 10, href: '' }, { label: 'b', added: 5, removed: 0, href: '' }];
	assert.deepEqual(changeWidths(entries[0] as (typeof entries)[0], entries), { added: 75, removed: 25 });
	const widths = changeWidths({ label: 'z', added: 0, removed: 0, href: '' }, []);
	assert.deepEqual(widths, { added: 0, removed: 0 });
	assert.equal(chipClass('waiting-user'), 'chip-waiting');
	assert.equal(chipClass('other'), 'chip-pending');
	assert.equal(CHIP_LABELS['waiting-user'], 'waiting for you');
});

test('a mermaid fence in a body is a diagram only up to a count and a size; the rest stay code', () => {
	const fence = (text: string): string => `\`\`\`mermaid\n${text}\n\`\`\``;
	const body = [...Array.from({ length: MERMAID_BLOCKS_PER_BODY + 2 }, () => fence('graph TD; A-->B')), fence('x'.repeat(MERMAID_TEXT_MAX + 1)), '```ts\nconst a = 1;\n```'].join('\n\n');
	const blocks = parseMarkdown(body);
	assert.equal(diagramBlocks(blocks).size, MERMAID_BLOCKS_PER_BODY);
	assert.equal(isMermaidFence(' Mermaid '), true);
	assert.equal(isMermaidFence('mermaid-x'), false);
	const oversized = parseMarkdown(fence('x'.repeat(MERMAID_TEXT_MAX + 1)));
	assert.equal(diagramBlocks(oversized).size, 0);
	assert.equal(diagramBlocks(parseMarkdown('```ts\nconst a = 1;\n```')).size, 0);
});

test('with the chat-visuals add-on on the body asks the registry for the chat visual renderer; with it off none is handed out, so the fence stays code', () => {
	const fake = (() => {}) as unknown as Component<{ part: never }>;
	registerRenderer('chat-visual', 'chat-visuals', fake as never);
	assert.equal(rendererFor('chat-visual'), fake);
	overrideAddonForTests('chat-visuals', false);
	assert.equal(rendererFor('chat-visual'), null);
	const block = readFileSync(new URL('../../ui/docs/MarkdownBlock.svelte', import.meta.url), 'utf8');
	assert.match(block, /block\.type === 'code' && diagram && Visual\}\s*<Visual part=\{\{ kind: 'visual-fence', fence: 'mermaid', text: block\.text \}\} \/>/, 'only the chat visual renderer draws a mermaid fence in a body');
	assert.match(block, /\{:else if block\.type === 'code'\}\s*<pre class="doc-code">/, 'the fallback is the plain code block');
});
