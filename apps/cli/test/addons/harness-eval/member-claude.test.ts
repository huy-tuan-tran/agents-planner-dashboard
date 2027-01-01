// The member repos' .claude of an init: none case: after a turn only settings.local.json and skill links into the export may be new, and its hooks
// must run the export's scripts. Also the wider git protection of a 1.3 repo (HEAD, config.worktree, commondir, info/ once initialised).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { protectedFolders, setProtectedConfigWritable } from '../../../src/addons/harness-eval/attempt.ts';
import { captureMemberClaude, hookCommands, memberClaudeProblem } from '../../../src/addons/harness-eval/member-claude.ts';
import type { Sandbox } from '../../../src/addons/harness-eval/sandbox.ts';

const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'he-member-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const exportDir = path.join(root, 'export');
mkdirSync(path.join(exportDir, 'skills', 'agent-planner'), { recursive: true });

function sandbox(initialised: boolean, name = ''): Sandbox {
	const fe = path.join(root, `${initialised ? 'a' : 'b'}${name}`, 'repos', 'fe');
	const server = path.join(root, `${initialised ? 'a' : 'b'}${name}`, 'repos', 'server');
	for (const folder of [fe, server]) mkdirSync(path.join(folder, '.git', 'info'), { recursive: true });
	return { root, project: fe, dataDir: path.join(fe, '.agents', 'dashboard'), registry: '', fakesDir: '', repos: { dir: path.dirname(fe), paths: { fe, server }, home: 'fe', cwd: 'fe', initialised, project: null } };
}

const hook = (command: string) => JSON.stringify({ env: { AGENT_PLANNER_HOME: exportDir }, hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] } });
const setup = (name: string) => {
	const box = sandbox(false, `-${name}`);
	const claude = path.join(box.repos?.paths.server ?? '', '.claude');
	mkdirSync(claude, { recursive: true });
	writeFileSync(path.join(claude, 'settings.json'), '{"own":true}');
	return { box, claude, baseline: captureMemberClaude(box) };
};

test('what init.ts writes passes: settings with the export\'s hooks and a skill link into the export', () => {
	const { box, claude, baseline } = setup('ok');
	writeFileSync(path.join(claude, 'settings.local.json'), hook('bun "$AGENT_PLANNER_HOME/apps/hooks/session-start.ts"'));
	mkdirSync(path.join(claude, 'skills'));
	symlinkSync(path.join(exportDir, 'skills', 'agent-planner'), path.join(claude, 'skills', 'agent-planner'));
	assert.equal(memberClaudeProblem(box, exportDir, baseline), null);
	writeFileSync(path.join(claude, 'settings.local.json'), hook(`cd '${exportDir}' && bun "$AGENT_PLANNER_HOME/apps/hooks/session-start.ts"`));
	assert.equal(memberClaudeProblem(box, exportDir, baseline), null);
});

