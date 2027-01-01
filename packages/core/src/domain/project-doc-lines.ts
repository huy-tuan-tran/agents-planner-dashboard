// The lines that put a project's decisions in front of a session before it acts: the reminder and start hooks, the first-prompt takeover hint
// and `plan.ts status` all print them, so every session that works in a project sees the same text.

import path from 'node:path';
import { readDocs } from '../storage/doc-store.ts';
import { projectDir } from '../storage/locations.ts';

/** How many of a project's docs its block names; the rest are counted. */
export const PROJECT_DOC_LINES = 8;
const oneLine = (text: string, max: number) => {
	const flat = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/**
 * A project's own docs (target `project`: the decisions and notes for every plan in it), decisions first, as lines a session reads before it
 * acts against one of them: [] when it keeps none. Each title is cleaned to one line; a doc's body is never printed.
 */
export function projectDocLines(base: string, project: string): string[] {
	if (!project) return [];
	const docs = readDocs(path.join(projectDir(base, project), 'docs'), { project })
		.filter((doc) => doc.target === 'project')
		.sort((a, b) => Number(b.kind === 'decision') - Number(a.kind === 'decision') || a.id.localeCompare(b.id));
	if (docs.length === 0) return [];
	const shown = docs.slice(0, PROJECT_DOC_LINES).map((doc) => `- ${doc.id}: ${oneLine(doc.title, 100)} (${doc.kind})`);
	return [
		`[dashboard] Project "${project}" keeps ${docs.length} doc(s) for every plan in it, its decisions on record: read the one that bears on a request before acting against it (docs.ts --project ${project} show <doc>):`,
		...shown,
		...(docs.length > PROJECT_DOC_LINES ? [`- and ${docs.length - PROJECT_DOC_LINES} more: docs.ts --project ${project} list`] : []),
	];
}
