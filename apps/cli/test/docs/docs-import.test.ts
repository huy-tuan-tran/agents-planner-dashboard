// The invisible-path warning behind `docs.ts add <file>` and `pending.ts add` (apps/cli/src/docs-import.ts).
// The CLIs themselves run in e2e/docs/docs-import.test.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'bun:test';
import { invisibleAgentPaths } from '../../src/docs-import.ts';

test('invisibleAgentPaths flags .agents files outside docs/ only, whatever the data folder is named', () => {
	// invisibleAgentPaths derives "already visible" from dataDir()/projectRoot(), not a hardcoded folder
	// name: prove it works for the conventional name and for a differently-named data folder alike.
	for (const dataFolderName of [path.join('.agents', 'dashboard'), path.join('.agents', 'planner')]) {
		const projRoot = mkdtempSync(path.join(tmpdir(), 'docs-import-visible-'));
		const prevProject = process.env.CLAUDE_PROJECT_DIR;
		const prevData = process.env.AGENT_PLANNER_DATA;
		process.env.CLAUDE_PROJECT_DIR = projRoot;
		process.env.AGENT_PLANNER_DATA = path.join(projRoot, dataFolderName);
		try {
			const rel = dataFolderName.split(path.sep).join('/');
			const body = `See \`.agents/docs/tera-ds-issue-drafts.md\`, ${rel}/plans/tera/docs/ok.md and ${rel}/docs/old.md, also /x/.agents/memory/a.html.`;
			assert.deepEqual(invisibleAgentPaths(body), ['.agents/docs/tera-ds-issue-drafts.md', '.agents/memory/a.html']);
			assert.deepEqual(invisibleAgentPaths('nothing here'), []);
		} finally {
			if (prevProject === undefined) delete process.env.CLAUDE_PROJECT_DIR;
			else process.env.CLAUDE_PROJECT_DIR = prevProject;
			if (prevData === undefined) delete process.env.AGENT_PLANNER_DATA;
			else process.env.AGENT_PLANNER_DATA = prevData;
			rmSync(projRoot, { recursive: true, force: true });
		}
	}
});
