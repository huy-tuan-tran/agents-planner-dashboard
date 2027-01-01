// apps/server/src/subagents.ts: finding a subagent's transcript file from an Agent call id (its meta file's toolUseId) or an agent id, through the
// no-follow listing only. The route that serves it is covered by e2e/main-session/chat-agent.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileStamp, findAgentFile } from '../../src/subagents.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-subagents-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const SESSION = '55555555-aaaa-bbbb-cccc-000000000005';
const AGENT = 'a0123456789abcdef';
const OTHER = 'afedcba9876543210';

/** A project folder with the session's transcript and its subagents folder; returns the transcript path. */
function world(name: string): { transcript: string; dir: string } {
	const project = path.join(tmp, name);
	const dir = path.join(project, SESSION, 'subagents');
	mkdirSync(dir, { recursive: true });
	const transcript = path.join(project, `${SESSION}.jsonl`);
	writeFileSync(transcript, '{}\n');
	return { transcript, dir };
}

const writeAgent = (dir: string, id: string, meta: Record<string, unknown> | null) => {
	writeFileSync(path.join(dir, `agent-${id}.jsonl`), '{}\n');
	if (meta) writeFileSync(path.join(dir, `agent-${id}.meta.json`), JSON.stringify(meta));
};

describe('findAgentFile', () => {
	test('finds the agent by the Agent call id its meta names, with the meta fields', () => {
		const { transcript, dir } = world('by-meta');
		writeAgent(dir, AGENT, { agentType: 'Explore', description: 'look around', model: 'm1', finished: false, toolUseId: 'toolu_01' });
		writeAgent(dir, OTHER, { agentType: 'Plan', toolUseId: 'toolu_02', finished: true });
		const found = findAgentFile(transcript, SESSION, { tool: 'toolu_01' });
		assert.deepEqual(found, { agentId: AGENT, file: path.join(dir, `agent-${AGENT}.jsonl`), meta: { agentType: 'Explore', description: 'look around', model: 'm1', finished: false } });
		assert.equal(findAgentFile(transcript, SESSION, { tool: 'toolu_02' })?.meta.finished, true);
		assert.equal(findAgentFile(transcript, SESSION, { tool: 'toolu_03' }), null);
	});

	test('an agent that appears later is found, and finished flips on the next lookup', () => {
		const { transcript, dir } = world('later');
		assert.equal(findAgentFile(transcript, SESSION, { tool: 'toolu_10' }), null);
		writeAgent(dir, AGENT, { toolUseId: 'toolu_10', finished: false });
		assert.equal(findAgentFile(transcript, SESSION, { tool: 'toolu_10' })?.meta.finished, false);
		writeFileSync(path.join(dir, `agent-${AGENT}.meta.json`), JSON.stringify({ toolUseId: 'toolu_10', finished: true }));
		assert.equal(findAgentFile(transcript, SESSION, { tool: 'toolu_10' })?.meta.finished, true);
	});

	test('a fork has no toolUseId: the agent id names it, with an empty meta when there is no meta file', () => {
		const { transcript, dir } = world('fork');
		writeAgent(dir, AGENT, null);
		const found = findAgentFile(transcript, SESSION, { tool: 'toolu_20', agent: AGENT });
		assert.deepEqual(found?.meta, { agentType: '', description: '', model: '', finished: false });
		assert.equal(findAgentFile(transcript, SESSION, { tool: 'toolu_20', agent: OTHER }), null, 'an agent with no file is not found');
		assert.equal(findAgentFile(transcript, SESSION, { tool: 'toolu_20' }), null);
	});

	test('a symlinked agent file, a symlinked subagents folder and a symlinked session folder are not followed', () => {
		const linkedFile = world('linked-file');
		writeFileSync(path.join(tmp, 'elsewhere.jsonl'), '{}\n');
		symlinkSync(path.join(tmp, 'elsewhere.jsonl'), path.join(linkedFile.dir, `agent-${AGENT}.jsonl`));
		writeFileSync(path.join(linkedFile.dir, `agent-${AGENT}.meta.json`), JSON.stringify({ toolUseId: 'toolu_30' }));
		assert.equal(findAgentFile(linkedFile.transcript, SESSION, { tool: 'toolu_30' }), null);

		const real = path.join(tmp, 'real-subagents');
		mkdirSync(real);
		writeAgent(real, AGENT, { toolUseId: 'toolu_31' });
		const linkedDir = path.join(tmp, 'linked-dir');
		mkdirSync(path.join(linkedDir, SESSION), { recursive: true });
		symlinkSync(real, path.join(linkedDir, SESSION, 'subagents'));
		assert.equal(findAgentFile(path.join(linkedDir, `${SESSION}.jsonl`), SESSION, { tool: 'toolu_31' }), null);

		const linkedSession = path.join(tmp, 'linked-session');
		mkdirSync(linkedSession);
		const realSession = path.join(tmp, 'real-session');
		mkdirSync(path.join(realSession, 'subagents'), { recursive: true });
		writeAgent(path.join(realSession, 'subagents'), AGENT, { toolUseId: 'toolu_32' });
		symlinkSync(realSession, path.join(linkedSession, SESSION));
		assert.equal(findAgentFile(path.join(linkedSession, `${SESSION}.jsonl`), SESSION, { tool: 'toolu_32' }), null);
	});

	test('two agents with one toolUseId: the first in id order keeps the call, whatever is created or listed later', () => {
		const { transcript, dir } = world('same-tool');
		writeAgent(dir, OTHER, { toolUseId: 'toolu_50' });
		assert.equal(findAgentFile(transcript, SESSION, { tool: 'toolu_50' })?.agentId, OTHER);
		writeAgent(dir, AGENT, { toolUseId: 'toolu_50' });
		assert.equal(findAgentFile(transcript, SESSION, { tool: 'toolu_50' })?.agentId, OTHER, 'a later file does not take the call over');
		const second = world('same-tool-2');
		writeAgent(second.dir, OTHER, { toolUseId: 'toolu_51' });
		writeAgent(second.dir, AGENT, { toolUseId: 'toolu_51' });
		assert.equal(findAgentFile(second.transcript, SESSION, { tool: 'toolu_51' })?.agentId, AGENT, 'in one listing the smaller id wins');
	});

	test('a meta that gains its toolUseId after a lookup is found once its stamp changes', () => {
		const { transcript, dir } = world('unnamed');
		writeAgent(dir, AGENT, { agentType: 'fork' });
		assert.equal(findAgentFile(transcript, SESSION, { tool: 'toolu_60' }), null);
		assert.equal(findAgentFile(transcript, SESSION, { tool: 'toolu_60' }), null);
		writeFileSync(path.join(dir, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'fork', toolUseId: 'toolu_60' }));
		assert.equal(findAgentFile(transcript, SESSION, { tool: 'toolu_60' })?.agentId, AGENT);
	});

	test('files that are not agent-<id>.jsonl are ignored', () => {
		const { transcript, dir } = world('names');
		writeFileSync(path.join(dir, 'agent-notanid.jsonl'), '{}\n');
		writeFileSync(path.join(dir, `agent-${AGENT}.jsonl.bak`), '{}\n');
		writeFileSync(path.join(dir, `agent-${AGENT}.meta.json`), JSON.stringify({ toolUseId: 'toolu_40' }));
		assert.equal(findAgentFile(transcript, SESSION, { tool: 'toolu_40' }), null, 'a meta with no transcript file is not an agent yet');
	});
});

test('fileStamp changes when the file does and is null for a symlink or a missing file', () => {
	const file = path.join(tmp, 'stamp.jsonl');
	writeFileSync(file, 'a\n');
	const before = fileStamp(file);
	writeFileSync(file, 'a\nb\n');
	assert.notEqual(fileStamp(file)?.size, before?.size);
	symlinkSync(file, path.join(tmp, 'stamp-link.jsonl'));
	assert.equal(fileStamp(path.join(tmp, 'stamp-link.jsonl')), null);
	assert.equal(fileStamp(path.join(tmp, 'missing.jsonl')), null);
});
