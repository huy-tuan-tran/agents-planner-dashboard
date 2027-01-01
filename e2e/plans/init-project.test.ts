// init.ts --project: one shared dashboard for a project across four git repos, a rerun that changes nothing, and a dry run that writes nothing.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { HOME_DIR } from '@agent-planner/core/storage/locations.ts';
import { readProject, readProjectHistory } from '@agent-planner/core/storage/projects.ts';
import { INIT_PORT, initProjectWorld } from '@agent-planner/test-support/init-project-world.ts';

const worlds: { remove: () => void }[] = [];
const world = () => {
	const created = initProjectWorld('init-project');
	worlds.push(created);
	return created;
};
afterEach(() => {
	for (const created of worlds.splice(0)) created.remove();
});

const hooksOf = (settings: Record<string, unknown>) => settings.hooks as Record<string, { hooks: { command: string }[] }[]>;

test('sets up the home and every member, and records the project', () => {
	const w = world();
	w.write(path.join(w.repos.workspace, 'AGENTS.md'), '# workspace');
	w.write(path.join(w.repos.workspace, 'context-manifest.yml'), 'files: []');
	w.write(path.join(w.repos.fe, 'AGENTS.md'), '# fe');
	w.write(path.join(w.repos.fe, '.agents', 'specs', 'index.md'), '# specs');
	w.write(path.join(w.repos.server, 'AGENTS.md'), '# server');
	symlinkSync('AGENTS.md', path.join(w.repos.server, 'CLAUDE.md'));
	w.write(path.join(w.repos.server, 'AGENT_CONTEXT.md'), '# layout');
	w.write(path.join(w.repos.design, 'CLAUDE.md'), '# design');

	const result = w.init(w.projectArgs('terra', { extra: ['--title', 'Terra', '--context', 'fe=.agents/specs/index.md'] }));
	assert.equal(result.status, 0, result.stderr);

	for (const repo of Object.values(w.repos)) {
		const settings = w.settingsOf(repo);
		const env = settings.env as Record<string, string>;
		assert.equal(env.AGENT_PLANNER_DATA, w.data);
		assert.equal(env.DASHBOARD_PORT, INIT_PORT);
		assert.equal(env.AGENT_PLANNER_HOME, HOME_DIR);
		assert.equal(env.AGENT_PLANNER_REGISTRY, w.registry);
		assert.deepEqual(Object.keys(hooksOf(settings)).sort(), ['PreCompact', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit', 'WorktreeCreate', 'WorktreeRemove']);
		for (const skill of ['agent-planner', 'verify-cards', 'pause-autopilot', 'status-update', 'context-library', 'repo-specs', 'complete-session', 'apd-session-handoff', 'apd-session-delegate']) {
			const link = path.join(repo, '.claude', 'skills', skill);
			assert.ok(lstatSync(link).isSymbolicLink());
			assert.equal(readlinkSync(link), path.join(HOME_DIR, 'skills', skill));
		}
		const lines = w.excludeLines(repo);
		assert.ok(lines.includes('.claude/settings.local.json'), `${repo}: settings not excluded`);
		assert.ok(lines.includes('.claude/skills/agent-planner'));
		assert.equal(lines.includes('.agents/dashboard/'), repo === w.repos.workspace);
	}
	for (const name of ['fe', 'server', 'design'] as const) assert.ok(!existsSync(path.join(w.repos[name], '.agents', 'dashboard')));
	assert.ok(existsSync(path.join(w.data, 'plans')) && existsSync(path.join(w.data, '.runtime')));

	const list = JSON.parse(readFileSync(w.registry, 'utf8')) as { dashboards: { dataDir: string; projectRoot: string; port: number }[] };
	assert.equal(list.dashboards.length, 1);
	assert.deepEqual([list.dashboards[0]?.dataDir, list.dashboards[0]?.projectRoot, list.dashboards[0]?.port], [w.data, w.repos.workspace, Number(INIT_PORT)]);

	const project = readProject(w.data, 'terra');
	assert.equal(project?.title, 'Terra');
	assert.deepEqual(project?.repos, [
		{ name: 'workspace', path: w.repos.workspace, home: true },
		{ name: 'fe', path: w.repos.fe },
		{ name: 'server', path: w.repos.server },
		{ name: 'design', path: w.repos.design },
	]);
	// The server's CLAUDE.md resolves to its AGENTS.md, so it is skipped there; the design repo has only a CLAUDE.md.
	assert.deepEqual(project?.context, {
		workspace: ['AGENTS.md', 'context-manifest.yml'],
		fe: ['AGENTS.md', '.agents/specs/index.md'],
		server: ['AGENTS.md', 'AGENT_CONTEXT.md'],
		design: ['CLAUDE.md'],
	});
	const projectFolder = path.join(w.data, 'projects', 'terra');
	assert.deepEqual(readTraceEvents(projectFolder).map((event) => event.action), ['project.create', 'project.repos']);
	assert.equal(readTraceEvents(projectFolder)[1]?.session, 'init');
	assert.deepEqual(readProjectHistory(projectFolder).map((record) => record.change), ['create', 'repos']);
});

test('the session id in the environment goes on the trace events', () => {
	const w = world();
	assert.equal(w.init(w.projectArgs(), { CLAUDE_CODE_SESSION_ID: 'sess-9' }).status, 0);
	assert.equal(readTraceEvents(path.join(w.data, 'projects', 'terra'))[0]?.session, 'sess-9');
});

test('a rerun prints unchanged for every step and writes nothing more', () => {
	const w = world();
	w.write(path.join(w.repos.fe, 'AGENTS.md'), '# fe');
	const args = w.projectArgs('terra', { extra: ['--title', 'Terra'] });
	assert.equal(w.init(args).status, 0);
	const before = readFileSync(w.registry, 'utf8');
	const second = w.init(args);
	assert.equal(second.status, 0, second.stderr);
	const lines = second.stdout.trim().split('\n');
	assert.ok(lines.length >= 20, second.stdout);
	for (const line of lines) assert.match(line, /: unchanged$/);
	assert.equal(readFileSync(w.registry, 'utf8'), before);
	assert.equal(readTraceEvents(path.join(w.data, 'projects', 'terra')).length, 2);
	assert.equal(w.excludeLines(w.repos.fe).filter((line) => line === '.claude/settings.local.json').length, 1);
});

test('the merge keeps every other key and an existing SessionStart hook', () => {
	const w = world();
	const own = { hooks: [{ type: 'command', command: 'echo fe-start' }] };
	w.write(w.settingsFile(w.repos.fe), JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] }, env: { FOO: 'bar' }, hooks: { SessionStart: [own], PreToolUse: [{ matcher: 'Bash', hooks: [] }] } }));
	const args = w.projectArgs();
	assert.equal(w.init(args).status, 0);
	const settings = w.settingsOf(w.repos.fe);
	assert.deepEqual(settings.permissions, { allow: ['Bash(ls:*)'] });
	assert.equal((settings.env as Record<string, string>).FOO, 'bar');
	const preTool = hooksOf(settings).PreToolUse ?? [];
	assert.deepEqual(preTool[0], { matcher: 'Bash', hooks: [] });
	assert.match(preTool[1]?.hooks[0]?.command ?? '', /apps\/hooks\/other-project-guard\.ts/);
	assert.equal(preTool.length, 2);
	const start = hooksOf(settings).SessionStart ?? [];
	assert.deepEqual(start[0], own);
	assert.match(start[1]?.hooks[0]?.command ?? '', /apps\/hooks\/session-start\.ts/);
	assert.equal(start.length, 2);
	const again = w.init(args);
	assert.ok(again.stdout.includes('fe: settings: unchanged'), again.stdout);
});

