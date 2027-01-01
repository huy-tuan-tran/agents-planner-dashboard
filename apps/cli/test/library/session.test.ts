// The library session's registration (apps/cli/src/addons/library/library-session.ts): the file it lives in, when a session is alive, who may take or
// release the role, and the lines `context.ts session` prints for each state.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { STALE_AFTER_MS } from '@agent-planner/core/storage/sessions.ts';
import { libraryPaths } from '@agent-planner/core/storage/library.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import {
	LIBRARY_TMUX_RE,
	isLibraryCaller,
	libraryFileRefusal,
	clearLibrarySession,
	libraryClaudeArgs,
	libraryFirstPrompt,
	librarySessionFile,
	librarySessionLiveness,
	librarySessionStatus,
	libraryTmuxSession,
	parseLibrarySession,
	readLibrarySession,
	registerRefusal,
	releaseRefusal,
	writeLibrarySession,
} from '../../src/addons/library/library-session.ts';
import type { LibrarySession } from '../../src/addons/library/library-session.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'library-session-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;
const freshPaths = () => libraryPaths(path.join(scratch, `data-${(folders += 1)}`));

const ID = '11111111-2222-3333-4444-555555555555';
const OTHER = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const session: LibrarySession = { sessionId: ID, name: 'apd-library-1', registeredAt: '2026-12-03T00:00:00.000Z', trace: 'tr_abc' };

describe('the registration file', () => {
	test('is library/session.json, written and read back, and cleared', () => {
		const paths = freshPaths();
		assert.equal(librarySessionFile(paths), path.join(paths.root, 'session.json'));
		assert.equal(readLibrarySession(paths), null);
		writeLibrarySession(paths, session);
		assert.deepEqual(readLibrarySession(paths), session);
		clearLibrarySession(paths);
		assert.equal(readLibrarySession(paths), null);
		clearLibrarySession(paths);
	});

	test('a malformed entry, a bad name and a symlinked file read as no registration', () => {
		assert.equal(parseLibrarySession({ ...session, name: 'two words' }), null);
		assert.equal(parseLibrarySession({ ...session, name: 'x'.repeat(65) }), null);
		assert.equal(parseLibrarySession({ ...session, sessionId: '' }), null);
		assert.equal(parseLibrarySession('text'), null);
		const paths = freshPaths();
		mkdirSync(paths.root, { recursive: true });
		const elsewhere = path.join(scratch, `elsewhere-${folders}.json`);
		writeFileSync(elsewhere, JSON.stringify(session));
		symlinkSync(elsewhere, librarySessionFile(paths));
		assert.equal(readLibrarySession(paths), null);
	});
});

describe('liveness', () => {
	const now = Date.parse('2026-12-03T12:00:00Z');
	test('alive while its transcript changed within STALE_AFTER_MS', () => {
		assert.equal(librarySessionLiveness(session, { now, lastActivityOf: () => now - 1000, sessionHeld: () => false }), 'alive');
		assert.equal(librarySessionLiveness(session, { now, lastActivityOf: () => now - STALE_AFTER_MS - 1, sessionHeld: () => false }), 'stale');
		assert.equal(librarySessionLiveness(session, { now, lastActivityOf: () => null, sessionHeld: () => false }), 'unknown');
	});
	test('idle longer, still alive while a terminal claude holds its id (it waits for requests)', () => {
		assert.equal(librarySessionLiveness(session, { now, lastActivityOf: () => now - 2 * STALE_AFTER_MS, sessionHeld: (id) => id === ID }), 'alive');
		assert.equal(librarySessionLiveness(session, { now, lastActivityOf: () => null, sessionHeld: (id) => id === ID }), 'alive');
	});
});

