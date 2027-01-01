// The words the server puts around a message to the Brainstorm session and the words the page cuts off again are one source (packages/core/src/domain/ask-prompt.ts):
// every prompt the server builds today must show as exactly what the user typed, so a change to one side that the other misses fails here.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { chatPrompt, mainPrompt } from '../../apps/server/src/addons/chat-engine/ask-chat.ts';
import { ASK_ANSWER_STYLE as SERVER_STYLE } from '../../apps/server/src/addons/chat-engine/chat-host/ask-policy.ts';
import { orientationBlock } from '../../apps/server/src/addons/chat-engine/chat-host/ask-orient.ts';
import { promptOf } from '../../apps/server/src/addons/chat-engine/routes/ask.ts';
import { askIsMainMessage, askMessageIdOf, askShownText } from '../../apps/web/ui/addons/chat-engine/ask-view.ts';
import { ASK_ANSWER_STYLE, skillExpansionHeader } from '../../packages/core/src/domain/ask-prompt.ts';

const scope = { cliDir: '/home/apps/cli', workspace: '/data/projects/p/brainstorm/temp' };

test('the server and the page read the closing line from the one core constant', () => {
	assert.equal(SERVER_STYLE, ASK_ANSWER_STYLE);
	assert.ok(chatPrompt('hi').endsWith(ASK_ANSWER_STYLE));
	assert.ok(mainPrompt('hi').endsWith(ASK_ANSWER_STYLE));
	assert.ok(promptOf('20261209-x', 'Why?', '').endsWith(ASK_ANSWER_STYLE));
});

test('a chat message the server builds shows once, as typed, with or without its id and an orientation block', () => {
	const typed = 'why slow?\nsecond line';
	assert.equal(askShownText(chatPrompt(typed)), typed);
	assert.equal(askShownText(chatPrompt(typed, 'm_abcdefghij')), typed);
	assert.equal(askMessageIdOf(chatPrompt(typed, 'm_abcdefghij')), 'm_abcdefghij');
	assert.equal(askShownText(`${orientationBlock(scope, [])}\n\n${chatPrompt(typed, 'm_abcdefghij')}`), typed);
});

test("the main session's message the server builds shows as its text only", () => {
	assert.equal(askShownText(mainPrompt('what does the gate read?')), 'what does the gate read?');
	assert.equal(askIsMainMessage(mainPrompt('x')), true);
});

test("the ask route's question and follow-up prompts show as the user's words", () => {
	assert.equal(askShownText(promptOf('20261209-x', 'Why x?', '')), 'Why x?');
	assert.equal(askShownText(promptOf('20261209-x', 'Why x?', 'And y?')), 'And y?');
});

test('a chat message that ran a skill shows as exactly what the user typed, with or without its id and an orientation block', () => {
	const typed = '/reframe the goal\nsecond line';
	const expansion = `${skillExpansionHeader('reframe', '/repo/.claude/skills/reframe/SKILL.md', 'a skill from repo home')}\n\n# Reframe\nAsk what it is for.\n\nARGUMENTS: the goal\nsecond line`;
	assert.equal(askShownText(chatPrompt(typed, undefined, expansion)), typed);
	assert.equal(askShownText(chatPrompt(typed, 'm_abcdefghij', expansion)), typed);
	assert.equal(askShownText(`${orientationBlock(scope, [])}\n\n${chatPrompt(typed, 'm_abcdefghij', expansion)}`), typed);
});
