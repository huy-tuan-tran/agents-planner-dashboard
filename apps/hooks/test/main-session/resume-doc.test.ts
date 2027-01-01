// The resume doc the PreCompact hook saves for a main session (apps/hooks/src/resume-doc.ts): built from the board, the registry, the decision
// docs and the session's own note; at most RESUME_DOCS_KEPT per owner (older ones archived); the line SessionStart prints after a compaction.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { buildDoc } from '@agent-planner/core/storage/docs-core.ts';
import { projectDocsDir } from '@agent-planner/core/storage/doc-store.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import type { SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { readResumeNote, writeResumeNote } from '@agent-planner/core/storage/resume-note.ts';
import { RESUME_DOCS_KEPT, newestResumeDoc, resumeDocLine, writeResumeDoc } from '../../src/resume-doc.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-resume-doc-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = '22222222-aaaa-bbbb-cccc-000000000002';
const STRANGER = '44444444-aaaa-bbbb-cccc-000000000004';
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const PEER_KEY = 'a'.repeat(32);
const item = (title: string) => `---\nkind: question\ntitle: ${title}\n---\nbody`;

/** Project apd with plan alpha: a running and a waiting task on the project, a card in pending and one in pickup, two decision docs, one peer. */
function world(name: string) {
	const base = mkdtempSync(path.join(tmp, `${name}-`));
	const stateDir = path.join(base, '.runtime');
	mkdirSync(stateDir, { recursive: true });
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
	addPlans(base, 'apd', ['alpha'], CALLER);
	const project = projectDir(base, 'apd');
	const tasks = [
		{ id: 'apd-merge', title: 'Merge the follow-up', status: 'running', note: 'merged 3ab3773, waiting on the restart card', agent: 'peer' },
		{ id: 'imp-19', title: 'Cleanup steps', status: 'waiting-user', note: 'question 20261202-question-cleanup' },
		{ id: 'apd-old', title: 'Old work', status: 'done', note: 'finished' },
	];
	writeFileSync(path.join(project, 'plan.json'), JSON.stringify({ tasks: tasks.map(({ id, title, status }) => ({ id, title, status })) }));
	writeFileSync(path.join(project, 'state.json'), JSON.stringify({ tasks }));
	for (const folder of ['pending', 'pickup']) mkdirSync(path.join(project, folder), { recursive: true });
	writeFileSync(path.join(project, 'pending', '20261202-question-restart-force.md'), item('Restart with --force?'));
	writeFileSync(path.join(extraPlanDir(base, 'alpha'), 'pickup', '20261202-review-alpha-look.md'), item('Look at alpha'));
	const docs = projectDocsDir(base, 'apd');
	mkdirSync(docs, { recursive: true });
	writeFileSync(path.join(docs, '20261201-0501-decision-coordinator.md'), buildDoc({ title: 'Decision: the main session is a coordinator', body: 'x', kind: 'decision', target: 'project' }));
	writeFileSync(path.join(docs, '20261202-0801-decision-autopilot-merges.md'), buildDoc({ title: 'Decision: autopilot merges when checks pass', body: 'x', kind: 'decision', target: 'project' }));
	writeFileSync(path.join(docs, '20261202-0900-report-other.md'), buildDoc({ title: 'A report, not a decision', body: 'x', kind: 'report', target: 'project' }));
	const registry: SessionRegistry = {
		plans: {},
		projects: {
			apd: {
				sessionId: MAIN,
				terminal: null,
				orcaRun: 'run_e257eb3681cf',
				peers: {
					[PEER_KEY]: { key: PEER_KEY, owner: { kind: 'project', id: 'apd' }, role: 'task-peer', plan: 'project:apd', taskPlan: 'project:apd', tasks: ['apd-merge'], dispatchIds: ['ctx_1'], worktree: 'apd-merge-1', mode: 'worktree', openedBy: MAIN, openedAt: '2026-12-02T08:00:00.000Z', trace: 'tr_abcdefgh1' },
				},
			},
		},
		workers: [],
	} as unknown as SessionRegistry;
	return { base, stateDir, registry, docs };
}

const owner = { kind: 'project' as const, id: 'apd' };

