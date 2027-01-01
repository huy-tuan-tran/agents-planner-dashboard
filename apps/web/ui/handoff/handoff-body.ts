// Where a handoff card's body turns from the session's own text to what the dashboard read, so the page can draw the two apart.

import { HANDOFF_FACTS_HEADING } from '@agent-planner/core/domain/handoff.ts';
import type { MarkdownBlock } from '@agent-planner/core/domain/markdown.ts';

const HEADING = HANDOFF_FACTS_HEADING.replace(/^#+ /, '');

/** The index of the block that starts the dashboard's part, or -1. The last such heading: the session's own text comes before the real one. */
export function addedByDashboardFrom(blocks: readonly MarkdownBlock[]): number {
	return blocks.findLastIndex((block) => block.type === 'heading' && block.inline.map((part) => part.value).join('').trim() === HEADING);
}
