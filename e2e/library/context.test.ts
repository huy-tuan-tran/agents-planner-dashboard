// context.ts end to end, the write path: note, link and add store and index; the checks (ids, secrets, duplicates, URLs); overlap and
// its three answers (by title: DASHBOARD_EMBEDDER is off here); edit, contexts, remove/restore, supersede, --from-doc and refresh,
// reindex. Search and overlap by meaning are in search.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { libraryPaths, readContexts, readLibraryItem, writeNewLibraryItem } from '@agent-planner/core/storage/library.ts';
import { keywordSearch, openLibraryIndex } from '@agent-planner/core/storage/library-index.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const scratch = mkdtempSync(path.join(tmpdir(), 'library-context-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const SESSION = 'library-session';
let folders = 0;

/** A fresh data folder (with plan alpha) and the CLI bound to it. */
function freshLibrary() {
	const base = path.join(scratch, `data-${(folders += 1)}`);
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	const run = (...args: string[]) => spawnSync(process.execPath, [path.join(repoRoot, 'apps', 'cli', 'context.ts'), ...args], { encoding: 'utf8', env: { ...process.env, AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: SESSION, DASHBOARD_LIBRARY_WORKER: 'off' } });
	const ok = (...args: string[]) => {
		const result = run(...args);
		assert.equal(result.status, 0, `${args.join(' ')}\n${result.stderr}`);
		return result.stdout;
	};
	const savedId = (stdout: string) => captured(/^(?:saved|updated|edited) (\S+)/m, stdout);
	const paths = libraryPaths(base);
	const files = (dir = paths.items) => (existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.md')).sort() : []);
	return { base, run, ok, savedId, paths, files };
}

describe('saving', () => {
	test('note, link and add store a file, index it at once, and trace it with the session and trace', () => {
		const { base, ok, savedId, paths } = freshLibrary();
		const note = savedId(ok('note', 'Retries use exponential backoff.', '--title', 'Retry policy', '--summary', 'How jobs retry', '--tags', 'infra,jobs', '--trace', 'new'));
		const link = savedId(ok('link', 'https://example.com/guide', '--title', 'Example guide', '--description', 'The vendor guide', '--trace', 'new'));
		const docFile = path.join(base, 'guide.md');
		writeFileSync(docFile, '# Setup\n\nInstall with brew.\n\n# Use\n\nRun it daily.');
		const doc = savedId(ok('add', docFile, '--title', 'Tool handbook', '--trace', 'new'));

		const saved = defined(readLibraryItem(paths, note), 'the note');
		assert.deepEqual([saved.kind, saved.title, saved.summary, saved.tags, saved.session], ['note', 'Retry policy', 'How jobs retry', ['infra', 'jobs'], SESSION]);
		assert.match(saved.trace, /^tr_/);
		assert.equal(readLibraryItem(paths, link)?.url, 'https://example.com/guide');

		const db = openLibraryIndex(paths);
		const chunks = (item: string) => db.query<{ n: number }, [string]>('SELECT count(*) AS n FROM chunks WHERE item = ?').get(item)?.n;
		assert.deepEqual([chunks(note), chunks(link), chunks(doc)], [2, 1, 2], 'a note and a doc have a summary chunk, a link is one chunk');
		assert.deepEqual([...new Set(keywordSearch(db, 'brew').map((hit) => hit.item))], [doc], 'its body chunk and its summary chunk (no summary: the body start)');
		db.close();

		const events = readTraceEvents(path.join(base, 'global')).filter((event) => event.action === 'library.add');
		assert.deepEqual(events.map((event) => [event.target, event.session]), [note, link, doc].map((id) => [`library:${id}`, SESSION]));
	});

	test('a change needs a session id and a trace id', () => {
		const { run, files } = freshLibrary();
		assert.match(run('note', 'text', '--title', 'T').stderr, /missing trace id/);
		const noSession = spawnSync(process.execPath, [path.join(repoRoot, 'apps', 'cli', 'context.ts'), 'note', 'text', '--title', 'T', '--trace', 'new'], { encoding: 'utf8', env: { ...process.env, AGENT_PLANNER_DATA: path.join(scratch, 'no-session'), CLAUDE_CODE_SESSION_ID: '', DASHBOARD_LIBRARY_WORKER: 'off' } });
		assert.match(noSession.stderr, /missing session id/);
		assert.deepEqual(files(), []);
	});

	test('secrets, duplicates, a non-http(s) link and a missing title are refused, and nothing is saved', () => {
		const { run, ok, files } = freshLibrary();
		const secret = run('note', 'fine\nghp_abcdefghijklmnopqrstuvwxyz0123456789', '--title', 'Token note', '--trace', 'new');
		assert.equal(secret.status, 1);
		assert.match(secret.stderr, /body line 2: a GitHub token/);
		const secretTag = run('note', 'Clean text.', '--title', 'Tagged note', '--tags', 'ops,glpat-abcdefghij0123456789', '--trace', 'new');
		assert.equal(secretTag.status, 1);
		assert.match(secretTag.stderr, /tags line 1: a GitLab token/);
		ok('note', 'Same words here.', '--title', 'First', '--trace', 'new');
		const duplicate = run('note', 'Same words here.\n', '--title', 'Totally different', '--trace', 'new');
		assert.equal(duplicate.status, 1);
		assert.match(duplicate.stderr, /already item \S+-first/);
		assert.equal(run('link', 'javascript:alert(1)', '--title', 'X', '--description', 'd', '--trace', 'new').status, 2);
		assert.equal(run('note', 'text', '--trace', 'new').status, 2);
		const fetchWithWorkerOff = run('link', 'https://x.dev', '--title', 'X', '--fetch', '--trace', 'new');
		assert.equal(fetchWithWorkerOff.status, 2);
		assert.match(fetchWithWorkerOff.stderr, /--fetch needs the library worker/);
		assert.equal(files().length, 1);
	});
});

describe('overlap: stop and choose', () => {
	test('a note with the same title is refused with the similar items and the three choices; nothing is saved', () => {
		const { run, ok, savedId, files } = freshLibrary();
		const first = savedId(ok('note', 'Backoff doubles each time.', '--title', 'Retry policy', '--trace', 'new'));
		const refused = run('note', 'We now retry five times.', '--title', 'retry Policy', '--trace', 'new');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, new RegExp(`${first}  "Retry policy"  score 1\\.00  edited \\d{4}-\\d\\d-\\d\\d`));
		for (const choice of ['--update <id>', '--supersedes <id>', '--new']) assert.ok(refused.stderr.includes(choice), choice);
		assert.equal(files().length, 1);
	});

	test('a link with the same normalised URL is refused', () => {
		const { run, ok } = freshLibrary();
		ok('link', 'https://Example.com/docs/?utm_source=x#intro', '--title', 'Docs', '--description', 'Vendor docs', '--trace', 'new');
		const refused = run('link', 'https://example.com/docs', '--title', 'Other title', '--description', 'Again', '--trace', 'new');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /looks like existing items/);
	});

	test('--update edits the old item and keeps its history', () => {
		const { ok, savedId, paths, files } = freshLibrary();
		const first = savedId(ok('note', 'Backoff doubles.', '--title', 'Retry policy', '--trace', 'new'));
		const updated = savedId(ok('note', 'Backoff doubles, capped at 30 s.', '--title', 'Retry policy', '--update', first, '--trace', 'new'));
		assert.equal(updated, first);
		assert.equal(readLibraryItem(paths, first)?.body, 'Backoff doubles, capped at 30 s.');
		assert.equal(readdirSync(path.join(paths.items, `${first}.history`)).length, 1);
		assert.equal(files().length, 1);
	});

	test('--supersedes saves the new item and marks the old one; show prints "superseded by"; unsupersede clears it', () => {
		const { ok, savedId, paths } = freshLibrary();
		const old = savedId(ok('note', 'We deploy on Fridays.', '--title', 'Deploy day', '--trace', 'new'));
		const next = savedId(ok('note', 'We deploy on Tuesdays now.', '--title', 'Deploy day', '--supersedes', old, '--trace', 'new'));
		assert.equal(readLibraryItem(paths, old)?.supersededBy, next);
		assert.match(ok('show', old), new RegExp(`superseded by ${next} on \\d{4}-\\d\\d-\\d\\d`));
		assert.match(ok('list'), new RegExp(`${old} .*\\(superseded by ${next}\\)`));
		ok('unsupersede', old, '--trace', 'new');
		assert.equal(readLibraryItem(paths, old)?.supersededBy, '');
		ok('supersede', old, '--by', next, '--trace', 'new');
		assert.equal(readLibraryItem(paths, old)?.supersededBy, next);
	});

	test('--new saves a different angle and links both as related, without touching the old text', () => {
		const { ok, savedId, paths } = freshLibrary();
		const old = savedId(ok('note', 'Retry jobs with backoff.', '--title', 'Retry policy', '--trace', 'new'));
		const angle = savedId(ok('note', 'Why retries hurt the database.', '--title', 'Retry policy', '--new', '--trace', 'new'));
		assert.deepEqual(readLibraryItem(paths, angle)?.related, [old]);
		const before = defined(readLibraryItem(paths, old), 'the old item');
		assert.deepEqual([before.related, before.body], [[angle], 'Retry jobs with backoff.']);
	});

	test('--related links without a refusal; a superseded item is never a candidate', () => {
		const { ok, savedId, paths } = freshLibrary();
		const first = savedId(ok('note', 'One.', '--title', 'Cache rules', '--trace', 'new'));
		const second = savedId(ok('note', 'Two.', '--title', 'Cache rules', '--related', first, '--trace', 'new'));
		assert.deepEqual([readLibraryItem(paths, first)?.related, readLibraryItem(paths, second)?.related], [[second], [first]]);
		const third = savedId(ok('note', 'Three.', '--title', 'Queue rules', '--trace', 'new'));
		ok('supersede', third, '--by', first, '--trace', 'new');
		ok('note', 'Four.', '--title', 'Queue rules', '--trace', 'new');
	});
});