describe('writeResumeDoc', () => {
	test('a registered main session gets one resume doc built from the board, the registry, the decision docs and its note', () => {
		const { base, stateDir, registry, docs } = world('full');
		writeResumeNote(stateDir, owner, 'I promised to merge apd-merge once the restart card is answered');
		const written = writeResumeDoc({ base, stateDir, registry, sessionId: MAIN, trigger: 'auto', now: new Date('2026-12-02T09:10:11Z') });
		assert.ok(written, 'a doc was written');
		assert.equal(path.dirname(written.file), docs, 'it lands in the project Docs');
		assert.equal(written.name, '20261202-091011-resume-auto-project-apd.md');
		const text = readFileSync(written.file, 'utf8');
		assert.match(text, /^---\ntitle: Resume checklist: project apd main session, 2026-12-02 09:10 UTC\nkind: report\ntarget: project\n/);
		assert.match(text, /session: 22222222-aaaa-bbbb-cccc-000000000002/);
		assert.match(text, /main session of project "apd" \(Agent planner\)/);
		assert.match(text, /I promised to merge apd-merge once the restart card is answered/, 'the note is kept');
		assert.match(text, /20261202-0801-decision-autopilot-merges: Decision: autopilot merges when checks pass/);
		assert.match(text, /20261201-0501-decision-coordinator: Decision: the main session is a coordinator/);
		assert.ok(text.indexOf('20261202-0801-decision') < text.indexOf('20261201-0501-decision'), 'newest decision first');
		assert.doesNotMatch(text, /A report, not a decision/, 'only decision docs are standing decisions');
		assert.match(text, /`apd-merge`.*Merge the follow-up.*merged 3ab3773, waiting on the restart card/);
		assert.match(text, /`imp-19`.*Cleanup steps.*question 20261202-question-cleanup/);
		assert.doesNotMatch(text, /apd-old/, 'a done task is not listed');
		assert.match(text, /`20261202-question-restart-force`: Restart with --force\?/);
		assert.match(text, /alpha `20261202-review-alpha-look`: Look at alpha/);
		assert.match(text, /`aaaaaaaa` task peer of project:apd apd-merge/);
		assert.match(text, /run_e257eb3681cf/);
	});

	// The board and note readers are shared with the handoff card (core storage/board-facts.ts): the doc's text must not move with them.
	test('the body of the doc is word for word what it was before its readers moved into core', () => {
		const { base, stateDir, registry } = world('golden');
		writeResumeNote(stateDir, owner, 'next: merge apd-merge');
		const written = writeResumeDoc({ base, stateDir, registry, sessionId: MAIN, trigger: 'auto', now: new Date('2026-12-02T09:10:11Z') });
		assert.ok(written);
		const text = readFileSync(written.file, 'utf8');
		const body = text.slice(text.indexOf('## Role')).replace(/`[^`\n]*apps\/(cli|hooks)\/([a-z-]+\.ts)"/g, '`<cli>/$2"').replace(/bun "[^"\n]*\/([a-z-]+\.ts)"/g, 'bun <$1>');
		assert.equal(body, [
			"## Role",
			"",
			"Session `22222222-aaaa-bbbb-cccc-000000000002` is the main session of project \"apd\" (Agent planner). The PreCompact hook saved this before an automatic compaction (2026-12-02T09:10:11.000Z), from the board, the session registry and the decision docs. The board may have moved since: check it before you act.",
			"",
			"## Your own note (open promises, next step)",
			"",
			"next: merge apd-merge",
			"",
			"## Standing decisions",
			"",
			"- 20261202-0801-decision-autopilot-merges: Decision: autopilot merges when checks pass",
			"- 20261201-0501-decision-coordinator: Decision: the main session is a coordinator",
			"",
			"Read one with `<cli>/docs.ts\" --project apd show <doc>`.",
			"",
			"## The board",
			"",
			"Tasks running:",
			"- project apd `apd-merge`: Merge the follow-up (agent peer) - merged 3ab3773, waiting on the restart card",
			"",
			"Tasks waiting on the user:",
			"- project apd `imp-19`: Cleanup steps - question 20261202-question-cleanup",
			"",
			"Cards waiting on the user (Pending review):",
			"- project apd `20261202-question-restart-force`: Restart with --force? (question)",
			"",
			"Items in pickup (act on these first):",
			"- alpha `20261202-review-alpha-look`: Look at alpha (question)",
			"",
			"## Peers in flight",
			"",
			"- `aaaaaaaa` task peer of project:apd apd-merge (worktree apd-merge-1, opened 2026-12-02T08:00:00.000Z)",
			"",
			"Orca run `run_e257eb3681cf`. `<cli>/peers.ts\" status --project apd` is the truth about them, not this list.",
			"",
			"## Next steps",
			"",
			"1. Act on each item in pickup, then carry out your note above.",
			"2. Check each running task and peer against its report before you finish it.",
			"3. Keep your note current with `remind.ts --note`; when the context is nearly full again, tell the user a fresh session can take over from this doc.",
			"",
		].join('\n'));
	});

	test('without a note the doc says how to keep one', () => {
		const { base, stateDir, registry } = world('nonote');
		const written = writeResumeDoc({ base, stateDir, registry, sessionId: MAIN, trigger: 'manual', now: new Date('2026-12-02T09:10:11Z') });
		assert.ok(written);
		assert.match(readFileSync(written.file, 'utf8'), /remind\.ts" --note/);
	});

	test('a session that is not a main session writes nothing', () => {
		const { base, stateDir, registry, docs } = world('stranger');
		const before = readdirSync(docs);
		assert.equal(writeResumeDoc({ base, stateDir, registry, sessionId: STRANGER, trigger: 'auto' }), null);
		assert.equal(writeResumeDoc({ base, stateDir, registry, sessionId: '', trigger: 'auto' }), null);
		assert.deepEqual(readdirSync(docs), before);
	});

	test(`keeps the newest ${RESUME_DOCS_KEPT} per owner and archives the older ones`, () => {
		const { base, stateDir, registry, docs } = world('kept');
		for (let minute = 0; minute < RESUME_DOCS_KEPT + 2; minute += 1) writeResumeDoc({ base, stateDir, registry, sessionId: MAIN, trigger: 'auto', now: new Date(Date.UTC(2026, 11, 2, 9, minute, 0)) });
		const kept = readdirSync(docs).filter((name) => name.includes('-resume-auto-')).sort();
		assert.deepEqual(kept, ['20261202-090200-resume-auto-project-apd.md', '20261202-090300-resume-auto-project-apd.md', '20261202-090400-resume-auto-project-apd.md']);
		assert.ok(existsSync(path.join(docs, 'archive', '20261202-090000-resume-auto-project-apd.md')), 'archived, not deleted');
		assert.ok(existsSync(path.join(docs, '20261201-0501-decision-coordinator.md')), 'other docs are untouched');
	});
});

describe('the resume note', () => {
	test('is kept per owner, replaced by the next one, and cleared by an empty one', () => {
		const { stateDir } = world('note');
		assert.equal(readResumeNote(stateDir, owner), '');
		writeResumeNote(stateDir, owner, 'first');
		writeResumeNote(stateDir, owner, 'second');
		assert.equal(readResumeNote(stateDir, owner), 'second');
		assert.equal(readResumeNote(stateDir, { kind: 'plan', id: 'apd' }), '', 'another owner has its own');
		writeResumeNote(stateDir, owner, '');
		assert.equal(readResumeNote(stateDir, owner), '');
	});
});

describe('resumeDocLine', () => {
	test('names the newest resume doc of the owner and the command that shows it', () => {
		const { base, stateDir, registry } = world('line');
		assert.equal(resumeDocLine(base, owner), '', 'no line before any resume doc');
		writeResumeDoc({ base, stateDir, registry, sessionId: MAIN, trigger: 'auto', now: new Date('2026-12-02T09:00:00Z') });
		writeResumeDoc({ base, stateDir, registry, sessionId: MAIN, trigger: 'auto', now: new Date('2026-12-02T09:05:00Z') });
		assert.equal(newestResumeDoc(base, owner)?.id, '20261202-090500-resume-auto-project-apd');
		const line = resumeDocLine(base, owner);
		assert.match(line, /^\[dashboard\] Before the compaction the PreCompact hook saved a resume doc: 20261202-090500-resume-auto-project-apd /);
		assert.match(line, /docs\.ts" --project apd show 20261202-090500-resume-auto-project-apd/);
		assert.match(line, /Read it now, before your next answer or action, even when the summary seems enough/);
	});
});
