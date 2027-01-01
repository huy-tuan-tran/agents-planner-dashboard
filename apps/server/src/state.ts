// Pushing to a dashboard's pages (its clients live on its context, apps/server/src/context.ts) and the small helpers every module shares.
// Nothing here is user input: git snapshots come from read-only commands this process runs itself.

import { execFile } from 'node:child_process';
import { EXEC_MAX_BUFFER, EXEC_TIMEOUT_MS } from './config.ts';
import type { DashboardContext } from './context.ts';
import type { ActivityEntry, ActivityInput, ChatPrompt, ChatPush, ExecResult, ServerMessage } from './types.ts';

export function sendWs(ctx: DashboardContext, planId: string | null, message: ServerMessage): void {
	const frame = JSON.stringify(message);
	for (const socket of ctx.wsClients) if (socket.readyState === 1 && (planId === null || socket.planId === planId)) socket.send(frame);
}


/** Whether any page of this plan is connected (WebSocket or SSE). */
export function hasPlanClients(ctx: DashboardContext, planId: string): boolean {
	return [...ctx.wsClients].some((socket) => socket.planId === planId) || [...ctx.sseClients].some((res) => res.planId === planId);
}

/**
 * Open prompt cards without their ids, for the read-only network view: nothing there can answer a card, so the single-use id that answers
 * one never leaves the loopback listener (and the full network view, whose page answers cards).
 */
export const withoutCardIds = (prompts: ChatPrompt[]): ChatPrompt[] => prompts.map((prompt) => ({ ...prompt, id: '' }));

/** The same chat push to a plan's pages on both channels: a WebSocket frame and an SSE `event: chat` (card ids left out for a read-only page). */
export function pushChat(ctx: DashboardContext, push: ChatPush): void {
	const readOnlyPush: ChatPush = push.prompts ? { ...push, prompts: withoutCardIds(push.prompts) } : push;
	const frameOf = (message: ChatPush) => `event: chat\ndata: ${JSON.stringify(message)}\n\n`;
	const frame = frameOf(push);
	const readOnlyFrame = frameOf(readOnlyPush);
	for (const res of ctx.sseClients) if (res.planId === push.plan) res.write(res.readOnly ? readOnlyFrame : frame);
	const wsFrame = JSON.stringify(push);
	const readOnlyWsFrame = JSON.stringify(readOnlyPush);
	for (const socket of ctx.wsClients) if (socket.readyState === 1 && socket.planId === push.plan) socket.send(socket.readOnly ? readOnlyWsFrame : wsFrame);
}

export function pushActivity(ctx: DashboardContext, entry: ActivityInput): ActivityEntry {
	const stored = ctx.activityLog.push(entry);
	const frame = `event: activity\ndata: ${JSON.stringify([stored])}\n\n`;
	for (const res of ctx.sseClients) res.write(frame);
	sendWs(ctx, null, { type: 'activity', entries: [stored] });
	return stored;
}

export function safeJsonParse(text: string, fallback: unknown): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return fallback;
	}
}

/** `env` replaces the inherited environment (default: this process's). */
export function execFileAsync(cmd: string, args: readonly string[], opts: { timeout?: number; cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<ExecResult> {
	return new Promise((resolve) => {
		execFile(
			cmd,
			args,
			{ timeout: opts.timeout ?? EXEC_TIMEOUT_MS, maxBuffer: EXEC_MAX_BUFFER, cwd: opts.cwd, ...(opts.env ? { env: opts.env } : {}) },
			(err, stdout, stderr) => {
				if (err) {
					resolve({ ok: false, error: err.message, stdout: stdout ?? '', stderr: stderr ?? '' });
				} else {
					resolve({ ok: true, stdout: stdout ?? '', stderr: stderr ?? '' });
				}
			},
		);
	});
}
