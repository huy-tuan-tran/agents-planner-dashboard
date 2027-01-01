// The facts the dashboard adds under a handoff's own text, read from disk: what the board, the inbox, the worktree records and the saved note say
// at that moment. The readers are the resume doc's (storage/board-facts.ts), so both describe the board the same way.

import { cliCommand } from '../domain/commands.ts';
import { HANDOFF_FACTS_HEADING } from '../domain/handoff.ts';
import { peerTasksLabel } from '../domain/peer-state.ts';
import { boardItems, boardTaskLine, boardTaskRows, boardTasks, listOr, scopesOf, type BoardTask } from '../storage/board-facts.ts';
import { readResumeNote } from '../storage/resume-note.ts';
import { allPeers, readRegistry } from '../storage/sessions.ts';
import { readWorktreeRecords } from '../storage/worktree-records.ts';
import type { HandoffSessionKind } from '../types/handoff.ts';
import type { PeerEntry } from '../types/sessions.ts';

export { HANDOFF_FACTS_HEADING };

/** `<plan id or project:<id>>/<task id>`, how a handoff names a task. */
export const taskRefOf = (task: Pick<BoardTask, 'scope' | 'id'>): string => `${task.scope.ref}/${task.id}`;

/** Every task row of a project and its plans, by ref. */
export function projectTasks(base: string, project: string): Map<string, BoardTask> {
	return new Map(boardTaskRows(scopesOf(base, { kind: 'project', id: project })).map((task) => [taskRefOf(task), task]));
}

export interface HandoffFactsRequest {
	base: string;
	stateDir: string;
	project: string;
	kind: HandoffSessionKind;
	/** The handoff card itself, left out of the open cards. */
	cardId: string;
	/** The task refs that were running when the handoff was asked for. */
	tasks: readonly string[];
	now: Date;
}

function worktreeLines(base: string, refs: ReadonlySet<string>): string[] {
	return readWorktreeRecords(base).records.flatMap((record) => {
		const owned = record.ownerTasks.map((task) => `${record.scope}/${task}`).filter((ref) => refs.has(ref));
		return owned.length ? [`- ${owned.join(', ')}: branch \`${record.branch}\`, worktree \`${record.path}\``] : [];
	});
}

/** The delegated sessions of a project and its plans (peers.ts delegate): their tasks are theirs, not the main session's to stop or hand over. */
export function delegatedSessions(base: string, stateDir: string, project: string): PeerEntry[] {
	const scopes = new Set(scopesOf(base, { kind: 'project', id: project }).map((scope) => scope.ref));
	return allPeers(readRegistry(stateDir)).filter((peer) => peer.delegate && scopes.has(peer.taskPlan));
}

/** The task refs those sessions hold. */
export const delegatedTaskRefs = (sessions: readonly PeerEntry[]): Set<string> => new Set(sessions.flatMap((peer) => peer.tasks.map((task) => `${peer.taskPlan}/${task}`)));

function delegatedLines(sessions: readonly PeerEntry[]): string[] {
	if (!sessions.length) return [];
	const lines = sessions.map((peer) => {
		const state = peer.delegate?.reportedAt ? 'reported' : peer.delegate?.confirmedAt ? 'working' : 'not confirmed';
		return `- ${peer.key.slice(0, 8)}: ${peerTasksLabel(peer.taskPlan)}, task${peer.tasks.length > 1 ? 's' : ''} ${peer.tasks.join(', ')} (${state}), branch \`${peer.delegate?.branch}\`, worktree \`${peer.delegate?.folder}\``;
	});
	return ['### Delegated sessions (leave them running)', ...lines, `\`${cliCommand('peers')} status --project <project>\` shows them; the main session closes each after its report.`, ''];
}

/** The `## Added by the dashboard` part of a handoff card. A Brainstorm session has no board, so its facts are the open ask cards. */
export function handoffFacts({ base, stateDir, project, kind, cardId, tasks, now }: HandoffFactsRequest): string {
	const owner = { kind: 'project' as const, id: project };
	const scopes = scopesOf(base, owner);
	const items = boardItems(scopes, cardId);
	const intro = `${HANDOFF_FACTS_HEADING}\n\nThe dashboard read this at ${now.toISOString()}; the session did not write it. The board may have moved since: check it before you act.`;
	if (kind === 'brainstorm') {
		const asks = [...items.pending, ...items.pickup].filter((line) => line.endsWith('(ask)'));
		return [intro, '', '### Open ask cards', ...listOr(asks, '- none')].join('\n');
	}
	const rows = projectTasks(base, project);
	const board = boardTasks(scopes);
	const handedOver = tasks.flatMap((ref) => {
		const task = rows.get(ref);
		return task ? [`${boardTaskLine(task)} [now ${task.status || 'unknown'}]`] : [];
	});
	const running = new Set([...tasks, ...[...rows.values()].filter((task) => task.status === 'running').map(taskRefOf)]);
	const note = readResumeNote(stateDir, owner);
	return [
		intro,
		'',
		'### Tasks running',
		...listOr(board.running, '- none'),
		'',
		'### Tasks waiting on the user',
		...listOr(board.waiting, '- none'),
		'',
		...delegatedLines(delegatedSessions(base, stateDir, project)),
		'### Handed over (running when the handoff was asked for)',
		...listOr(handedOver, '- none'),
		'',
		'### Open cards',
		...listOr([...items.pending, ...items.pickup.map((line) => `${line} [in pickup]`)], '- none'),
		'',
		'### Branches and worktrees of running work',
		...listOr(worktreeLines(base, running), '- none on record'),
		'',
		'### The last saved note',
		note || 'none saved',
	].join('\n');
}
