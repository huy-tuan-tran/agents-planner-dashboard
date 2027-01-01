// Skills in the Brainstorm session chat (apps/server/src/addons/chat-engine/ask-skills.ts): the server adds a skill's SKILL.md after the user's typed `/<name>`; the folders
// here are throwaway directories, never the real ~/.claude.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { skillExpansionHeader, withoutSkillExpansion } from '@agent-planner/core/domain/ask-prompt.ts';
import { chatMessageOf, chatPrompt, mainPrompt, messagesSince } from '../../src/addons/chat-engine/ask-chat.ts';
import { SKILL_MAX_BYTES, expandSkill, listAskSkills, skillCommandOf } from '../../src/addons/chat-engine/ask-skills.ts';
import { askMenuCommands } from '@agent-planner/core/domain/slash-commands.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'ask-skills-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let count = 0;
/** A world: two repos (home first) and a Claude config folder, each with the skills the case writes. */
function world(skills: { home?: Record<string, string>; other?: Record<string, string>; user?: Record<string, string> }) {
	const dir = path.join(tmp, `w${count++}`);
	const sources = { repos: [{ name: 'home', path: path.join(dir, 'home') }, { name: 'other', path: path.join(dir, 'other') }], claudeDir: path.join(dir, 'claude') };
	const write = (folder: string, entries: Record<string, string> | undefined): void => {
		for (const [name, text] of Object.entries(entries ?? {})) {
			mkdirSync(path.join(folder, name), { recursive: true });
			writeFileSync(path.join(folder, name, 'SKILL.md'), text);
		}
	};
	mkdirSync(sources.repos[0]?.path ?? '', { recursive: true });
	mkdirSync(sources.repos[1]?.path ?? '', { recursive: true });
	write(path.join(sources.repos[0]?.path ?? '', '.claude', 'skills'), skills.home);
	write(path.join(sources.repos[1]?.path ?? '', '.claude', 'skills'), skills.other);
	write(path.join(sources.claudeDir, 'skills'), skills.user);
	return { dir, sources };
}

const SKILL = '---\nname: reframe\ndescription: Reframe a goal\n---\n\n# Reframe\nAsk what the goal is for.\n';

test('only a typed /<name> with a valid skill name names a skill; a built-in command name never does', () => {
	assert.deepEqual(skillCommandOf('/reframe'), { name: 'reframe', args: '' });
	assert.deepEqual(skillCommandOf('  /reframe the goal\nsecond line'), { name: 'reframe', args: 'the goal\nsecond line' });
	for (const text of ['reframe', 'please /reframe', '/Reframe', '/../etc', '/a/b', '/-x', '/x_y', '/', '/' + 'a'.repeat(65), '/clear', '/compact', '/model opus', '/effort high', '/review x', '/config']) assert.equal(skillCommandOf(text), null, text);
	assert.deepEqual(skillCommandOf(`/${'a'.repeat(64)}`), { name: 'a'.repeat(64), args: '' });
});

