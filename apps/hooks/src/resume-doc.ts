// The resume doc a main session's compaction leaves behind (pre-compact.ts), and the line that points the session back at it after the compaction
// (session-start.ts). What is said only in chat (a promise, the next step) survives a compaction only in its summary; this doc keeps what the
// board, the registry and the decision docs say, plus the one note the session keeps itself (`remind.ts --note`). Read from disk only: no
// network, no claude. specs/core/daemon-and-hooks.md, "Resume doc before compaction".

import path from 'node:path';
import { cliCommand, hookCommand } from '@agent-planner/core/domain/commands.ts';
import { peerCounts, unfinishedTasksOnDisk } from '@agent-planner/core/domain/peer-state.ts';
import { docFiles, docsHomeOf, findDoc, moveDoc, parseOptionsOf, projectDocsDir, readDocs, writeNewDoc } from '@agent-planner/core/storage/doc-store.ts';
import { buildDoc } from '@agent-planner/core/storage/docs-core.ts';
import { boardItems, boardTasks, listOr, oneLine, scopesOf } from '@agent-planner/core/storage/board-facts.ts';
import { ownerSlug, readResumeNote } from '@agent-planner/core/storage/resume-note.ts';
import { projectScope } from '@agent-planner/core/storage/locations.ts';
import { projectOf, readProject } from '@agent-planner/core/storage/projects.ts';
import { foldResumeDocs } from '@agent-planner/core/storage/resume-fold.ts';
import { ownerEntry, rolesOf } from '@agent-planner/core/storage/sessions.ts';
import type { Doc } from '@agent-planner/core/types/docs.ts';
import type { MainSessionOwner, SessionRegistry } from '@agent-planner/core/types/sessions.ts';

/** How many resume docs the hook keeps per owner; older ones move to docs/archive/ (nothing is deleted). */
export const RESUME_DOCS_KEPT = 3;
const DECISIONS_SHOWN = 8;

const resumeNameRe = (owner: MainSessionOwner) => new RegExp(`^\\d{8}-\\d{6}-resume-auto-${ownerSlug(owner)}\\.md$`);
const scopeOf = (owner: MainSessionOwner) => (owner.kind === 'project' ? projectScope(owner.id) : owner.id);

/** The docs folder of an owner: a project's own, or where its plan's docs live (its project's while it is in one). */
const docsDirOf = (base: string, owner: MainSessionOwner) => (owner.kind === 'project' ? projectDocsDir(base, owner.id) : docsHomeOf(base, owner.id).dir);

/** The owner's standing decisions: decision docs of the project (and of the plan, for a plan), newest first. */
function decisionDocs(base: string, owner: MainSessionOwner): Doc[] {
	const project = owner.kind === 'project' ? owner.id : projectOf(base, owner.id);
	const docs: Doc[] = project ? readDocs(projectDocsDir(base, project), { project }).filter((doc) => doc.target === 'project') : [];
	if (owner.kind === 'plan') {
		const home = docsHomeOf(base, owner.id);
		docs.push(...readDocs(home.dir, parseOptionsOf(home)).filter((doc) => doc.target === 'plan' && (!home.project || doc.plan === owner.id)));
	}
	return docs.filter((doc) => doc.kind === 'decision').sort((a, b) => b.id.localeCompare(a.id));
}

function peerLines(base: string, registry: SessionRegistry, owner: MainSessionOwner, now: number): string[] {
	const entry = ownerEntry(registry, owner);
	const unfinished = unfinishedTasksOnDisk(base);
	const peers = Object.values(entry?.peers ?? {}).filter((peer) => peerCounts(peer, unfinished, now));
	const lines = peers.map((peer) =>
		peer.role === 'plan-session'
			? `- \`${peer.key.slice(0, 8)}\` plan session of ${peer.plan} (worktree ${peer.worktree}, opened ${peer.openedAt})`
			: `- \`${peer.key.slice(0, 8)}\` task peer of ${peer.taskPlan} ${peer.tasks.join(', ')} (worktree ${peer.worktree}, opened ${peer.openedAt})`,
	);
	if (!lines.length) return ['- none'];
	const status = `${cliCommand('peers')} status ${owner.kind === 'project' ? `--project ${owner.id}` : `--plan ${owner.id}`}`;
	return [...lines, '', `${entry?.orcaRun ? `Orca run \`${entry.orcaRun}\`. ` : ''}\`${status}\` is the truth about them, not this list.`];
}

const stampOf = (now: Date) => now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

