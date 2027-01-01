// A subagent's agent-<id>.meta.json that holds valid JSON of the wrong shape (null, a number, a string, an array, fields that are not text)
// reads exactly like a missing one: the agent is still listed by its id, with no name or description, instead of a TypeError.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { agentsOfSession } from '@agent-planner/core/domain/plan-drift.ts';

const projects = mkdtempSync(path.join(tmpdir(), 'dashboard-board-non-object-'));
afterAll(() => rmSync(projects, { recursive: true, force: true }));

// The last one is an object whose fields have the wrong types: each such field reads like a missing one.
const NOT_OBJECTS = ['null', '42', '"text"', '[1, 2]', '{"name":7,"description":["x"]}'];

test('agentsOfSession lists an agent whose meta.json is not the expected shape like one without a meta.json', () => {
	for (const [index, content] of NOT_OBJECTS.entries()) {
		const transcript = path.join(projects, `session-${index}.jsonl`);
		writeFileSync(transcript, '');
		const subagents = path.join(projects, `session-${index}`, 'subagents');
		mkdirSync(subagents, { recursive: true });
		writeFileSync(path.join(subagents, 'agent-with-meta.jsonl'), '');
		writeFileSync(path.join(subagents, 'agent-with-meta.meta.json'), content);
		writeFileSync(path.join(subagents, 'agent-without-meta.jsonl'), '');
		const agents = agentsOfSession(transcript).map(({ id, name, description }) => ({ id, name, description }));
		assert.deepEqual(agents.sort((a, b) => a.id.localeCompare(b.id)), [
			{ id: 'with-meta', name: '', description: '' },
			{ id: 'without-meta', name: '', description: '' },
		], content);
	}
});