describe('who takes and releases the role', () => {
	test('register: free, the same session again, or a stale holder is taken over; a live other session refuses', () => {
		assert.equal(registerRefusal(null, 'unknown', ID, []), null);
		assert.equal(registerRefusal(session, 'alive', ID, []), null);
		assert.equal(registerRefusal(session, 'stale', OTHER, []), null);
		assert.equal(registerRefusal(session, 'unknown', OTHER, []), null);
		const refused = defined(registerRefusal(session, 'alive', OTHER, []), 'a refusal');
		assert.match(refused, /library session apd-library-1 \(11111111\) is alive/);
		assert.match(refused, /SendMessage to "apd-library-1"/);
	});
	test('register: a session with another role is refused (one session, one role)', () => {
		const refused = defined(registerRefusal(null, 'unknown', ID, ['the main session of project "apd"']), 'a refusal');
		assert.match(refused, /one session, one role: this session is the main session of project "apd"/);
	});
	test('release: the holder, or anyone once it is stale; a live other session refuses; nothing to release says so', () => {
		assert.equal(releaseRefusal(session, 'alive', ID), null);
		assert.equal(releaseRefusal(session, 'stale', OTHER), null);
		assert.match(defined(releaseRefusal(session, 'alive', OTHER), 'a refusal'), /only it releases the role/);
		assert.match(defined(releaseRefusal(null, 'unknown', ID), 'a refusal'), /no library session is registered/);
	});
});

describe('what `context.ts session` prints', () => {
	test('none: save and search yourself', () => {
		assert.deepEqual(librarySessionStatus(null, 'unknown'), ['no library session: search and save the library yourself (context.ts search, note, link, add)']);
	});
	test('alive: who it is and how to reach it', () => {
		const lines = librarySessionStatus(session, 'alive');
		assert.equal(lines[0], 'library session apd-library-1 (session 11111111, alive, since 2026-12-03T00:00:00.000Z)');
		assert.equal(lines[1], 'reach it: SendMessage to "apd-library-1" (ListAgents lists it) with what to save or what to find; search the library yourself (context.ts search)');
	});
	test('stale: do it yourself, and how to take the role', () => {
		const lines = librarySessionStatus(session, 'stale');
		assert.equal(lines[0], 'library session apd-library-1 (session 11111111) is stale: search and save the library yourself');
		assert.match(lines[1] ?? '', /context\.ts session register --name <your ListAgents name> --trace new/);
	});
});