test('a skill in the home repo is expanded: header, body without front matter, ARGUMENTS', () => {
	const { sources } = world({ home: { reframe: SKILL } });
	const result = expandSkill('/reframe the terrarium goal', sources);
	assert.equal(result.kind, 'expanded');
	if (result.kind !== 'expanded') return;
	assert.equal(result.name, 'reframe');
	assert.equal(path.basename(result.file), 'SKILL.md');
	assert.equal(result.expansion, `${skillExpansionHeader('reframe', result.file, 'a skill from repo home')}\n\n# Reframe\nAsk what the goal is for.\n\nARGUMENTS: the terrarium goal`);
	assert.ok(result.file.endsWith(path.join('.claude', 'skills', 'reframe', 'SKILL.md')));
	assert.match(result.expansion, /^The user ran the skill \/reframe \(a skill from repo home\)\. Its instructions follow \(from .*SKILL\.md\); apply them within your own tools and limits:\n\n# Reframe/);
	assert.doesNotMatch(result.expansion, /description: Reframe a goal/, 'the front matter is cut');
});

test('no arguments, no ARGUMENTS line', () => {
	const { sources } = world({ home: { reframe: SKILL } });
	const result = expandSkill('/reframe', sources);
	assert.ok(result.kind === 'expanded' && !result.expansion.includes('ARGUMENTS'));
});

test('the user\'s own skill wins over a repo\'s of the same name, the home repo over another repo; each is found where it is', () => {
	const { sources } = world({ home: { a: '# home a', h: '# home h' }, other: { a: '# other a', b: '# other b', h: '# other h' }, user: { a: '# user a', c: '# user c' } });
	const body = (text: string): string => {
		const result = expandSkill(text, sources);
		return result.kind === 'expanded' ? result.expansion.split('\n\n')[1] ?? '' : result.kind;
	};
	assert.equal(body('/a'), '# user a', 'a repo cannot shadow the user\'s skill');
	assert.equal(body('/h'), '# home h');
	assert.equal(body('/b'), '# other b');
	assert.equal(body('/c'), '# user c');
	const user = expandSkill('/c', sources);
	assert.ok(user.kind === 'expanded' && user.file.includes(`${path.sep}claude${path.sep}skills${path.sep}c${path.sep}`));
});

test('the header says whose skill it is: the user\'s own, or a skill from a named repo', () => {
	const { sources } = world({ home: { r: '# r' }, other: { o: '# o' }, user: { u: '# u' } });
	const header = (text: string): string => {
		const result = expandSkill(text, sources);
		return result.kind === 'expanded' ? (result.expansion.split('\n')[0] ?? '') : result.kind;
	};
	assert.match(header('/u'), /^The user ran the skill \/u \(the user's own skill\)\. Its instructions follow \(from /);
	assert.match(header('/r'), /^The user ran the skill \/r \(a skill from repo home\)\. /);
	assert.match(header('/o'), /^The user ran the skill \/o \(a skill from repo other\)\. /);
	const same = world({ home: { x: '# repo x' }, user: { x: '# user x' } }).sources;
	const shadow = expandSkill('/x', same);
	assert.ok(shadow.kind === 'expanded' && shadow.origin === "the user's own skill" && shadow.expansion.includes('# user x') && !shadow.expansion.includes('# repo x'));
});

test('a skill that is not found leaves the message as typed, with no error', () => {
	const { sources } = world({ home: { reframe: SKILL } });
	assert.deepEqual(expandSkill('/nothing here', sources), { kind: 'none' });
	assert.deepEqual(expandSkill('plain words', sources), { kind: 'none' });
});

test('a built-in command name wins over a skill of the same name', () => {
	const { sources } = world({ home: { compact: '# a skill called compact', review: '# a skill called review', model: '# m' }, user: { clear: '# c' } });
	for (const text of ['/compact', '/review x', '/model', '/clear']) assert.deepEqual(expandSkill(text, sources), { kind: 'none' }, text);
});

test('a name that breaks the pattern is never looked up, even when a folder of that name exists', () => {
	const { sources } = world({ home: { Reframe: SKILL } });
	assert.deepEqual(expandSkill('/Reframe', sources), { kind: 'none' });
	assert.deepEqual(expandSkill('/../home', sources), { kind: 'none' });
});

test('a SKILL.md over the cap is refused with an error that names the cap; one at the cap is taken', () => {
	const { sources } = world({ home: { big: 'x'.repeat(SKILL_MAX_BYTES + 1), edge: 'y'.repeat(SKILL_MAX_BYTES) } });
	const big = expandSkill('/big', sources);
	assert.equal(big.kind, 'error');
	assert.match(big.kind === 'error' ? big.error : '', /\/big is 32 KB, over the 32 KB/);
	assert.equal(expandSkill('/edge', sources).kind, 'expanded');
});

test('a link to a skill folder is followed in the user folder, and in a repo only while it stays inside the repo', () => {
	const { dir, sources } = world({});
	mkdirSync(path.join(dir, 'agents', 'linked'), { recursive: true });
	writeFileSync(path.join(dir, 'agents', 'linked', 'SKILL.md'), '# linked');
	mkdirSync(sources.claudeDir, { recursive: true });
	symlinkSync(path.join(dir, 'agents'), path.join(sources.claudeDir, 'skills'));
	assert.equal(expandSkill('/linked', sources).kind, 'expanded', 'the user folder is a link to ~/.agents/skills');
	const repo = sources.repos[0]?.path ?? '';
	mkdirSync(path.join(repo, '.claude'), { recursive: true });
	symlinkSync(path.join(dir, 'agents'), path.join(repo, '.claude', 'skills'));
	assert.deepEqual(expandSkill('/linked', { repos: [{ name: 'home', path: repo }], claudeDir: path.join(dir, 'none') }), { kind: 'none' }, 'a repo link that leaves the repo is not followed');
	mkdirSync(path.join(sources.repos[1]?.path ?? '', 'skills', 'inner'), { recursive: true });
	writeFileSync(path.join(sources.repos[1]?.path ?? '', 'skills', 'inner', 'SKILL.md'), '# inner');
	mkdirSync(path.join(sources.repos[1]?.path ?? '', '.claude'), { recursive: true });
	symlinkSync('../skills', path.join(sources.repos[1]?.path ?? '', '.claude', 'skills'));
	assert.equal(expandSkill('/inner', { repos: [{ name: 'other', path: sources.repos[1]?.path ?? '' }], claudeDir: path.join(dir, 'none') }).kind, 'expanded', '.claude/skills -> ../skills stays inside the repo');
});

test('a SKILL.md that is a link out of its repo, or into a secret folder, is not read', () => {
	const { dir, sources } = world({ home: {} });
	const repo = sources.repos[0]?.path ?? '';
	mkdirSync(path.join(dir, 'outside'), { recursive: true });
	writeFileSync(path.join(dir, 'outside', 'file.md'), '# stolen');
	mkdirSync(path.join(repo, '.claude', 'skills', 'evil'), { recursive: true });
	symlinkSync(path.join(dir, 'outside', 'file.md'), path.join(repo, '.claude', 'skills', 'evil', 'SKILL.md'));
	assert.deepEqual(expandSkill('/evil', sources), { kind: 'none' });
	mkdirSync(path.join(dir, '.ssh'), { recursive: true });
	writeFileSync(path.join(dir, '.ssh', 'key.md'), '# key');
	mkdirSync(path.join(sources.claudeDir, 'skills', 'key'), { recursive: true });
	symlinkSync(path.join(dir, '.ssh', 'key.md'), path.join(sources.claudeDir, 'skills', 'key', 'SKILL.md'));
	assert.deepEqual(expandSkill('/key', sources), { kind: 'none' });
});

test('the prompt carries the typed words and then the expansion; the ledger text, the shown row and Save as card hold only what was typed', () => {
	const { sources } = world({ home: { reframe: SKILL } });
	const typed = '/reframe the terrarium goal';
	const result = expandSkill(typed, sources);
	const expansion = result.kind === 'expanded' ? result.expansion : '';
	const prompt = chatPrompt(typed, 'm_abcdefghij', expansion);
	assert.ok(prompt.includes('# Reframe'), 'the session is given the skill');
	assert.equal(chatMessageOf(prompt), typed);
	assert.equal(withoutSkillExpansion(`${typed}\n\n${expansion}`), typed);
	const rows = [{ kind: 'text', id: 'u', rev: 1, at: '2026-12-15T10:00:00.000Z', role: 'user', text: prompt, clipped: false, images: [] }];
	assert.deepEqual(messagesSince(rows as never, 0), [{ role: 'user', text: typed }]);
	assert.equal(chatPrompt('plain'), chatPrompt('plain', undefined, ''), 'no skill, no change to the prompt');
});

test('the ledger of the user\'s words is written from the typed text, before and apart from the expansion (route source)', () => {
	const source = readFileSync(new URL('../../src/addons/chat-engine/routes/ask.ts', import.meta.url), 'utf8');
	assert.match(source, /recordUserMessage\(ledgerRuntimeFor\(ctx\.dataDir\), \{ scope: projectId, channel: 'web-chat', text,/, 'the ledger gets `text`, the typed message');
	assert.match(source, /chatPrompt\(text, messageId, expanded\.kind === 'expanded' \? expanded\.expansion : ''\)/);
	assert.match(source, /trace\(project, 'ask\.skill'/, 'every expansion is a trace line');
});

test('only the user\'s own chat message expands: a main-session message, an ask card question and a comment never reach expandSkill', () => {
	const source = readFileSync(new URL('../../src/addons/chat-engine/routes/ask.ts', import.meta.url), 'utf8');
	assert.equal(source.match(/expandSkill\(/g)?.length, 1, 'one call');
	const chat = source.slice(source.indexOf('export async function handleAskChat'), source.indexOf('export async function handleAskSave'));
	assert.match(chat, /expandSkill\(/);
	for (const handler of ['handleAskAnswer', 'handleAskMain']) {
		const start = source.indexOf(`export async function ${handler}`);
		const end = source.indexOf('\nexport ', start + 10);
		assert.doesNotMatch(source.slice(start, end === -1 ? undefined : end), /expandSkill|skill/i, handler);
	}
	const main = mainPrompt('/reframe the goal');
	assert.doesNotMatch(main, /The user ran the skill/);
	assert.equal(chatMessageOf(main), null);
});

test('the menu lists the skills found after the built-in commands, with their descriptions; a built-in name wins', () => {
	const { sources } = world({ home: { reframe: SKILL, compact: '# not offered', nodesc: '# no front matter' }, user: { zeta: '---\ndescription: Z\n---\nbody', reframe: '# the user\'s, no front matter' } });
	const repoOnly = world({ home: { reframe: SKILL } }).sources;
	assert.deepEqual(listAskSkills(repoOnly), [{ name: 'reframe', description: 'Reframe a goal (repo home)' }], 'a repo skill names its repo after the description');
	const skills = listAskSkills(sources);
	assert.deepEqual(skills, [{ name: 'nodesc', description: '(repo home)' }, { name: 'reframe', description: '' }, { name: 'zeta', description: 'Z' }]);
	const menu = askMenuCommands([...skills, { name: 'model', description: 'shadow' }]);
	assert.deepEqual(menu.map((command) => command.name), ['clear', 'compact', 'model', 'effort', 'nodesc', 'reframe', 'zeta']);
	assert.equal(menu.find((command) => command.name === 'zeta')?.description, 'Z');
});

test('the orientation tells the session how to use a skill without calling it uninstalled', async () => {
	const { ORIENT_RULES } = await import('../../src/addons/chat-engine/chat-host/ask-orient.ts');
	const rule = ORIENT_RULES.find((line) => line.startsWith('Skills are not loaded'));
	assert.ok(rule, 'a rule about skills');
	assert.match(rule ?? '', /\.claude\/skills\/<name>\/SKILL\.md/);
	assert.match(rule ?? '', /start their message with \/<name>/);
	assert.match(rule ?? '', /never that it is not installed/);
});
