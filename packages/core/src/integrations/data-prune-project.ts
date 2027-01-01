// A prune of a whole project: the project's own folder and the folder of every plan of it (a sub plan too), through storage/data-prune.ts. Like that file it
// is the work, not the permission: the callers are the server's guarded POST /api/data/prune (the user's click) and `data.ts prune` (the user's words, domain/prune-gate.ts).
// Every folder that lost something gets one trace line, so the history of what was removed stays.

import { appendTraceEvent, newTraceId } from '../domain/trace.ts';
import { projectDir } from '../storage/locations.ts';
import { type PruneReport, pruneFolder, pruneLines } from '../storage/data-prune.ts';
import { scopeDirOf, projectScopes } from './session-summary-write.ts';

export interface ProjectPruneRequest {
	dataDir: string;
	projectId: string;
	months: number;
	picturesOnly?: boolean;
	dryRun?: boolean;
	now?: Date;
	/** Who asked, for the trace line: the user's click, or their words. */
	by: 'click' | 'words';
}

export interface ProjectPruneReport {
	/** One report per folder that has something to remove (or, on a dry run, would). */
	scopes: { scope: string; report: PruneReport }[];
	total: { cards: number; attachments: number; logs: number; bytes: number };
	lines: string[];
}

export function pruneProject({ dataDir, projectId, months, picturesOnly = false, dryRun = true, now = new Date(), by }: ProjectPruneRequest): ProjectPruneReport {
	projectDir(dataDir, projectId); // throws for an id that is no project id: never a path from a request
	const scopes: ProjectPruneReport['scopes'] = [];
	const total = { cards: 0, attachments: 0, logs: 0, bytes: 0 };
	for (const scope of projectScopes(dataDir, projectId)) {
		const root = scopeDirOf(dataDir, projectId, scope);
		const report = pruneFolder({ root, months, picturesOnly, dryRun, now });
		if (!report.totalBytes && !report.cards.count && !report.attachments.count && !report.logs.count) continue;
		scopes.push({ scope, report });
		total.cards += report.cards.count;
		total.attachments += report.attachments.count;
		total.logs += report.logs.count;
		total.bytes += report.totalBytes;
		if (!dryRun) {
			appendTraceEvent(root, { trace: newTraceId(), plan: scope === projectId ? `project:${projectId}` : scope, actor: by === 'click' ? 'user' : 'agent', session: null, action: 'data.prune', target: 'data', detail: `by the user's ${by}: ${report.cards.count} cards, ${report.attachments.count} attachment folders, ${report.logs.count} log months older than ${report.cutoff.slice(0, 10)}${picturesOnly ? ' (pictures only)' : ''}`.slice(0, 190) });
		}
	}
	const lines = scopes.flatMap(({ scope, report }) => [`${scope}:`, ...pruneLines(report).map((line) => `  ${line}`)]);
	if (!scopes.length) lines.push(`nothing older than ${months} month(s) to remove`);
	return { scopes, total, lines };
}