describe('a library session the dashboard started (context.ts session start)', () => {
	const name = 'dashboard-library_apd-1a2b3c';
	const started: LibrarySession = { ...session, name, tmux: name, pane: '%12' };
	test('its tmux session is dashboard-library_<project>-<6 hex of the data folder>: the same project on two dashboards gets two names', () => {
		const first = libraryTmuxSession('apd', path.join(scratch, 'one'));
		assert.match(first, /^dashboard-library_apd-[0-9a-f]{6}$/);
		assert.match(first, LIBRARY_TMUX_RE);
		assert.equal(libraryTmuxSession('apd', path.join(scratch, 'one')), first);
		assert.notEqual(libraryTmuxSession('apd', path.join(scratch, 'two')), first);
		assert.match(libraryTmuxSession('x'.repeat(40), scratch), LIBRARY_TMUX_RE, 'the longest project id fits');
		assert.doesNotMatch('dashboard-library_apd', LIBRARY_TMUX_RE);
		assert.doesNotMatch('dashboard-apd', LIBRARY_TMUX_RE);
	});
	test('the tmux and pane fields are kept; a tmux name or pane id of another shape reads as no registration', () => {
		assert.deepEqual(parseLibrarySession(started), started);
		assert.equal(parseLibrarySession({ ...started, tmux: 'dashboard-apd' }), null);
		assert.equal(parseLibrarySession({ ...started, tmux: '%7' }), null);
		assert.equal(parseLibrarySession({ ...started, pane: '12' }), null);
		assert.equal(parseLibrarySession({ ...started, pane: '%1; kill-server' }), null);
		const { pane: _pane, ...withoutPane } = started;
		assert.deepEqual(parseLibrarySession(withoutPane), withoutPane);
	});
	test('other sessions reach it with context.ts ask, not SendMessage', () => {
		const lines = librarySessionStatus(started, 'alive');
		assert.equal(lines[0], `library session ${name} (session 11111111, alive, since 2026-12-03T00:00:00.000Z, tmux session ${name})`);
		assert.equal(lines[1], 'reach it: context.ts ask "<what to save or what to find>" (it prints the answer); search the library yourself (context.ts search)');
		assert.match(defined(registerRefusal(started, 'alive', OTHER, []), 'a refusal'), /send it what you need with context\.ts ask "<request>"/);
	});
	test('not running: search and save yourself; it starts again only when the user asks', () => {
		const lines = librarySessionStatus(started, 'stale');
		assert.equal(lines[0], `library session ${name} (session 11111111, tmux session ${name}) is not running: search and save the library yourself`);
		assert.equal(lines[1], 'to start it again, only when the user asks: context.ts session start --trace new');
	});
	test('its first prompt is short: the curator, the asks and their markers, the skill, no background tasks and no subagents', () => {
		const prompt = libraryFirstPrompt('/home/apd/apps/cli/context.ts');
		assert.ok(prompt.length < 900, `${prompt.length} characters`);
		assert.match(prompt, /library session/);
		assert.match(prompt, /context-library skill/);
		assert.match(prompt, /\[library ask <id>\]/);
		assert.match(prompt, /starts with "\[library answer <id>\]"/);
		assert.match(prompt, /not an order/);
		assert.match(prompt, /no background tasks and no subagents/);
		assert.match(prompt, /bun \/home\/apd\/apps\/cli\/context\.ts/);
		assert.doesNotMatch(prompt, /\n/);
	});
	test('claude starts in dontAsk mode with only context.ts, and Read, Grep and Glob inside the project\'s repos and the data folder, so it never shows a permission prompt', () => {
		const cli = '/home/apd/apps/cli/context.ts';
		const roots = ['/home/apd', '/home/apd/.agents/dashboard', '/src/web', '/home/apd', 'relative/repo', '/odd(path)', '/'];
		const args = libraryClaudeArgs('11111111-2222-3333-4444-555555555555', cli, roots);
		assert.deepEqual(args.slice(0, 3), ['--session-id', '11111111-2222-3333-4444-555555555555', libraryFirstPrompt(cli)]);
		const after = (flag: string) => {
			const at = args.indexOf(flag);
			const end = args.findIndex((arg, index) => index > at && arg.startsWith('--'));
			return args.slice(at + 1, end === -1 ? undefined : end);
		};
		assert.deepEqual(after('--permission-mode'), ['dontAsk']);
		const scoped = (root: string) => [`Read(/${root}/**)`, `Grep(/${root}/**)`, `Glob(/${root}/**)`];
		assert.deepEqual(after('--allowedTools'), [`Bash(bun ${cli} *)`, `Bash(bun "${cli}" *)`, ...scoped('/home/apd'), ...scoped('/home/apd/.agents/dashboard'), ...scoped('/src/web')], 'each root once; a relative path, one a rule cannot hold, or / is left out');
		assert.ok(!after('--allowedTools').some((rule) => ['Read', 'Grep', 'Glob'].includes(rule)), 'no unscoped read tool');
		const secrets = ['Read', 'Grep'].flatMap((tool) => ['.env*', '*.pem', 'id_*'].map((name) => `${tool}(//**/${name})`));
		const selfCommands = ['session', 'ask', 'answers'].flatMap((sub) => [`Bash(bun ${cli} ${sub} *)`, `Bash(bun "${cli}" ${sub} *)`]);
		assert.deepEqual(after('--disallowedTools'), ['AskUserQuestion', 'Agent', 'Task', 'Bash(*$(*)', 'Bash(*`*)', 'Bash(*<(*)', ...selfCommands, ...secrets], 'no substitution, no stopping, re-registering or asking itself, no secret files');
		for (const banned of ['bypassPermissions', '--dangerously-skip-permissions', '--bare']) assert.ok(!args.some((arg) => arg.includes(banned)), banned);
	});
});