function resumeBody(base: string, stateDir: string, registry: SessionRegistry, owner: MainSessionOwner, sessionId: string, trigger: string, now: Date): string {
	const scope = scopeOf(owner);
	const title = owner.kind === 'project' ? readProject(base, owner.id)?.title : '';
	const who = owner.kind === 'project' ? `the main session of project "${owner.id}"${title ? ` (${oneLine(title, 80)})` : ''}` : `the main session of plan "${owner.id}"`;
	const note = readResumeNote(stateDir, owner);
	const decisions = decisionDocs(base, owner);
	const scopes = scopesOf(base, owner);
	const tasks = boardTasks(scopes);
	const items = boardItems(scopes);
	const docsShow = `${cliCommand('docs', scope)} show <doc>`;
	return [
		'## Role',
		'',
		`Session \`${sessionId}\` is ${who}. The PreCompact hook saved this before a${trigger === 'manual' ? ' manual' : 'n automatic'} compaction (${now.toISOString()}), from the board, the session registry and the decision docs. The board may have moved since: check it before you act.`,
		'',
		'## Your own note (open promises, next step)',
		'',
		note || `None kept. Keep one with \`${hookCommand('remind')} --note "<open promises and the next step>"\` so the next resume doc carries it.`,
		'',
		'## Standing decisions',
		'',
		...listOr(decisions.slice(0, DECISIONS_SHOWN).map((doc) => `- ${doc.id}: ${oneLine(doc.title, 120)}`), '- none on record'),
		...(decisions.length > DECISIONS_SHOWN ? [`- and ${decisions.length - DECISIONS_SHOWN} more`] : []),
		'',
		`Read one with \`${docsShow}\`.`,
		'',
		'## The board',
		'',
		'Tasks running:',
		...listOr(tasks.running, '- none'),
		'',
		'Tasks waiting on the user:',
		...listOr(tasks.waiting, '- none'),
		'',
		'Cards waiting on the user (Pending review):',
		...listOr(items.pending, '- none'),
		'',
		'Items in pickup (act on these first):',
		...listOr(items.pickup, '- none'),
		'',
		'## Peers in flight',
		'',
		...peerLines(base, registry, owner, now.getTime()),
		'',
		'## Next steps',
		'',
		'1. Act on each item in pickup, then carry out your note above.',
		'2. Check each running task and peer against its report before you finish it.',
		'3. Keep your note current with `remind.ts --note`; when the context is nearly full again, tell the user a fresh session can take over from this doc.',
	].join('\n');
}

export interface ResumeDocRequest {
	base: string;
	stateDir: string;
	registry: SessionRegistry;
	sessionId: string;
	/** PreCompact's `trigger`: manual (/compact) or auto. */
	trigger: string;
	now?: Date;
}

/**
 * Writes the resume doc of the main session `sessionId` (its first role) and archives that owner's resume docs past RESUME_DOCS_KEPT.
 * -> the doc's name and file, or null when the session is no main session (nothing is written then).
 */
export function writeResumeDoc({ base, stateDir, registry, sessionId, trigger, now = new Date() }: ResumeDocRequest): { name: string; file: string } | null {
	const [owner] = sessionId ? rolesOf(registry, sessionId) : [];
	if (!owner) return null;
	const dir = docsDirOf(base, owner);
	const name = `${stampOf(now)}-resume-auto-${ownerSlug(owner)}.md`;
	const plan = owner.kind === 'plan' && docsHomeOf(base, owner.id).project ? owner.id : '';
	const who = owner.kind === 'project' ? `project ${owner.id} main session` : `plan ${owner.id} main session`;
	const text = buildDoc({
		title: `Resume checklist: ${who}, ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
		body: resumeBody(base, stateDir, registry, owner, sessionId, trigger, now),
		kind: 'report',
		target: owner.kind === 'project' ? 'project' : 'plan',
		plan,
		created: now.toISOString(),
		session: sessionId,
	});
	const written = writeNewDoc({ dir, name, text, force: true });
	if (!written.ok) return null;
	const own = docFiles(dir).map((file) => file.name).filter((file) => resumeNameRe(owner).test(file));
	for (const old of own.slice(0, Math.max(0, own.length - RESUME_DOCS_KEPT))) moveDoc({ fromDir: dir, toDir: path.join(dir, 'archive'), name: old });
	// Archived resume docs past 30 days fold into one doc per month, their text kept (storage/resume-fold.ts); a failure never stops the resume doc.
	try {
		foldResumeDocs(path.join(dir, 'archive'), now);
	} catch {
		// the fold is retried at the next compaction
	}
	return { name, file: path.join(dir, name) };
}

/** The owner's newest resume doc the hook wrote, or null. */
export function newestResumeDoc(base: string, owner: MainSessionOwner): Doc | null {
	const dir = docsDirOf(base, owner);
	const newest = docFiles(dir).map((file) => file.name).filter((file) => resumeNameRe(owner).test(file)).at(-1);
	if (!newest) return null;
	const home = owner.kind === 'project' ? { project: owner.id } : parseOptionsOf(docsHomeOf(base, owner.id));
	return findDoc(dir, newest, home);
}

/** SessionStart after a compaction (or a resume): the line naming the newest resume doc, '' when there is none. */
export function resumeDocLine(base: string, owner: MainSessionOwner): string {
	const doc = newestResumeDoc(base, owner);
	if (!doc) return '';
	return `[dashboard] Before the compaction the PreCompact hook saved a resume doc: ${doc.id} (${oneLine(doc.title, 100)}). Read it now, before your next answer or action, even when the summary seems enough: \`${cliCommand('docs', scopeOf(owner))} show ${doc.id}\`. It holds your role, the standing decisions, your note (open promises), the board and the peers in flight; the board is newer than it.`;
}
