// Rule tags resolve to a file and heading text read from the harness files, never to a number.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { resolveRule } from '../../../src/addons/harness-eval/rules.ts';

const harness = mkdtempSync(path.join(tmpdir(), 'harness-eval-rules-'));
afterAll(() => rmSync(harness, { recursive: true, force: true }));

function write(file: string, text: string) {
	mkdirSync(path.dirname(path.join(harness, file)), { recursive: true });
	writeFileSync(path.join(harness, file), text);
}

write('skills/agent-planner/SKILL.md', '## Rules\n\n### 1. Every command carries ids\n\n### 12. Another rule\n');
write('skills/agent-planner/references/playbook.md', '## 4. Ask the user\n\n## 5. Handle a pickup item\n');
write('skills/agent-planner/references/toolbox.md', '## pending.ts: the review inbox\n\n## plan.ts: one plan\n');
write('apps/hooks/remind.ts', '');
write('apps/cli/pending.ts', '');
write('specs/core/workflow.md', '# The workflow\n');

test('numbered tags resolve to the heading text, not just the number', () => {
	assert.deepEqual(resolveRule('rule:12', harness), { ok: true, file: 'skills/agent-planner/SKILL.md', heading: '12. Another rule' });
	assert.deepEqual(resolveRule('playbook:5', harness), { ok: true, file: 'skills/agent-planner/references/playbook.md', heading: '5. Handle a pickup item' });
	assert.deepEqual(resolveRule('loop:4', harness), { ok: true, file: 'skills/agent-planner/references/playbook.md', heading: '4. Ask the user' });
});

test('toolbox, hook, cli and sessions tags point at their files', () => {
	assert.deepEqual(resolveRule('toolbox:pending', harness), { ok: true, file: 'skills/agent-planner/references/toolbox.md', heading: 'pending.ts: the review inbox' });
	assert.deepEqual(resolveRule('hook:remind', harness), { ok: true, file: 'apps/hooks/remind.ts', heading: '' });
	assert.deepEqual(resolveRule('cli:pending', harness), { ok: true, file: 'apps/cli/pending.ts', heading: '' });
	assert.deepEqual(resolveRule('sessions', harness), { ok: true, file: 'specs/core/workflow.md', heading: '' });
});

test('a step tag points at a numbered heading of any skill', () => {
	write('skills/context-library/SKILL.md', '# The library\n\n## 1. Find the library\n\n## 2. Choose what to add\n');
	assert.deepEqual(resolveRule('step:context-library:2', harness), { ok: true, file: 'skills/context-library/SKILL.md', heading: '2. Choose what to add' });
	assert.equal(resolveRule('step:context-library:9', harness).ok, false);
	assert.deepEqual(resolveRule('step:missing-skill:1', harness), { ok: true, file: 'skills/missing-skill/SKILL.md', heading: '', warning: 'step:missing-skill:1: skills/missing-skill/SKILL.md does not exist yet' });
	assert.equal(resolveRule('step:context-library', harness).ok, false);
	assert.equal(resolveRule('step:../agent-planner:1', harness).ok, false);
});

test('a verify-card tag is a warning while its skill file does not exist', () => {
	const missing = resolveRule('verify-card:gate', harness);
	assert.ok(missing.ok && missing.warning?.includes('does not exist'));
	write('skills/verify-cards/SKILL.md', '# Verify tasks\n');
	const present = resolveRule('verify-card:gate', harness);
	assert.ok(present.ok && present.warning === undefined);
});

test('an unknown tag, a missing heading and a bad argument are errors', () => {
	for (const tag of ['rule:99', 'loop:abc', 'toolbox:nothing', 'hook:other', 'cli:missing', 'sessions:x', 'whatever:1', 'verify-card:Bad Topic']) {
		const resolved = resolveRule(tag, harness);
		assert.equal(resolved.ok, false, tag);
	}
	const unknown = resolveRule('whatever:1', harness);
	assert.ok(!unknown.ok && unknown.error.includes('unknown rule tag'));
});