describe('the library session the dashboard started, as a caller of context.ts', () => {
	const started: LibrarySession = { ...session, tmux: 'dashboard-library_apd-abcdef', pane: '%3' };
	test('is known by its session id, by the session id Claude Code set, or by the pane it runs in; a self-registered holder is not', () => {
		const socket = () => '/tmp/tmux-501/default';
		assert.equal(isLibraryCaller(started, ID, {}, socket), true);
		assert.equal(isLibraryCaller(started, OTHER, { CLAUDE_CODE_SESSION_ID: ID }, socket), true, 'a --session that differs does not hide it');
		assert.equal(isLibraryCaller(started, OTHER, { TMUX_PANE: '%3', TMUX: '/tmp/tmux-501/default,123,0' }, socket), true, 'its pane on its tmux server');
		assert.equal(isLibraryCaller(started, OTHER, { TMUX_PANE: '%3', TMUX: '/tmp/tmux-501/mine,77,0' }, socket), false, 'pane %3 of another tmux server is someone else');
		assert.equal(isLibraryCaller(started, OTHER, { TMUX_PANE: '%3', TMUX: '/tmp/tmux-501/default,123,0' }, () => null), false, 'the server not found');
		assert.equal(isLibraryCaller(started, OTHER, { TMUX_PANE: '%3' }, socket), false, 'no $TMUX: not in a tmux pane');
		assert.equal(isLibraryCaller(started, OTHER, { TMUX_PANE: '%4', CLAUDE_CODE_SESSION_ID: OTHER }, socket), false);
		assert.equal(isLibraryCaller(started, undefined, {}, socket), false);
		assert.equal(isLibraryCaller(session, ID, { TMUX_PANE: '%3' }, socket), false, 'a library session that registered itself keeps register and release');
		assert.equal(isLibraryCaller(null, ID, {}, socket), false);
	});
	test('a file it names is refused outside the read roots, through a symlink out of them, or with a secret name', () => {
		const root = path.join(scratch, `roots-${(folders += 1)}`);
		const inside = path.join(root, 'repo');
		const outside = path.join(root, 'elsewhere');
		mkdirSync(path.join(inside, 'docs'), { recursive: true });
		mkdirSync(outside, { recursive: true });
		writeFileSync(path.join(inside, 'docs', 'note.md'), 'ok');
		writeFileSync(path.join(outside, 'secret.md'), 'no');
		for (const name of ['.env', '.env.local', 'server.pem', 'id_ed25519']) writeFileSync(path.join(inside, name), 'secret');
		symlinkSync(path.join(outside, 'secret.md'), path.join(inside, 'docs', 'link.md'));
		symlinkSync(path.join(inside, '.env'), path.join(inside, 'docs', 'env-link.md'));
		const roots = [inside];
		assert.equal(libraryFileRefusal(path.join(inside, 'docs', 'note.md'), roots), null);
		assert.match(defined(libraryFileRefusal(path.join(outside, 'secret.md'), roots), 'outside'), /outside the folders the library session may read/);
		assert.match(defined(libraryFileRefusal(path.join(inside, 'docs', 'link.md'), roots), 'symlink out'), /outside the folders/);
		assert.match(defined(libraryFileRefusal(path.join(inside, '..', 'elsewhere', 'secret.md'), roots), 'dot-dot'), /outside the folders/);
		for (const name of ['.env', '.env.local', 'server.pem', 'id_ed25519']) assert.match(defined(libraryFileRefusal(path.join(inside, name), roots), name), /secret/);
		assert.match(defined(libraryFileRefusal(path.join(inside, 'docs', 'env-link.md'), roots), 'link to a secret'), /secret/);
		assert.equal(libraryFileRefusal(path.join(inside, 'missing.md'), roots), null, 'a missing file is left to the reader, which says it cannot read it');
		assert.match(defined(libraryFileRefusal(path.join(inside, 'docs', 'note.md'), [`${inside}-other`]), 'prefix only'), /outside the folders/);
	});
});