describe('edits and contexts', () => {
	test('add --contexts stores them; an edit to one chunk keeps every other context; a title change drops them all', () => {
		const { base, ok, savedId, paths } = freshLibrary();
		const docFile = path.join(base, 'handbook.md');
		const body = (use: string) => `# Setup\n\n${'Install it with brew and check the version. '.repeat(25)}\n\n# Use\n\n${use}`;
		writeFileSync(docFile, body(`${'Run it every morning before standup. '.repeat(25)}`));
		const contextsFile = path.join(base, 'contexts.json');
		writeFileSync(contextsFile, JSON.stringify({ 0: 'The handbook as a whole.', 1: 'How to install the tool.', 2: 'How to run the tool each day.' }));
		const id = savedId(ok('add', docFile, '--title', 'Tool handbook', '--summary', 'Install and daily use', '--contexts', contextsFile, '--trace', 'new'));
		const db = openLibraryIndex(paths);
		const contexts = () => db.query<{ context: string }, []>('SELECT context FROM chunks ORDER BY ord').all().map((row) => row.context);
		assert.deepEqual(contexts(), ['The handbook as a whole.', 'How to install the tool.', 'How to run the tool each day.']);
		assert.match(ok('list'), new RegExp(`${id}  doc  pending`), 'pending until embedded');

		writeFileSync(docFile, body('Run it every evening instead.'));
		ok('edit', id, '--body-file', docFile, '--trace', 'new');
		db.close();
		const reopened = openLibraryIndex(paths);
		const after = reopened.query<{ context: string }, []>('SELECT context FROM chunks ORDER BY ord').all().map((row) => row.context);
		assert.deepEqual(after.slice(0, 2), ['The handbook as a whole.', 'How to install the tool.']);
		assert.equal(after[2], 'Tool handbook › Use. Install and daily use', 'the changed chunk falls back to the default context');

		ok('edit', id, '--title', 'Tool guide', '--trace', 'new');
		const renamed = reopened.query<{ context: string }, []>('SELECT context FROM chunks ORDER BY ord').all().map((row) => row.context);
		assert.ok(renamed.every((context) => context.startsWith('Tool guide')), renamed.join('\n'));
		assert.equal(Object.keys(readContexts(paths, id)).length, 3, 'the contexts file still holds the old ones until they are rewritten');
		reopened.close();
	});

	test('--contexts are keyed by the item as saved: a title or summary typed with a double space or a line break still gets them', () => {
		const { base, ok, savedId, paths } = freshLibrary();
		const contextsFile = path.join(base, 'contexts.json');
		writeFileSync(contextsFile, JSON.stringify({ 0: 'The watch list as a whole.', 1: 'Which bird to look for.' }));
		const saved = ok('note', 'Remember the heron.', '--title', 'Heron  watch\nlist', '--summary', 'Birds  to\nsee', '--contexts', contextsFile, '--trace', 'new');
		const id = savedId(saved);
		assert.doesNotMatch(saved, /warning/);
		assert.deepEqual([readLibraryItem(paths, id)?.title, readLibraryItem(paths, id)?.summary], ['Heron watch list', 'Birds to see']);
		assert.match(ok('show', id, '--chunk', '0'), /^context: The watch list as a whole\.$/m);
		assert.match(ok('show', id, '--chunk', '1'), /^context: Which bird to look for\.$/m);

		// A chunk id of this item that no chunk has: saved without it, and said so.
		writeFileSync(contextsFile, JSON.stringify({ [`${id}:00000000`]: 'Nowhere.' }));
		const updated = ok('note', 'Remember the heron and the egret.', '--title', 'Heron watch list', '--update', id, '--contexts', contextsFile, '--trace', 'new');
		assert.match(updated, new RegExp(`^warning: --contexts ${id}:00000000 matched no chunk of ${id}, so those contexts are not used \\(see context\\.ts show ${id} --chunk <n>\\)$`, 'm'));
	});

	test('--contexts naming a chunk the item does not have is refused before saving', () => {
		const { base, run, files } = freshLibrary();
		const contextsFile = path.join(base, 'contexts.json');
		writeFileSync(contextsFile, JSON.stringify({ 7: 'nope' }));
		const refused = run('note', 'Short note.', '--title', 'Short', '--contexts', contextsFile, '--trace', 'new');
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /not a chunk of this item/);
		assert.deepEqual(files(), []);
	});
});

