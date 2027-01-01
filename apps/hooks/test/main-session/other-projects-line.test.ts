// The line the SessionStart hook adds naming the other projects on the machine's list (apps/hooks/src/other-projects-line.ts).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { DashboardEntry } from '@agent-planner/core/types/dashboards.ts';
import { otherProjectsLine } from '../../src/other-projects-line.ts';

const entry = (name: string): DashboardEntry => ({ name, projectRoot: `/work/${name}`, dataDir: `/work/${name}/.agents/dashboard`, port: 4173, addedAt: '2026-12-09T00:00:00.000Z' });
const open = 'bun "/home/apps/cli/dashboards.ts" open';

test('no other project on the list leaves the line out', () => {
	assert.equal(otherProjectsLine([], 'alpha', open), null);
	assert.equal(otherProjectsLine([entry('alpha')], 'alpha', open), null);
	assert.notEqual(otherProjectsLine([entry('alpha')], undefined, open), null, 'a repo off the list sees every listed project');
});

test('names the other projects and the open command, one line, without this one', () => {
	const line = otherProjectsLine([entry('alpha'), entry('beta'), entry('gamma')], 'alpha', open);
	assert.equal(line, `[dashboard] Other projects on this machine: beta, gamma. To work in one, start a session there: ${open} <name>`);
});

test('caps the names at 5 and says how many more', () => {
	const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
	const line = otherProjectsLine(names.map(entry), 'zzz', open) ?? '';
	assert.match(line, /: a, b, c, d, e and 2 more\. /);
	assert.equal(line.split('\n').length, 1);
});
