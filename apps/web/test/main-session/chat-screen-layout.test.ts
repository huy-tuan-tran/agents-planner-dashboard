// The Main session tab's height (apps/web/public/style.css): the tab is as tall as the window, the chat log takes what the rest leaves, with Show
// terminal open or closed, and the message box is never pushed off the tab or drawn over the log. A layout is not computed in a unit test, so this
// pins the rules that bound it; the browser check is in apps/web/AGENTS.md (screenshots at 1440x900 and 1920x1080 in apd-chat-taller's report).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'bun:test';

const css = readFileSync(path.join(import.meta.dir, '..', '..', 'public', 'style.css'), 'utf8');
const rule = (selector: string) => css.split('\n').find((line) => line.startsWith(`${selector} {`)) ?? '';

describe('The Main session tab fills the window', () => {
	test('the tab is as tall as the window less the sticky sidebars\' 16px margins, never under 34rem, and does not take its height from the header above it', () => {
		// The Sessions tab stacks the Main session's chat (this tall section) and the Brainstorm session's under it, so the height sits on the section.
		const panel = rule('#panel-main:not([hidden])');
		assert.match(panel, /flex: none/);
		assert.match(rule('#chat-section'), /height: calc\(100vh - 32px\)/);
		assert.match(rule('#chat-section'), /min-height: 34rem/);
		assert.match(rule('#ask-log-section'), /height: clamp\(/);
		assert.doesNotMatch(css, /main:has\(> #panel-main/);
	});
	test('the log takes the height left in the tab and keeps 10rem; its wrap keeps the same minimum, so the box is never drawn over it', () => {
		assert.match(rule('#chat-section'), /flex: none/);
		assert.match(rule('#chat-section .chat-log'), /flex: 1; max-height: none; min-height: 10rem/);
		assert.match(rule('#chat-section .chat-log-wrap'), /min-height: 10rem/);
		assert.match(rule('#chat-section .chat-form, #chat-section .chat-screen-details'), /flex: none/);
	});
});

describe('Show terminal open in the Main session tab', () => {
	test('the open terminal takes a bounded share of the window and scrolls inside itself', () => {
		assert.match(rule('#chat-section .chat-screen-details[open] .chat-screen'), /max-height: clamp\(6rem, 22vh, 18rem\)/);
		assert.match(rule('.chat-screen'), /overflow: auto/);
	});
	test('opening it changes nothing else: the log still fills what is left, with no cap and no tab that grows past the window', () => {
		const added = css.split('\n').filter((line) => /chat-screen-details\[open\]/.test(line));
		assert.equal(added.length, 1);
	});
	test('opening scrolls the terminal into view without moving the focus, closing does not scroll', () => {
		const section = readFileSync(path.join(import.meta.dir, '..', '..', 'ui', 'chat', 'ChatSection.svelte'), 'utf8');
		const body = section.slice(section.indexOf('let screenScrollPending'), section.indexOf('// Conversation and Changes'));
		assert.match(body, /if \(details\.open\) scrollScreenIntoView\(\)/);
		assert.match(body, /scrollIntoView\(\{ block: 'nearest', behavior: reduced \? 'auto' : 'smooth' \}\)/);
		assert.match(body, /prefers-reduced-motion: reduce/);
		assert.doesNotMatch(body, /\.focus\(/);
		assert.match(section, /ontoggle=\{\(event\) => toggleScreen\(event\.currentTarget\)\}/);
	});
});
