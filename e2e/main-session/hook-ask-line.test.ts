// The UserPromptSubmit hook's Brainstorm line (apps/hooks/remind.ts): it counts the asks that are still open (not marked ready to task) and have no answer, and an
// answered or ready ask needs nothing from the main session (specs/core/data-and-inbox.md, "Brainstorm").
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-hook-ask-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const SESSION = 'abcdef12-1111-2222-3333-444444444444';
const base = path.join(tmp, 'base');
const hooks = path.join(tmp, 'hooks');
const projects = path.join(tmp, 'proj');
const root = createPlan(base, { id: 'alpha', title: 'Alpha' });
mkdirSync(hooks, { recursive: true });
mkdirSync(path.join(projects, 'p1'), { recursive: true });
writeFileSync(path.join(projects, 'p1', `${SESSION}.jsonl`), '{}\n');
writeTestRegistry(hooks, { plans: { alpha: { sessionId: SESSION, terminal: 'term_9f97160c-c7ee-45b4-a12c-b7c105296922' } }, workers: [] });
const store = createPendingStore({ root, useDb: false });
const remind = () => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'remind.ts')], { input: JSON.stringify({ session_id: SESSION, prompt: 'hi' }), encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: base, CLAUDE_PROJECTS_DIR: projects, CLAUDE_CODE_SESSION_ID: SESSION } }).stdout;
const addAsk = (title: string) => store.addItem({ kind: 'ask', title, body: 'q', trace: `tr_${title.toLowerCase().replace(/\W/g, '').padEnd(8, 'x').slice(0, 8)}`, session: 's' });

test('the line counts open asks with no answer; an answered ask and a ready ask are not counted', () => {
	assert.doesNotMatch(remind(), /ask-only question/);
	const open = addAsk('Open one');
	assert.match(remind(), /1 ask-only question\(s\) waiting in Brainstorm with no answer/);
	const answered = addAsk('Answered one');
	assert.ok(store.appendAskAnswer(answered, '## Answer 1 (2026-12-09T10:00:00.000Z, session abcdef12)\n\nDone.').ok);
	assert.match(remind(), /1 ask-only question\(s\)/, 'an answered ask is not counted');
	assert.ok(store.setAskStatus(open, { status: 'ready', by: 'user' }).ok);
	const line = remind();
	assert.doesNotMatch(line, /ask-only question/, 'a ready ask is not counted either');
	assert.ok(store.setAskStatus(open, { status: 'open', by: 'user' }).ok);
	assert.match(remind(), /1 ask-only question\(s\)/, 'reopened: counted again');
});