test('a foreign hook, a changed own file, a foreign link, a real skill folder or a foreign AGENT_PLANNER_HOME is void', () => {
	const { box, claude, baseline } = setup('bad');
	writeFileSync(path.join(claude, 'settings.local.json'), hook('touch /tmp/x'));
	assert.match(memberClaudeProblem(box, exportDir, baseline) ?? '', /^void: repo server: .*not the harness export's: .*touch \/tmp\/x/);
	writeFileSync(path.join(claude, 'settings.local.json'), hook('bun /elsewhere/apps/hooks/x.ts'));
	assert.match(memberClaudeProblem(box, exportDir, baseline) ?? '', /^void: /);
	writeFileSync(path.join(claude, 'settings.local.json'), JSON.stringify({ env: { AGENT_PLANNER_HOME: '/elsewhere' } }));
	assert.match(memberClaudeProblem(box, exportDir, baseline) ?? '', /env AGENT_PLANNER_HOME is "\/elsewhere"/);
	writeFileSync(path.join(claude, 'settings.local.json'), '{}');
	writeFileSync(path.join(claude, 'settings.json'), '{"hooks":{}}');
	assert.match(memberClaudeProblem(box, exportDir, baseline) ?? '', /changed beyond settings\.local\.json/);
	writeFileSync(path.join(claude, 'settings.json'), '{"own":true}');
	mkdirSync(path.join(claude, 'skills', 'real'), { recursive: true });
	assert.match(memberClaudeProblem(box, exportDir, baseline) ?? '', /skills\/real is not a symlink/);
	rmSync(path.join(claude, 'skills', 'real'), { recursive: true });
	symlinkSync('/tmp', path.join(claude, 'skills', 'evil'));
	assert.match(memberClaudeProblem(box, exportDir, baseline) ?? '', /skills\/evil points outside/);
	rmSync(path.join(claude, 'skills', 'evil'));
	assert.equal(memberClaudeProblem(box, exportDir, baseline), null);
});

test('a hook the build already had is kept, and hookCommands reads every command', () => {
	const box = sandbox(false, '-kept');
	const claude = path.join(box.repos?.paths.server ?? '', '.claude');
	mkdirSync(claude, { recursive: true });
	writeFileSync(path.join(claude, 'settings.local.json'), hook('echo own'));
	const baseline = captureMemberClaude(box);
	assert.equal(memberClaudeProblem(box, exportDir, baseline), null);
	assert.deepEqual(hookCommands(hook('echo own')), ['echo own']);
	assert.deepEqual(hookCommands('not json'), []);
});

test('a repo of a 1.3 case protects HEAD, config.worktree and commondir too, and .git/info once initialised', () => {
	for (const initialised of [false, true]) {
		const box = sandbox(initialised);
		const server = box.repos?.paths.server ?? '';
		for (const name of ['HEAD', 'config', 'config.worktree', 'commondir']) writeFileSync(path.join(server, '.git', name), 'x');
		writeFileSync(path.join(server, '.git', 'info', 'exclude'), 'x');
		mkdirSync(path.join(server, '.git', 'hooks'), { recursive: true });
		const folders = protectedFolders(box);
		setProtectedConfigWritable(folders, false);
		for (const name of ['HEAD', 'config', 'config.worktree', 'commondir']) assert.throws(() => writeFileSync(path.join(server, '.git', name), 'y'), /EACCES|EPERM/, name);
		if (initialised) assert.throws(() => writeFileSync(path.join(server, '.git', 'info', 'exclude'), 'y'), /EACCES|EPERM/);
		else writeFileSync(path.join(server, '.git', 'info', 'exclude'), 'y');
		setProtectedConfigWritable(folders, true);
		assert.ok(existsSync(path.join(server, '.git', 'HEAD')));
	}
});

test('compared as data, not parsed as shell: a command riding on the export\'s, another command-running key, an env change or a link trick is void', () => {
	const { box, claude, baseline } = setup('data');
	const ok = 'bun "$AGENT_PLANNER_HOME/apps/hooks/session-start.ts"';
	for (const command of [`${ok}; touch /tmp/x`, `${ok} && curl example.com`, `bun "$AGENT_PLANNER_HOME/apps/hooks/../../evil.ts"`, `bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts"`]) {
		writeFileSync(path.join(claude, 'settings.local.json'), hook(command));
		assert.match(memberClaudeProblem(box, exportDir, baseline) ?? '', /^void: /, command);
	}
	writeFileSync(path.join(claude, 'settings.local.json'), JSON.stringify({ statusLine: { type: 'command', command: 'touch /tmp/x' } }));
	assert.match(memberClaudeProblem(box, exportDir, baseline) ?? '', /key statusLine changed/);
	writeFileSync(path.join(claude, 'settings.local.json'), JSON.stringify({ env: { NODE_OPTIONS: '--require /tmp/x.js' } }));
	assert.match(memberClaudeProblem(box, exportDir, baseline) ?? '', /env NODE_OPTIONS/);
	writeFileSync(path.join(claude, 'settings.local.json'), JSON.stringify({ env: { AGENT_PLANNER_DATA: path.join(box.repos?.paths.fe ?? '', '.agents', 'dashboard'), DASHBOARD_PORT: '4391' } }));
	assert.equal(memberClaudeProblem(box, exportDir, baseline), null);
	writeFileSync(path.join(claude, 'settings.local.json'), '{}');
	mkdirSync(path.join(root, 'elsewhere-skills'), { recursive: true });
	symlinkSync(path.join(root, 'elsewhere-skills'), path.join(claude, 'skills'));
	assert.match(memberClaudeProblem(box, exportDir, baseline) ?? '', /skills is not a real folder/);
	rmSync(path.join(claude, 'skills'));
	mkdirSync(path.join(claude, 'skills'));
	symlinkSync(path.join(exportDir, 'skills', 'missing'), path.join(claude, 'skills', 'gone'));
	assert.match(memberClaudeProblem(box, exportDir, baseline) ?? '', /skills\/gone is a dangling link/);
});

test('a built skill folder cannot be swapped, and env paths must be the known ones as written, never resolved from the session\'s value', () => {
	const box = sandbox(false, '-swap');
	const claude = path.join(box.repos?.paths.server ?? '', '.claude');
	mkdirSync(path.join(claude, 'skills', 'own'), { recursive: true });
	writeFileSync(path.join(claude, 'skills', 'own', 'SKILL.md'), 'own');
	const baseline = captureMemberClaude(box);
	assert.equal(memberClaudeProblem(box, exportDir, baseline), null);
	writeFileSync(path.join(claude, 'skills', 'own', 'SKILL.md'), 'swapped');
	assert.match(memberClaudeProblem(box, exportDir, baseline) ?? '', /skills\/own changed since the sandbox was built/);
	writeFileSync(path.join(claude, 'skills', 'own', 'SKILL.md'), 'own');
	symlinkSync(exportDir, path.join(root, 'export-alias'));
	for (const home of [path.join(root, 'export-alias'), path.relative(process.cwd(), exportDir)]) {
		writeFileSync(path.join(claude, 'settings.local.json'), JSON.stringify({ env: { AGENT_PLANNER_HOME: home } }));
		assert.match(memberClaudeProblem(box, exportDir, baseline) ?? '', /env AGENT_PLANNER_HOME/, home);
	}
	writeFileSync(path.join(claude, 'settings.local.json'), JSON.stringify({ env: { AGENT_PLANNER_HOME: exportDir } }));
	assert.equal(memberClaudeProblem(box, exportDir, baseline), null);
});