test('a hand-added context entry stays on a rerun, and --title renames the project', () => {
	const w = world();
	w.write(path.join(w.repos.fe, 'AGENTS.md'), '# fe');
	assert.equal(w.init(w.projectArgs('terra', { extra: ['--title', 'Terra'] })).status, 0);
	w.write(path.join(w.repos.fe, 'notes.md'), '# notes');
	assert.equal(w.init(w.projectArgs('terra', { extra: ['--title', 'Terra', '--context', 'fe=notes.md'] })).status, 0);
	assert.deepEqual(readProject(w.data, 'terra')?.context?.fe, ['AGENTS.md', 'notes.md']);
	const renamed = w.init(w.projectArgs('terra', { extra: ['--title', 'Terrarium'] }));
	assert.match(renamed.stdout, /project terra title: renamed to Terrarium/);
	assert.equal(readProject(w.data, 'terra')?.title, 'Terrarium');
	assert.deepEqual(readProject(w.data, 'terra')?.context?.fe, ['AGENTS.md', 'notes.md']);
});

test('a home alone works, and the home name defaults to its folder name', () => {
	const w = world();
	const result = w.init(['--project', 'solo', '--home', w.repos.workspace, '--port', INIT_PORT]);
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(readProject(w.data, 'solo')?.repos?.map((repo) => repo.name), ['workspace']);
});

test('--dry-run prints what would happen and writes nothing; a real run then does it, and a dry run after it is unchanged', () => {
	const w = world();
	w.write(path.join(w.repos.fe, 'AGENTS.md'), '# fe');
	const before = w.snapshot();
	const dry = w.init(w.projectArgs('terra', { extra: ['--dry-run'] }));
	assert.equal(dry.status, 0, dry.stderr);
	assert.deepEqual(w.snapshot(), before);
	assert.ok(!existsSync(w.data));
	const lines = dry.stdout.trim().split('\n');
	assert.ok(lines.every((line) => /: would /.test(line)), dry.stdout);
	assert.ok(lines.includes('workspace: data folder: would create .agents/dashboard/{plans,.runtime}'));
	assert.ok(lines.some((line) => line.startsWith('fe: settings: would write')));

	const real = w.init(w.projectArgs());
	assert.equal(real.status, 0, real.stderr);
	const labels = (text: string) => text.trim().split('\n').map((line) => line.split(/: (?:would )?(?:create|add|write|link|set|updat|wrote|linked|created|added)/)[0]);
	assert.deepEqual(labels(real.stdout), labels(dry.stdout));
	const afterDry = w.init(w.projectArgs('terra', { extra: ['--dry-run'] }));
	for (const line of afterDry.stdout.trim().split('\n')) assert.match(line, /: unchanged$/);
	assert.deepEqual(readdirSync(path.join(w.repos.fe, '.claude')).sort(), ['settings.local.json', 'skills']);
});
