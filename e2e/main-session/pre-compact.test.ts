// The PreCompact hook (apps/hooks/pre-compact.ts) run as a process: a registered main session's compaction writes one resume doc to its
// project's Docs, with the note it kept through `remind.ts --note`; SessionStart after the compaction names that doc; any other session writes
// nothing. No network and no claude: the hook only reads the data folder and the registry.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { HOOK_SPECS } from '@agent-planner/core/integrations/repo-settings.ts';
import { projectDocsDir } from '@agent-planner/core/storage/doc-store.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-pre-compact-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = '22222222-aaaa-bbbb-cccc-000000000002';
const STRANGER = '44444444-aaaa-bbbb-cccc-000000000004';
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };

function world(name: string) {
	const base = mkdtempSync(path.join(tmp, `${name}-`));
	const hooks = path.join(base, '.runtime');
	createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
	const project = projectDir(base, 'apd');
	writeFileSync(path.join(project, 'state.json'), JSON.stringify({ tasks: [{ id: 'apd-merge', title: 'Merge the follow-up', status: 'running', note: 'waiting on the restart card' }] }));
	mkdirSync(projectDocsDir(base, 'apd'), { recursive: true });
	writeTestRegistry(hooks, { plans: {}, projects: { apd: { sessionId: MAIN, terminal: null } }, workers: [] });
	// DASHBOARD_HEADLESS_SESSION keeps SessionStart from starting a server; it changes nothing else these hooks print here.
	const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: path.join(base, 'transcripts'), AGENT_PLANNER_PROJECT: base, DASHBOARD_REPO_ROOT: base, CLAUDE_CODE_SESSION_ID: '', DASHBOARD_HEADLESS_SESSION: '1' };
	const run = (script: string, args: string[], input: Record<string, unknown> | null, extraEnv: Record<string, string> = {}) =>
		spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', script), ...args], { input: input ? JSON.stringify(input) : '', encoding: 'utf8', env: { ...env, ...extraEnv } });
	const resumeDocs = () => readdirSync(projectDocsDir(base, 'apd')).filter((file) => file.includes('-resume-auto-'));
	return { base, run, resumeDocs };
}

describe('pre-compact.ts', () => {
	test('is installed like the other hooks', () => {
		assert.ok(HOOK_SPECS.some((spec) => spec.event === 'PreCompact' && spec.script === 'pre-compact.ts'));
	});

	test("a registered main session's compaction saves one resume doc with its note, and SessionStart after it names the doc", () => {
		const { run, resumeDocs, base } = world('main');
		const note = run('remind.ts', ['--note', 'I promised the user to merge apd-merge after the restart'], null, { CLAUDE_CODE_SESSION_ID: MAIN });
		assert.equal(note.status, 0, note.stderr);
		const compact = run('pre-compact.ts', [], { session_id: MAIN, hook_event_name: 'PreCompact', trigger: 'auto', custom_instructions: '' });
		assert.equal(compact.status, 0, compact.stderr);
		const [doc] = resumeDocs();
		assert.ok(doc, 'one resume doc');
		assert.equal(resumeDocs().length, 1);
		const text = readFileSync(path.join(projectDocsDir(base, 'apd'), doc), 'utf8');
		assert.match(text, /I promised the user to merge apd-merge after the restart/);
		assert.match(text, /apd-merge.*waiting on the restart card/);
		const start = run('session-start.ts', [], { session_id: MAIN, source: 'compact' });
		assert.equal(start.status, 0, start.stderr);
		assert.match(start.stdout, new RegExp(`\\[dashboard\\] Before the compaction the PreCompact hook saved a resume doc: ${doc.replace(/\.md$/, '')} `));
	});

	test('a session that is not a main session writes nothing, and its note is refused', () => {
		const { run, resumeDocs } = world('stranger');
		const compact = run('pre-compact.ts', [], { session_id: STRANGER, trigger: 'manual' });
		assert.equal(compact.status, 0);
		assert.deepEqual(resumeDocs(), []);
		const note = run('remind.ts', ['--note', 'x'], null, { CLAUDE_CODE_SESSION_ID: STRANGER });
		assert.equal(note.status, 1);
		assert.match(note.stderr, /only a registered main session keeps a resume note/);
	});

	test("the main session's reminder tells it to keep a promise said only in chat with --note", () => {
		const { run, base } = world('reminder');
		createPlan(base, { id: 'alpha', title: 'Alpha' });
		addPlans(base, 'apd', ['alpha'], CALLER);
		mkdirSync(path.join(base, 'transcripts', 'p1'), { recursive: true });
		writeFileSync(path.join(base, 'transcripts', 'p1', `${MAIN}.jsonl`), '{}');
		const reminder = run('remind.ts', [], { session_id: MAIN, prompt: 'merge it when the peer reports' });
		assert.equal(reminder.status, 0, reminder.stderr);
		assert.match(reminder.stdout, /- a promise to the user or the next step, said only in chat -> keep it with `bun "[^"]+remind\.ts" --note "<open promises, the next step>"`/);
	});

	test('a fresh start (source startup) does not name the resume doc', () => {
		const { run } = world('startup');
		run('pre-compact.ts', [], { session_id: MAIN, trigger: 'auto' });
		assert.doesNotMatch(run('session-start.ts', [], { session_id: MAIN, source: 'startup' }).stdout, /resume doc/);
	});
});
