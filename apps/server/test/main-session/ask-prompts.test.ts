// What the Brainstorm session is told never says it is read only (it writes its Brainstorm workspace, runs commands there and writes ask cards: the user, 2026-12-09), in any of the places
// text reaches it: the system prompt, the orientation block, the chat message, the main session's message and an ask's prompt (routes/ask.ts).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'bun:test';
import { chatPrompt, mainPrompt } from '../../src/addons/chat-engine/ask-chat.ts';
import { ORIENT_RULES, orientationBlock } from '../../src/addons/chat-engine/chat-host/ask-orient.ts';
import { WORKSPACE_PROCESSES_ENABLED } from '@agent-planner/core/domain/brainstorm-workspace-commands.ts';
import { ASK_ANSWER_STYLE, askSystemPrompt } from '../../src/addons/chat-engine/chat-host/ask-policy.ts';

const scope = { roots: ['/r'], cliDir: '/home/apps/cli', cwd: '/r', hidden: [], workspace: '/data/projects/p/brainstorm/temp' };
const READ_ONLY = /read[- ]only|change nothing|write nothing|may not write/i;

test('no text the session receives says it is read only, and each says where it may write', () => {
	const texts = [askSystemPrompt(scope), orientationBlock(scope, []), chatPrompt('hi'), mainPrompt('hi'), ASK_ANSWER_STYLE, ...ORIENT_RULES];
	for (const text of texts) {
		// "read only commands" in the tool lines are about the CLIs, not the session: the phrases that call the session read only are the ones refused.
		assert.doesNotMatch(text.replace(/read-only (subcommand|CLIs?|commands?|tool decision|path)/gi, ''), /you are read only|session is read only|change nothing\b/i);
	}
	for (const text of [chatPrompt('hi'), mainPrompt('hi'), ASK_ANSWER_STYLE]) assert.match(text, /write only in your Brainstorm workspace and through ask-card\.ts/);
	assert.match(askSystemPrompt(scope), /brainstorm-workspace\.ts clone <repo name>/);
	assert.equal(/brainstorm-workspace\.ts run/.test(askSystemPrompt(scope)), WORKSPACE_PROCESSES_ENABLED, 'run is told about only while it is switched on');
	assert.match(orientationBlock(scope, []), /workspace: bun \/home\/apps\/cli\/brainstorm-workspace\.ts clone <repo name>/);
});

test('the ask route builds its prompt from the same line, and no source file that sends text to the session calls it read only', () => {
	const here = path.dirname(fileURLToPath(import.meta.url));
	const chatEngine = path.join(here, '..', '..', 'src', 'addons', 'chat-engine');
	const route = readFileSync(path.join(chatEngine, 'routes', 'ask.ts'), 'utf8');
	assert.match(route, /const how = ASK_ANSWER_STYLE/);
	for (const file of [path.join(chatEngine, 'routes', 'ask.ts'), path.join(chatEngine, 'ask-chat.ts')]) {
		const text = readFileSync(file, 'utf8');
		const quoted = [...text.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)].map((match) => match[2] ?? '').filter((literal) => READ_ONLY.test(literal) && /answer|question|prompt/i.test(literal));
		assert.deepEqual(quoted, [], `${path.basename(file)} sends no "read only" wording`);
	}
	assert.equal(READ_ONLY.test(ASK_ANSWER_STYLE), false);
});
