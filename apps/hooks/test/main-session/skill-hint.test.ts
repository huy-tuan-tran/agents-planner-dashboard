// The line the SessionStart hook adds so a session loads the agent-planner skill (apps/hooks/src/skill-hint.ts).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { SKILL_HINT, VERIFY_SKILL_HINT, skillHint } from '../../src/skill-hint.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-skill-hint-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const projectWith = (name: string, install?: (skills: string) => void): string => {
	const project = path.join(tmp, name);
	const skills = path.join(project, '.claude', 'skills');
	mkdirSync(skills, { recursive: true });
	install?.(skills);
	return project;
};

test('a project with the skill installed gets one line naming the skill and when to load it', () => {
	const project = projectWith('copied', (skills) => {
		mkdirSync(path.join(skills, 'agent-planner'));
		writeFileSync(path.join(skills, 'agent-planner', 'SKILL.md'), '---\nname: agent-planner\n---\n');
	});
	const hint = skillHint(project);
	assert.ok(hint, 'a hint');
	assert.equal(hint.split('\n').length, 1);
	assert.match(hint, /^\[dashboard\] /);
	assert.match(hint, /agent-planner skill/);
	assert.match(hint, /plan\.ts/);
});

test('a project that links the skill folder (setup Step 3) gets it too', () => {
	const target = path.join(tmp, 'skill-source');
	mkdirSync(target);
	writeFileSync(path.join(target, 'SKILL.md'), '---\nname: agent-planner\n---\n');
	assert.ok(skillHint(projectWith('linked', (skills) => symlinkSync(target, path.join(skills, 'agent-planner')))));
});

test('a project without the skill gets nothing: the hint never names a skill the session cannot load', () => {
	assert.equal(skillHint(projectWith('without')), null);
	assert.equal(skillHint(path.join(tmp, 'no-such-project')), null);
});

test('the verify-cards skill adds its own sentence, on one line, and only where it is installed', () => {
	const install = (skills: string, name: string) => {
		mkdirSync(path.join(skills, name));
		writeFileSync(path.join(skills, name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
	};
	const both = skillHint(projectWith('both', (skills) => (install(skills, 'agent-planner'), install(skills, 'verify-cards'))));
	assert.equal(both, `${SKILL_HINT} ${VERIFY_SKILL_HINT}`);
	assert.equal(both?.split('\n').length, 1);
	assert.equal(skillHint(projectWith('planner-only', (skills) => install(skills, 'agent-planner'))), SKILL_HINT);
	assert.equal(skillHint(projectWith('verify-only', (skills) => install(skills, 'verify-cards'))), VERIFY_SKILL_HINT);
	assert.match(VERIFY_SKILL_HINT, /verify-cards skill/);
});
