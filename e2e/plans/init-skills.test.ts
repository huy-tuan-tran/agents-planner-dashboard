// init.ts links the agent-planner, verify-cards, pause-autopilot, status-update, context-library, repo-specs, complete-session, apd-session-handoff and apd-session-delegate skills into the project and keeps the links out of git.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, test } from 'bun:test';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cli = path.join(repoRoot, 'apps', 'cli', 'init.ts');
const SKILLS = ['agent-planner', 'verify-cards', 'pause-autopilot', 'status-update', 'context-library', 'repo-specs', 'complete-session', 'apd-session-handoff', 'apd-session-delegate'];

let project: string;

beforeEach(() => {
	project = mkdtempSync(path.join(tmpdir(), 'agent-planner-init-skills-'));
});

afterEach(() => {
	rmSync(project, { recursive: true, force: true });
});

const run = () => spawnSync(process.execPath, [cli, project], { encoding: 'utf8' });
const linkOf = (name: string) => path.join(project, '.claude', 'skills', name);
const excludeLines = () => readFileSync(path.join(project, '.git', 'info', 'exclude'), 'utf8').split('\n');

test('a git checkout gets both skills linked and listed in .git/info/exclude, once', () => {
	assert.equal(spawnSync('git', ['init', '-q', project]).status, 0);
	const first = run();
	assert.equal(first.status, 0, first.stderr);
	for (const name of SKILLS) {
		assert.ok(lstatSync(linkOf(name)).isSymbolicLink(), `${name} is a link`);
		assert.equal(readlinkSync(linkOf(name)), path.join(repoRoot, 'skills', name));
		assert.ok(existsSync(path.join(linkOf(name), 'SKILL.md')), `${name} loads through the link`);
		assert.ok(excludeLines().includes(`.claude/skills/${name}`));
	}
	assert.equal(run().status, 0);
	for (const name of SKILLS) assert.equal(excludeLines().filter((line) => line === `.claude/skills/${name}`).length, 1);
});

test('a project that is not a git checkout gets the links and no exclude file', () => {
	assert.equal(run().status, 0);
	for (const name of SKILLS) assert.ok(lstatSync(linkOf(name)).isSymbolicLink());
	assert.ok(!existsSync(path.join(project, '.git')));
});

test('an existing path is never replaced, and a different skill holding the name is a warning', () => {
	mkdirSync(linkOf('verify-cards'), { recursive: true });
	writeFileSync(path.join(linkOf('verify-cards'), 'SKILL.md'), 'mine');
	const result = run();
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /warning: .*verify-cards.*another skill holds the name/);
	assert.equal(readFileSync(path.join(linkOf('verify-cards'), 'SKILL.md'), 'utf8'), 'mine');
	assert.ok(lstatSync(linkOf('agent-planner')).isSymbolicLink(), 'the other skill is still linked');
});
