// The autopilot switch file of a project (`<stateDir>/autopilot/<project>.json`, packages/core/src/storage/autopilot-switch.ts holds its
// format and the reading). The server is the only writer of `on`, `since`, `nonce` and `plan`: the user's click on the project page turns it on or
// off here, and each change is also a trace event (`autopilot.on` / `autopilot.off`, the nonce in its detail) that the reader checks against the
// file, so a file written by anything else never counts as on (specs/core/routes-and-security.md, "Security notes"). The CLIs only append takes.

import { randomBytes } from 'node:crypto';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { writeAutopilotSummaries } from '@agent-planner/core/integrations/autopilot-summary-write.ts';
import { writeSessionSummary } from '@agent-planner/core/integrations/session-summary-write.ts';
import { autopilotState, autopilotSwitchPath, readAutopilotSwitch, withAutopilotLock, type AutopilotSwitchFile } from '@agent-planner/core/storage/autopilot-switch.ts';
import { errorMessage, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import { projectScope } from '@agent-planner/core/storage/locations.ts';
import type { DashboardContext } from '../../context.ts';
import { autopilotEnabled } from '../../switches.ts';
import type { AutopilotView, PlanRuntime } from '../../types.ts';

/** The one trace every switch event goes under, so the project's trace view groups them. */
export const AUTOPILOT_TRACE = 'tr_autopilot';
/** The take list a page gets: the newest this many (the count is always the whole list). */
const VIEW_TAKES_MAX = 50;

function writeSwitch(file: string, content: AutopilotSwitchFile): void {
	writeFileAtomic(file, `${JSON.stringify(content, null, '\t')}\n`);
}

/**
 * The title of a take's card, from the inbox the server already holds: the project's own (a take whose plan is the project's id) or the plan's.
 * undefined when the card is gone or its plan is not loaded; the page then falls back to the option.
 */
function takeTitle(ctx: DashboardContext, projectId: string, plan: string, item: string): string | undefined {
	const runtime = plan === projectId ? ctx.live.projects.get(projectScope(projectId)) : ctx.plans.get(plan);
	return runtime?.pending.find((entry) => entry.id === item)?.title;
}

/**
 * The project's switch as its page shows it: on or off (the reader's verdict, so an expired or unproven file is off, whatever the raw `on` says),
 * when it ends (on) or why it is off (`reason`, `cause`, and `endedAt` for an expired one), and the takes of the file, each with its card's title. */
export function autopilotView(ctx: DashboardContext, projectId: string): AutopilotView {
	const state = autopilotState({ stateDir: ctx.stateDir, dataDir: ctx.dataDir, projectId, now: new Date() });
	const file = state.on ? state.file : readAutopilotSwitch(ctx.stateDir, projectId);
	const takes = file?.takes ?? [];
	return {
		enabled: autopilotEnabled(ctx),
		on: state.on,
		...(state.on ? { endsAt: new Date(state.endsAt).toISOString() } : { reason: state.reason, ...(state.cause ? { cause: state.cause } : {}), ...(state.endedAt === undefined ? {} : { endedAt: new Date(state.endedAt).toISOString() }) }),
		since: file?.since ?? '',
		plan: file?.plan ?? '',
		project: projectId,
		takeCount: takes.length,
		takes: takes.slice(-VIEW_TAKES_MAX).map(({ item, plan, task, kind, option, at, reopened }) => {
			const title = takeTitle(ctx, projectId, plan, item);
			return { item, plan, task, kind, option, at, ...(reopened ? { reopened } : {}), ...(title ? { title } : {}) };
		}),
	};
}

/** Turns the project's autopilot on: a fresh nonce, now, the named plan, no takes; then the `autopilot.on` event. -> the new file, or null when the event could not be written. */
export function turnAutopilotOn(project: PlanRuntime, plan: string): AutopilotSwitchFile | null {
	const { ctx } = project;
	const file = autopilotSwitchPath(ctx.stateDir, project.project);
	const next: AutopilotSwitchFile = { v: 1, on: true, since: new Date().toISOString(), nonce: randomBytes(16).toString('hex'), plan, takes: [] };
	return withAutopilotLock(ctx.stateDir, project.project, () => {
		writeSwitch(file, next);
		const traced = appendTraceEvent(project.traceRoot, { trace: AUTOPILOT_TRACE, plan: project.id, actor: 'user', session: null, action: 'autopilot.on', target: project.id, detail: `nonce ${next.nonce}${plan ? ` plan ${plan}` : ''}` });
		if (traced) return next;
		writeSwitch(file, { ...next, on: false });
		return null;
	});
}

/**
 * The user's Extend click: the 24 hours start again from now. The same write as a turn-on that keeps what the switch has: a fresh nonce in the file and
 * in an `autopilot.extend` event (actor user, no session; the reader counts it only after an unclosed `autopilot.on` naming the same plan), the same
 * `since`, plan and takes (so the burn caps keep counting: only turning it off and on again is a new switch-on). Only while it is on, checked under the
 * lock; an expired or off switch is turned on again, never extended.
 * -> the new file, 'not-on' when the reader does not count the switch as on, or 'trace' when the event could not be written (the file is put back).
 */
export function extendAutopilot(project: PlanRuntime): AutopilotSwitchFile | 'not-on' | 'trace' {
	const { ctx } = project;
	const file = autopilotSwitchPath(ctx.stateDir, project.project);
	return withAutopilotLock(ctx.stateDir, project.project, () => {
		const state = autopilotState({ stateDir: ctx.stateDir, dataDir: ctx.dataDir, projectId: project.project, now: new Date() });
		const current = readAutopilotSwitch(ctx.stateDir, project.project);
		if (!state.on || !current) return 'not-on';
		const next: AutopilotSwitchFile = { ...current, nonce: randomBytes(16).toString('hex') };
		writeSwitch(file, next);
		const traced = appendTraceEvent(project.traceRoot, { trace: AUTOPILOT_TRACE, plan: project.id, actor: 'user', session: null, action: 'autopilot.extend', target: project.id, detail: `nonce ${next.nonce}${next.plan ? ` plan ${next.plan}` : ''}` });
		if (traced) return next;
		writeSwitch(file, current);
		return 'trace';
	});
}

/**
 * Turns it off, keeping the takes. Turning off is the safe direction and always wins: the summary cards listing the takes are tried first, under the
 * same lock (so no take slips in between), but whatever happens the file's `on` becomes false and the `autopilot.off` event follows. A summary that
 * cannot be written leaves its takes unsummarized in the file (the plan-done path or a later turn-off lists them) and its reason is returned and
 * put in the event's detail.
 * -> null when there was no file to turn off, else `summaryError` when a card could not be written.
 */
export function turnAutopilotOff(project: PlanRuntime): { summaryError?: string } | null {
	const { ctx } = project;
	const file = autopilotSwitchPath(ctx.stateDir, project.project);
	return withAutopilotLock(ctx.stateDir, project.project, () => {
		const current = readAutopilotSwitch(ctx.stateDir, project.project);
		if (!current) return null;
		let summaryError: string | undefined;
		try {
			writeAutopilotSummaries({ dataDir: ctx.dataDir, stateDir: ctx.stateDir, projectId: project.project, reason: 'switch turned off', held: true });
		} catch (err) {
			summaryError = errorMessage(err);
		}
		// The session summary (what was decided, what is done, how to resume) is the user's to read when the switch goes off; it never stops the turn-off.
		try {
			writeSessionSummary({ dataDir: ctx.dataDir, stateDir: ctx.stateDir, projectId: project.project, reason: 'switch off' });
		} catch (err) {
			summaryError ??= `session summary: ${errorMessage(err)}`;
		}
		const afterSummary = readAutopilotSwitch(ctx.stateDir, project.project) ?? current;
		writeSwitch(file, { ...afterSummary, on: false });
		const failure = summaryError ? `, summary card not written: ${summaryError.replace(/\s+/g, ' ').slice(0, 200)}` : '';
		appendTraceEvent(project.traceRoot, { trace: AUTOPILOT_TRACE, plan: project.id, actor: 'user', session: null, action: 'autopilot.off', target: project.id, detail: `nonce ${current.nonce}, ${afterSummary.takes.length} choices taken${failure}` });
		return summaryError ? { summaryError } : {};
	});
}

/** The user moved an autopilot card back to review: its take is marked `reopened`. -> whether a take of that card was found. */
export function markTakeReopened(ctx: DashboardContext, projectId: string, itemId: string): boolean {
	const file = autopilotSwitchPath(ctx.stateDir, projectId);
	return withAutopilotLock(ctx.stateDir, projectId, () => {
		const current = readAutopilotSwitch(ctx.stateDir, projectId);
		const take = current?.takes.find((entry) => entry.item === itemId);
		if (!current || !take) return false;
		writeSwitch(file, { ...current, takes: current.takes.map((entry) => (entry === take ? { ...entry, reopened: true as const } : entry)) });
		return true;
	});
}
