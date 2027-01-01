// The layout of a session summary card (specs/addons/autopilot.md, "The session summary"): the sections in their order, each with the heading it carries. The
// writer (session-summary.ts) fills one slot per section with lines of Markdown and `renderTemplate` joins them, so the order and the headings live here and
// nowhere else. A slot left empty is not drawn (a heading with nothing under it never appears). Pure.

export type SummarySlot = 'glance' | 'timeline' | 'handed' | 'done' | 'lessons' | 'changes' | 'resume';

/** Top to bottom: the gist first, one timeline of what the user decided and what autopilot chose, kept and waited on, what was done, what went wrong and why, the code behind it, and how to carry on. */
export const SUMMARY_TEMPLATE: readonly { slot: SummarySlot; heading: string }[] = [
	{ slot: 'glance', heading: 'At a glance' },
	{ slot: 'timeline', heading: 'Timeline' },
	{ slot: 'handed', heading: 'Cards autopilot handed to you' },
	{ slot: 'done', heading: 'What was done' },
	{ slot: 'lessons', heading: 'Lessons learned' },
	{ slot: 'changes', heading: 'Code changes' },
	{ slot: 'resume', heading: 'Pause and resume plan' },
];

/** The card body: each filled slot under its `## heading` (the body follows at once), a blank line after every block. */
export function renderTemplate(filled: Readonly<Partial<Record<SummarySlot, readonly string[]>>>): string {
	const lines: string[] = [];
	for (const { slot, heading } of SUMMARY_TEMPLATE) {
		const body = filled[slot];
		if (body && body.length > 0) lines.push(`## ${heading}`, ...body, '');
	}
	return lines.join('\n');
}