describe('the item lifecycle', () => {
	test('remove moves it to the archive and out of the index; restore brings it back; show --chunk prints one chunk', () => {
		const { ok, savedId, paths, files } = freshLibrary();
		const id = savedId(ok('note', 'Remember the flamingo.', '--title', 'Flamingo', '--trace', 'new'));
		assert.match(ok('show', id, '--chunk', '1'), /context: Flamingo\n\nRemember the flamingo\./);
		ok('remove', id, '--trace', 'new');
		assert.deepEqual([files(), files(paths.archive)], [[], [`${id}.md`]]);
		const db = openLibraryIndex(paths);
		assert.deepEqual(keywordSearch(db, 'flamingo'), []);
		assert.match(ok('show', id), /removed: context\.ts restore/);
		ok('restore', id, '--trace', 'new');
		assert.deepEqual(keywordSearch(db, 'flamingo').map((hit) => hit.item), [id, id]);
		db.close();
	});

	test('list, show and show --chunk print stored text without escape sequences or direction overrides', () => {
		const { ok, paths } = freshLibrary();
		const id = '20261119-colored-note';
		// A hand-edited file never went through the CLI: its text can carry anything.
		writeNewLibraryItem(paths, { id, kind: 'note', title: 'Colored \u001b[31mnote\u001b[0m', summary: 'Sum\u001b]0;title\u0007mary', tags: ['ops\u202e'], body: 'Line \u001b[2Jone\n\tTabbed \u2066two\u2069' });
		for (const output of [ok('list'), ok('show', id), ok('show', id, '--chunk', '1'), ok('show', id, '--chunk', '0')]) {
			assert.ok(!/[\u001b\u0007\u202a-\u202e\u2066-\u2069]/.test(output), JSON.stringify(output));
		}
		assert.match(ok('list'), new RegExp(`^${id}  note  pending  \\d{4}-\\d\\d-\\d\\d  Colored \\[31mnote\\[0m  \\[ops\\]$`, 'm'));
		assert.match(ok('show', id), /^Line \[2Jone\n\tTabbed two$/m, 'newlines and tabs stay');
	});

	test('reindex rebuilds the same index from the files', () => {
		const { ok, paths } = freshLibrary();
		ok('note', 'Alpha text.', '--title', 'Alpha note', '--trace', 'new');
		ok('note', 'Beta text.', '--title', 'Beta note', '--trace', 'new');
		const snapshot = () => {
			const db = openLibraryIndex(paths);
			const rows = db.query('SELECT id, item, ord, heading_path, text, context, tokens FROM chunks ORDER BY id').all();
			db.close();
			return rows;
		};
		const before = snapshot();
		assert.match(ok('reindex'), /reindexed 2 items, 4 chunks/);
		assert.deepEqual(snapshot(), before);
	});

	test('--from-doc copies a plan doc with its version hash; list marks it when the doc changes; refresh copies it again', () => {
		const { base, ok, savedId, paths } = freshLibrary();
		const docs = path.join(base, 'plans', 'alpha', 'docs');
		mkdirSync(docs, { recursive: true });
		const docText = (body: string) => `---\ntitle: Alpha design\nkind: decision\ntarget: plan\ncreated: 2026-11-19T00:00:00Z\n---\n\n${body}\n`;
		writeFileSync(path.join(docs, 'design.md'), docText('We use SQLite.'));
		const id = savedId(ok('add', '--from-doc', 'alpha:design', '--trace', 'new'));
		const item = defined(readLibraryItem(paths, id), 'the copied item');
		assert.deepEqual([item.title, item.body, item.source], ['Alpha design', 'We use SQLite.', 'doc:alpha:design']);
		assert.match(item.sourceHash, /^[0-9a-f]{64}$/);
		assert.doesNotMatch(ok('list'), /source doc changed/);
		writeFileSync(path.join(docs, 'design.md'), docText('We use SQLite with WAL.'));
		assert.match(ok('list'), new RegExp(`${id} .*source doc changed: context\\.ts refresh ${id}`));
		ok('refresh', id, '--trace', 'new');
		assert.equal(readLibraryItem(paths, id)?.body, 'We use SQLite with WAL.');
		assert.doesNotMatch(ok('list'), /source doc changed/);
		assert.match(ok('refresh', id, '--trace', 'new'), /up to date/);
	});

	test('list filters by kind, tag and pending, and prints JSON', () => {
		const { ok } = freshLibrary();
		ok('note', 'N.', '--title', 'A note', '--tags', 'x', '--trace', 'new');
		ok('link', 'https://x.dev', '--title', 'A link', '--description', 'D', '--trace', 'new');
		type Row = { id: string; kind: string; tags: string[]; status: string; body?: string };
		const rows = parseJson<Row[]>(ok('list', '--json'));
		assert.equal(rows.length, 2);
		assert.ok(rows.every((row) => row.body === undefined && row.status === 'pending'));
		assert.deepEqual(parseJson<Row[]>(ok('list', '--json', '--kind', 'link')).map((row) => row.kind), ['link']);
		assert.deepEqual(parseJson<Row[]>(ok('list', '--json', '--tag', 'x')).map((row) => row.tags), [['x']]);
		assert.equal(parseJson<Row[]>(ok('list', '--json', '--pending')).length, 2);
	});
});
