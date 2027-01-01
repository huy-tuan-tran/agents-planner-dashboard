// What a fresh (unregistered) session reads at start for a project: the read-only overview and, for a project that lists repos, the context block
// (apps/hooks/src/project-lines.ts).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { hookCommand } from '@agent-planner/core/domain/commands.ts';
import { createProject, setProjectRepos } from '@agent-planner/core/storage/projects.ts';
import { REPO_WORLD_CALLER, gitCheckout, repoWorld } from '@agent-planner/test-support/repo-world.ts';
import { projectContextLines, projectOverview, projectSummaryLine } from '../../src/project-lines.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-overview-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const view = (base: string) => ({ base, registry: { plans: {}, projects: {}, workers: [] }, probe: {} });

describe('projectOverview for a session that is not registered', () => {
	test('opens read-only and keeps to facts: no coordinating role, no "you handle it", no improvements instruction', () => {
		const world = repoWorld(tmp, 'overview');
		const lines = projectOverview(view(world.data), 'terra', { registered: false });
		assert.equal(lines[0], `[dashboard] Project "terra" (Terrarium), read-only: this session is not registered (${hookCommand('remind')} --status says who is).`);
		assert.equal(lines[1], '- alpha "Alpha" (active, 0/0 done): no plan session | tasks: 0 running, 0 ready, 0 waiting on review | 0 to review, 0 in pickup');
		assert.doesNotMatch(lines.join('\n'), /you coordinate|you handle|You are the main session/);
		assert.match(projectOverview(view(world.data), 'terra')[0] ?? '', /^\[dashboard\] You are the main session of project "terra"/, 'registered wording is unchanged');
	});

	test('a project with no plans says so without the add command', () => {
		const world = repoWorld(tmp, 'noplans');
		createProject(world.data, { id: 'empty', title: 'Empty', ...REPO_WORLD_CALLER });
		assert.equal(projectOverview(view(world.data), 'empty', { registered: false })[1], '- no plans yet');
	});

	test('the one-line summary for a project past the first two', () => {
		const world = repoWorld(tmp, 'summary');
		assert.equal(projectSummaryLine(world.data, 'terra'), `[dashboard] Project "terra" (Terrarium), 1 plan(s), read-only: this session is not registered (${hookCommand('remind')} --status says who is).`);
	});
});

describe('projectContextLines', () => {
	test('names the repos, the one this session is in, the entry points with its repo first, and the --repo rule', () => {
		const world = repoWorld(tmp, 'context');
		const { workspace, fe, server } = world.repos;
		assert.deepEqual(projectContextLines(world.data, 'terra', { name: 'fe', path: fe }), [
			`[dashboard] Project "terra" spans 3 repos: workspace ${workspace} (home), fe ${fe} (you are in fe), server ${server}.`,
			'Read first: fe/AGENTS.md.',
			"Name each task's and review item's repo with --repo <name>.",
		]);
	});

	test('with several entry points the session repo comes first; a session outside every repo gets no "you are in"', () => {
		const world = repoWorld(tmp, 'order');
		const { workspace, fe, server } = world.repos;
		const extra = path.join(path.dirname(workspace), 'docs');
		gitCheckout(extra);
		const repos = [{ name: 'workspace', path: workspace, home: true as const }, { name: 'fe', path: fe }, { name: 'server', path: server }, { name: 'docs', path: extra }];
		setProjectRepos(world.data, 'terra', repos, { workspace: ['README.md'], server: ['AGENTS.md', 'specs/README.md'] }, REPO_WORLD_CALLER);
		const here = projectContextLines(world.data, 'terra', { name: 'server', path: server });
		assert.equal(here.length, 3, 'a 4-repo project adds three lines');
		assert.equal(here[1], 'Read first: server/AGENTS.md, server/specs/README.md, workspace/README.md.');
		assert.doesNotMatch(projectContextLines(world.data, 'terra', null).join('\n'), /you are in/);
	});

	test('a project with no repos adds nothing', () => {
		const world = repoWorld(tmp, 'norepos', { listRepos: false });
		assert.deepEqual(projectContextLines(world.data, 'terra', null), []);
	});
});
