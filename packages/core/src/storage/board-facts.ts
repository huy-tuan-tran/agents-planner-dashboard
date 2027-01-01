// What the board and the inbox say about an owner's work, as data and as list lines. Shared by the resume doc a compaction leaves behind
// (apps/hooks/src/resume-doc.ts) and the facts the dashboard adds to a handoff card (integrations/handoff-write.ts). Reads from disk only.

import path from 'node:path';
import type { MainSessionOwner } from '../types/sessions.ts';
import { readJsonFile } from './fs-safe.ts';
import { jsonObject, listField, objectFields } from './json-fields.ts';
import { projectDir, projectScope } from './locations.ts';
import { createPendingStore } from './pending-store.ts';
import { extraPlanDir } from './plans.ts';
import { plansOfProject } from './projects.ts';

export interface BoardScope {
	/** How a line names it: `project <id>`, or the plan id. */
	label: string;
	/** How a record names it: `project:<id>`, or the plan id (worktree records, handoff task refs). */
	ref: string;
	folder: string;
}

export interface BoardTask {
	scope: BoardScope;
	id: string;
	title: string;
	status: string;
	agent: string;
	/** `subagent` (also ''), `peer` or `main`: who works it (types/plans.ts AgentKind). */
	agentKind: string;
	note: string;
}

export const oneLine = (value: unknown, max = 200): string => {
	const flat = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

export const listOr = (lines: string[], none: string): string[] => (lines.length ? lines : [none]);

/** The task folders the owner answers for: a project's own tasks and each plan in it, or a plan alone. */
export function scopesOf(base: string, owner: MainSessionOwner): BoardScope[] {
	const planScope = (plan: string): BoardScope => ({ label: plan, ref: plan, folder: extraPlanDir(base, plan) });
	if (owner.kind === 'plan') return [planScope(owner.id)];
	return [{ label: `project ${owner.id}`, ref: projectScope(owner.id), folder: projectDir(base, owner.id) }, ...plansOfProject(base, owner.id).map(planScope)];
}

/** Every task row of the board (state.json) of each scope. */
export function boardTaskRows(scopes: readonly BoardScope[]): BoardTask[] {
	const rows: BoardTask[] = [];
	for (const scope of scopes) {
		for (const raw of listField(objectFields(readJsonFile(path.join(scope.folder, 'state.json'), {}))?.tasks)) {
			const task = jsonObject(raw);
			if (!task || typeof task.id !== 'string') continue;
			rows.push({ scope, id: task.id, title: oneLine(task.title, 120), status: typeof task.status === 'string' ? task.status : '', agent: typeof task.agent === 'string' && task.agent ? oneLine(task.agent, 40) : '', agentKind: typeof task.agent_kind === 'string' ? task.agent_kind : '', note: oneLine(task.note, 300) });
		}
	}
	return rows;
}

export const boardTaskLine = (task: BoardTask): string => `- ${task.scope.label} \`${task.id}\`: ${task.title}${task.agent ? ` (agent ${task.agent})` : ''}${task.note ? ` - ${task.note}` : ''}`;

/** Running and waiting tasks of each scope, with their notes. */
export function boardTasks(scopes: readonly BoardScope[]): { running: string[]; waiting: string[] } {
	const rows = boardTaskRows(scopes);
	return { running: rows.filter((task) => task.status === 'running').map(boardTaskLine), waiting: rows.filter((task) => task.status === 'waiting-user').map(boardTaskLine) };
}

/** Review items waiting on the user (pending/) and handed back to the session (pickup/). `skip` leaves one card out (a handoff's own). */
export function boardItems(scopes: readonly BoardScope[], skip = ''): { pending: string[]; pickup: string[] } {
	const pending: string[] = [];
	const pickup: string[] = [];
	for (const scope of scopes) {
		const store = createPendingStore({ root: scope.folder, useDb: false });
		try {
			for (const item of store.scan()) {
				if (item.id === skip) continue;
				const line = `- ${scope.label} \`${item.id}\`: ${oneLine(item.title, 120)} (${item.kind})`;
				if (item.status === 'pending') pending.push(line);
				else if (item.status === 'pickup') pickup.push(line);
			}
		} finally {
			store.close();
		}
	}
	return { pending, pickup };
}
