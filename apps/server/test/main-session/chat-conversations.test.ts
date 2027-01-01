// /resume's list in a chat session (apps/server/src/addons/chat-engine/chat-host/conversations.ts): the transcripts of one repo folder only, newest first, capped,
// each with its first typed prompt (local commands, meta and interrupt lines skipped) as cleaned text; symlinks and names that are not a session
// id are never read. The routes around it are in e2e/main-session/chat-routes.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { CONVERSATIONS_LISTED, FIRST_PROMPT_MAX, firstPromptOf, listConversations, projectFolderName } from '../../src/addons/chat-engine/chat-host/conversations.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'chat-conversations-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const id = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444444444444`;
const line = (entry: object) => `${JSON.stringify(entry)}\n`;
const user = (content: unknown, extra: object = {}) => line({ type: 'user', message: { role: 'user', content }, ...extra });

test('the folder name is Claude Code\'s: every character but a letter or a digit becomes a dash', () => {
	assert.equal(projectFolderName('/Users/me/my.repo_x'), '-Users-me-my-repo-x');
});

test('the first prompt skips meta, sidechain, interrupt and local command lines, and is cleaned and cut', () => {
	const head = [
		line({ type: 'summary', summary: 'old' }),
		user('<command-name>/clear</command-name>'),
		user('<local-command-stdout></local-command-stdout>'),
		user('caveat', { isMeta: true }),
		user('from a subagent', { isSidechain: true }),
		user('[Request interrupted by user]'),
		'not json\n',
		user([{ type: 'text', text: 'Fix\tthe\n<b>build</b>' }]),
		user('second'),
	].join('');
	assert.equal(firstPromptOf(head), 'Fix the <b>build</b>');
	assert.equal(firstPromptOf(user('x'.repeat(FIRST_PROMPT_MAX + 50))).length, FIRST_PROMPT_MAX);
	assert.equal(firstPromptOf(line({ type: 'assistant', message: { content: [] } })), '');
});

test('lists only this folder\'s transcripts, newest first, at most CONVERSATIONS_LISTED; symlinks and other names are skipped', () => {
	const projects = path.join(tmp, 'projects');
	const repo = path.join(tmp, 'repo');
	mkdirSync(repo, { recursive: true });
	const dir = path.join(projects, projectFolderName(repo));
	const other = path.join(projects, projectFolderName(path.join(tmp, 'other')));
	mkdirSync(dir, { recursive: true });
	mkdirSync(other, { recursive: true });
	const total = CONVERSATIONS_LISTED + 3;
	for (let n = 1; n <= total; n++) {
		const file = path.join(dir, `${id(n)}.jsonl`);
		writeFileSync(file, user(`prompt ${n}`));
		utimesSync(file, n * 1000, n * 1000);
	}
	writeFileSync(path.join(other, `${id(999)}.jsonl`), user('another repo'));
	writeFileSync(path.join(dir, 'notes.jsonl'), user('not a session'));
	symlinkSync(path.join(other, `${id(999)}.jsonl`), path.join(dir, `${id(998)}.jsonl`));
	const listed = listConversations(repo, projects);
	assert.equal(listed.length, CONVERSATIONS_LISTED);
	assert.deepEqual(listed[0], { sessionId: id(total), firstPrompt: `prompt ${total}`, at: new Date(total * 1000 * 1000).toISOString() });
	assert.ok(listed.every((conversation) => conversation.sessionId !== id(999) && conversation.sessionId !== id(998)), 'no other folder, no symlink');
	assert.deepEqual(listConversations(path.join(tmp, 'missing'), projects), [], 'a folder with no transcripts lists nothing');
});
