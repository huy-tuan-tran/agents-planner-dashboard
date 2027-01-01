// Spotting report bodies that point at .agents/ files the dashboard cannot show (a doc is imported with `docs.ts add`).

import path from 'node:path';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { homeRepo } from '@agent-planner/core/storage/project-repos.ts';
import { escapeRegExp } from '@agent-planner/core/domain/regexp.ts';

const AGENTS_PATH_RE = /(?:^|[\s`'"(<\[/])((?:[\w.-]+\/)*\.agents\/[\w./-]*[\w-]\.[A-Za-z0-9]+)/g;

// Where the dashboard's data actually lives, relative to the project (whatever dataDir() resolved to,
// under whatever name or location it is configured with): a report path under its docs/ (or
// pending|pickup|done|attachments) is already shown somewhere in the dashboard, so not "invisible".
// null when no data folder is configured yet, or when dataDir() lives outside the project entirely.
function dataDirRel(): string | null {
	try {
		const rel = path.relative(homeRepo(), dataDir()).split(path.sep).join('/');
		return rel && !rel.startsWith('..') ? rel : null;
	} catch {
		return null;
	}
}

// .agents/ file paths a report body mentions that are not under a dashboard docs folder.
export function invisibleAgentPaths(body: string): string[] {
	const found = new Set<string>();
	const rel = dataDirRel();
	const escaped = rel ? escapeRegExp(rel) : null;
	const visible = escaped ? new RegExp(`^${escaped}/(?:plans/[a-z0-9][a-z0-9-]*/)?docs/`) : null;
	const hidden = escaped ? new RegExp(`^${escaped}/(?:pending|pickup|done|attachments)/`) : null;
	for (const match of String(body).matchAll(AGENTS_PATH_RE)) {
		const raw = match[1];
		if (raw === undefined) continue;
		const ref = raw.slice(raw.indexOf('.agents/'));
		if (!visible?.test(ref) && !hidden?.test(ref)) found.add(ref);
	}
	return [...found];
}
