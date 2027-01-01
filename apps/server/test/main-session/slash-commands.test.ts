// The slash commands a terminal main session offers (apps/server/src/slash-commands.ts): the user's and the repo's skills and commands, the
// enabled plugins', and the built-in list. Every folder here is a throwaway one, and CLAUDE_CONFIG_DIR is never the real home: the scanner takes
// the config folder as an argument. Hostile input first: links out of the roots, loops, oversized files, odd front matter and names.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, test } from 'bun:test';
import { BUILT_IN_COMMANDS, TERMINAL_ONLY_COMMANDS, parseFrontMatter } from '@agent-planner/core/domain/slash-commands.ts';
import { listSlashCommands } from '../../src/slash-commands.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-slash-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let repo = '';
let claude = '';
let outside = '';
let count = 0;

beforeEach(() => {
	const dir = path.join(tmp, `case-${++count}`);
	repo = path.join(dir, 'repo');
	claude = path.join(dir, 'claude');
	outside = path.join(dir, 'outside');
	for (const folder of [repo, claude, outside]) mkdirSync(folder, { recursive: true });
});

const write = (file: string, text: string) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};
const skill = (root: string, name: string, description: string) => write(path.join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nbody\n`);
const listed = () => listSlashCommands({ repoRoot: repo, claudeDir: claude });
const names = () => listed().commands.map((command) => command.name);
const custom = () => listed().commands.filter((command) => command.source !== 'built-in');

describe('links', () => {
	test('a skills folder that is a link to a folder in the repo is listed (repo .claude/skills -> ../skills)', () => {
		skill(path.join(repo, 'skills'), 'repo-skill', 'Does repo things');
		mkdirSync(path.join(repo, '.claude'), { recursive: true });
		symlinkSync('../skills', path.join(repo, '.claude', 'skills'));
		const found = custom();
		assert.deepEqual(found.map((command) => [command.name, command.source, command.description]), [['repo-skill', 'repo', 'Does repo things']]);
	});

	test('~/.claude/skills -> another folder, and each skill a link inside it, are listed (the real path of the folder being listed is trusted)', () => {
		const agents = path.join(tmp, `agents-${count}`);
		skill(agents, 'one', 'First');
		skill(path.join(agents, '_store'), 'two', 'Second');
		symlinkSync(path.join(agents, '_store', 'two'), path.join(agents, 'two'));
		symlinkSync(agents, path.join(claude, 'skills'));
		assert.deepEqual(custom().map((command) => command.name).sort(), ['one', 'two']);
	});

	test('a skill that links out of every root lists nothing and reads nothing', () => {
		skill(outside, 'secret', 'Outside the roots');
		mkdirSync(path.join(repo, '.claude', 'skills'), { recursive: true });
		symlinkSync(path.join(outside, 'secret'), path.join(repo, '.claude', 'skills', 'secret'));
		write(path.join(outside, 'cmd.md'), '---\ndescription: out\n---\n');
		mkdirSync(path.join(repo, '.claude', 'commands'), { recursive: true });
		symlinkSync(path.join(outside, 'cmd.md'), path.join(repo, '.claude', 'commands', 'cmd.md'));
		assert.deepEqual(custom(), []);
	});

	test('a SKILL.md that is a link out of the roots lists nothing', () => {
		write(path.join(outside, 'SKILL.md'), '---\ndescription: out\n---\n');
		mkdirSync(path.join(repo, '.claude', 'skills', 'sneaky'), { recursive: true });
		symlinkSync(path.join(outside, 'SKILL.md'), path.join(repo, '.claude', 'skills', 'sneaky', 'SKILL.md'));
		assert.deepEqual(custom(), []);
	});

	test('a repo skills folder that is itself a link out of the repo lists nothing', () => {
		skill(outside, 'secret', 'Outside the roots');
		mkdirSync(path.join(repo, '.claude'), { recursive: true });
		symlinkSync(outside, path.join(repo, '.claude', 'skills'));
		assert.deepEqual(custom(), []);
	});

	test('a loop of links ends: nothing hangs and the real entries still list', () => {
		skill(path.join(repo, '.claude', 'skills'), 'fine', 'Fine');
		symlinkSync(path.join(repo, '.claude', 'skills', 'a'), path.join(repo, '.claude', 'skills', 'b'));
		symlinkSync(path.join(repo, '.claude', 'skills', 'b'), path.join(repo, '.claude', 'skills', 'a'));
		mkdirSync(path.join(repo, '.claude', 'commands', 'deep'), { recursive: true });
		symlinkSync(path.join(repo, '.claude', 'commands'), path.join(repo, '.claude', 'commands', 'deep', 'again'));
		write(path.join(repo, '.claude', 'commands', 'deep', 'ok.md'), 'x');
		assert.deepEqual(custom().map((command) => command.name).sort(), ['deep:ok', 'fine']);
	});
});

describe('files and names', () => {
	test('an oversized file lists by name, with the description only when its front matter fits the cap', () => {
		const root = path.join(repo, '.claude', 'commands');
		write(path.join(root, 'big.md'), `---\ndescription: Early\n---\n${'x'.repeat(2_000_000)}`);
		write(path.join(root, 'huge-front.md'), `---\ndescription: ${'y'.repeat(2_000_000)}\n---\n`);
		const found = custom();
		assert.equal(found.find((command) => command.name === 'big')?.description, 'Early');
		assert.equal(found.find((command) => command.name === 'huge-front')?.description, '');
	});

	test('malformed and nested front matter never throws, and a nested key is not a field', () => {
		const root = path.join(repo, '.claude', 'commands');
		write(path.join(root, 'nested.md'), '---\nmeta:\n  description: not mine\n  deeper:\n    description: nor mine\ndescription: "Mine"\n---\n');
		write(path.join(root, 'unclosed.md'), '---\ndescription: never closed\n');
		write(path.join(root, 'binary.md'), '---\ndescription: \u0000\u0007bell\u001b[31m red\n---\n');
		write(path.join(root, 'empty.md'), '');
		write(path.join(root, 'block.md'), '---\ndescription: >\n  folded over\n  two lines\nargument-hint: [a] [b]\n---\n');
		const byName = Object.fromEntries(custom().map((command) => [command.name, command]));
		assert.equal(byName.nested?.description, 'Mine');
		assert.equal(byName.unclosed?.description, '');
		assert.equal(byName.binary?.description, 'bell [31m red');
		assert.equal(byName.empty?.description, '');
		assert.equal(byName.block?.description, 'folded over two lines');
		assert.equal(byName.block?.argumentHint, '[a] [b]');
	});

	test('a description is capped', () => {
		write(path.join(repo, '.claude', 'commands', 'long.md'), `---\ndescription: ${'z'.repeat(5000)}\n---\n`);
		assert.equal(custom()[0]?.description.length, 300);
	});

	test('odd names are skipped: spaces, a leading dot, control characters, a front matter name that is a path', () => {
		const root = path.join(repo, '.claude', 'commands');
		for (const bad of ['has space.md', '.hidden.md', 'new\nline.md', '-lead.md', `${'a'.repeat(80)}.md`]) write(path.join(root, bad), 'x');
		write(path.join(repo, '.claude', 'skills', 'pathy', 'SKILL.md'), '---\nname: ../../etc/passwd\ndescription: d\n---\n');
		write(path.join(repo, '.claude', 'skills', 'bad name', 'SKILL.md'), '---\ndescription: d\n---\n');
		assert.deepEqual(custom().map((command) => command.name), ['pathy']);
	});

	test('a skill takes its valid front matter name, else its folder name; files that are not markdown are ignored', () => {
		write(path.join(repo, '.claude', 'skills', 'folder', 'SKILL.md'), '---\nname: shown\ndescription: d\n---\n');
		write(path.join(repo, '.claude', 'commands', 'notes.txt'), 'x');
		assert.deepEqual(custom().map((command) => command.name), ['shown']);
	});

	test('nested command folders are namespaced with a colon, and a user command and a repo command of one name list once, the repo first', () => {
		write(path.join(repo, '.claude', 'commands', 'git', 'sync.md'), '---\ndescription: repo sync\n---\n');
		write(path.join(claude, 'commands', 'git', 'sync.md'), '---\ndescription: user sync\n---\n');
		write(path.join(claude, 'commands', 'mine.md'), '---\ndescription: mine\n---\n');
		const found = custom();
		assert.deepEqual(found.map((command) => [command.name, command.source, command.origin]), [['git:sync', 'repo', 'command'], ['mine', 'user', 'command']]);
	});
});

describe('plugins', () => {
	const install = (plugin: string, entries: unknown) => write(path.join(claude, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { [plugin]: entries } }));
	const pluginDir = (name: string) => {
		const dir = path.join(claude, 'plugins', 'cache', name);
		skill(path.join(dir, 'skills'), 'lint', 'Lints');
		write(path.join(dir, 'commands', 'go.md'), '---\ndescription: Go\n---\n');
		return dir;
	};

	test('a plugin enabled in the user settings lists its skills and commands under its name', () => {
		const dir = pluginDir('tools');
		install('tools@market', [{ scope: 'user', installPath: dir, version: '1' }]);
		write(path.join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'tools@market': true } }));
		assert.deepEqual(custom().map((command) => [command.name, command.source, command.plugin]).sort(), [['tools:go', 'plugin', 'tools'], ['tools:lint', 'plugin', 'tools']]);
	});

	test('an installed plugin that is not enabled, or disabled by a later scope, lists nothing', () => {
		const dir = pluginDir('tools');
		install('tools@market', [{ scope: 'user', installPath: dir, version: '1' }]);
		assert.deepEqual(custom(), [], 'installed only');
		write(path.join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'tools@market': true } }));
		write(path.join(repo, '.claude', 'settings.local.json'), JSON.stringify({ enabledPlugins: { 'tools@market': false } }));
		assert.deepEqual(custom(), [], 'local setting wins');
		write(path.join(repo, '.claude', 'settings.local.json'), '{not json');
		assert.equal(custom().length, 2, 'a broken file counts as no setting');
	});

	test('the project settings enable a plugin', () => {
		const dir = pluginDir('tools');
		install('tools@market', [{ scope: 'project', installPath: dir, version: '1', projectPath: repo }]);
		write(path.join(repo, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'tools@market': true } }));
		assert.equal(custom().length, 2);
	});

	test('a plugin whose install path is outside the config folder, or whose name is odd, lists nothing', () => {
		pluginDir('tools');
		skill(path.join(outside, 'skills'), 'lint', 'Lints');
		install('tools@market', [{ scope: 'user', installPath: outside, version: '1' }]);
		write(path.join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'tools@market': true, '../evil@market': true } }));
		assert.deepEqual(custom(), []);
		install('../evil@market', [{ scope: 'user', installPath: path.join(claude, 'plugins', 'cache', 'tools'), version: '1' }]);
		assert.deepEqual(custom(), []);
	});

	test('a plugin whose folder is a link out of the config folder lists nothing; malformed installed_plugins.json is no plugins', () => {
		skill(path.join(outside, 'skills'), 'lint', 'Lints');
		mkdirSync(path.join(claude, 'plugins', 'cache'), { recursive: true });
		symlinkSync(outside, path.join(claude, 'plugins', 'cache', 'linked'));
		install('linked@market', [{ scope: 'user', installPath: path.join(claude, 'plugins', 'cache', 'linked'), version: '1' }]);
		write(path.join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'linked@market': true } }));
		assert.deepEqual(custom(), []);
		for (const text of ['not json', '[]', '{"plugins": 5}', '{"plugins": {"linked@market": "x"}}']) {
			write(path.join(claude, 'plugins', 'installed_plugins.json'), text);
			assert.deepEqual(custom(), [], text);
		}
	});
});

describe('the built-in list', () => {
	test('is always there, each with a kind, and the terminal-only ones are the ones a chat session refuses', () => {
		const builtIn = listed().commands.filter((command) => command.source === 'built-in');
		assert.deepEqual(builtIn.map((command) => command.name), BUILT_IN_COMMANDS.map((command) => command.name));
		assert.equal(builtIn.find((command) => command.name === 'clear')?.kind, 'session');
		assert.equal(builtIn.find((command) => command.name === 'resume')?.kind, 'session');
		assert.equal(builtIn.find((command) => command.name === 'model')?.kind, 'menu');
		assert.equal(builtIn.find((command) => command.name === 'compact')?.kind, 'runs');
		assert.deepEqual(builtIn.filter((command) => command.terminalOnly).map((command) => command.name), [...TERMINAL_ONLY_COMMANDS]);
	});

	test('a skill or command named like a built-in does not replace it', () => {
		write(path.join(repo, '.claude', 'commands', 'clear.md'), '---\ndescription: mine\n---\n');
		assert.equal(listed().commands.filter((command) => command.name === 'clear').length, 1);
		assert.equal(listed().commands.find((command) => command.name === 'clear')?.source, 'built-in');
	});

	test('skills and commands are plain: they run', () => {
		skill(path.join(claude, 'skills'), 'mine', 'd');
		assert.equal(custom()[0]?.kind, 'runs');
	});
});

describe('parseFrontMatter', () => {
	test('reads the three fields, a CRLF file and a byte order mark', () => {
		assert.deepEqual(parseFrontMatter('﻿---\r\nname: x\r\ndescription: \'It\'\'s\'\r\nargument-hint: <a>\r\n---\r\nbody'), { name: 'x', description: "It''s", argumentHint: '<a>' });
	});
});
