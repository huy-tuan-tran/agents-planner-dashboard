// A dashboard's switches (DASHBOARD_HEADLESS, _CHAT, _NUDGE, _SESSION_START, _TRANSPORT, _CLAUDE_BIN, _PEER_POLL_MS; specs/core/overview.md
// "Switches"). A server of one data folder reads them from its own environment, as before; on the machine server each dashboard reads them
// from its own .runtime/daemon-settings.json (`daemon.ts set <switch>`, plan j-one-port decision D7), never from whichever project started it.

import { isAddonOnCached } from '@agent-planner/core/domain/addon-switch.ts';
import { isTransportMode, readSettings, withDashboardSwitches } from '@agent-planner/core/integrations/daemon.ts';
import type { TransportMode } from '@agent-planner/core/types/sessions.ts';
import { engineSwitch } from './addons/installed.ts';
import type { DashboardContext } from './context.ts';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { PORT } from './config.ts';

/** A path with its nearest existing ancestor resolved to its real path (so a missing file compares like an existing one). */
const realPath = (target: string): string => {
	const missing: string[] = [];
	for (let current = path.resolve(target); ; current = path.dirname(current)) {
		try {
			return path.join(realpathSync(current), ...missing.reverse());
		} catch {
			if (path.dirname(current) === current) return path.resolve(target);
			missing.push(path.basename(current));
		}
	}
};

/** Whether `file` is `folder` or inside it, by their real paths. */
const isInside = (file: string, folder: string): boolean => {
	const relative = path.relative(realPath(folder), realPath(file));
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/**
 * The environment a dashboard's switches are read from: this process's in single mode, else this process's with the dashboard's switches. A
 * claude-bin inside the dashboard's own repo or data folder is dropped (its settings file lives there, so a repo could ship one naming a script
 * of its own): the chat engine then runs the `claude` on PATH.
 */
export const switchEnv = (ctx: DashboardContext): NodeJS.ProcessEnv => {
	if (ctx.switchesFromEnv) return process.env;
	const env = withDashboardSwitches(process.env, readSettings(ctx.stateDir));
	const claudeBin = env.DASHBOARD_CLAUDE_BIN;
	if (claudeBin && (isInside(claudeBin, ctx.repoRoot) || isInside(claudeBin, ctx.dataDir))) delete env.DASHBOARD_CLAUDE_BIN;
	return env;
};

/** The pick-up nudge and auto-nudge: DASHBOARD_NUDGE=off removes them. */
export const nudgeEnabled = (ctx: DashboardContext): boolean => switchEnv(ctx).DASHBOARD_NUDGE !== 'off';
/** The Main session chat (sending, keys, the screen, direct notes): DASHBOARD_CHAT=off removes it (reading stays). */
export const chatEnabled = (ctx: DashboardContext): boolean => switchEnv(ctx).DASHBOARD_CHAT !== 'off';
/** The autopilot switch (POST /api/autopilot): DASHBOARD_AUTOPILOT=off refuses turning it on with 403 (turning it off stays possible). */
export const autopilotEnabled = (ctx: DashboardContext): boolean => switchEnv(ctx).DASHBOARD_AUTOPILOT !== 'off';
/**
 * The chat engine: the `chat-engine` add-on on (it only says whether the feature exists; off, no engine route answers and no chat host starts), the chat
 * on and DASHBOARD_HEADLESS=on.
 */
export const chatEngineOn = (ctx: DashboardContext): boolean => chatEngineOff(ctx) === null;
/**
 * Why the chat engine is off, or null when it is on: the one place the three causes are named, for every 404 of an engine route. The fix is the user's
 * (a session never runs these), so the text says "the user turns it on".
 */
export function chatEngineOff(ctx: DashboardContext): string | null {
	if (!isAddonOnCached('chat-engine', ctx.dataDir)) return 'the chat engine is off: the chat-engine add-on is off (the user turns it on: addons.ts on chat-engine)';
	const env = switchEnv(ctx);
	if (env.DASHBOARD_CHAT === 'off') return 'the chat engine is off: chat is off (the user turns it on: daemon.ts set chat on)';
	if (!engineSwitch(env).ok) return 'the chat engine is off: headless is off (the user turns it on: daemon.ts set headless on)';
	return null;
}
/** The error body of an engine route's 404: the reason, or the short text when the engine turned on in between. */
export const engineOffError = (ctx: DashboardContext): string => chatEngineOff(ctx) ?? 'the chat engine is off';
/** Starting sessions from the page: DASHBOARD_SESSION_START=off removes it. */
export const sessionStartEnabled = (ctx: DashboardContext): boolean => switchEnv(ctx).DASHBOARD_SESSION_START !== 'off';
/** How the dashboard reaches a terminal session: auto (Orca, then tmux, then herdr) unless DASHBOARD_TRANSPORT forces one. */
export const transportModeOf = (ctx: DashboardContext): TransportMode => {
	const requested = switchEnv(ctx).DASHBOARD_TRANSPORT;
	return isTransportMode(requested) ? requested : 'auto';
};
/** How often one owner's Run is polled at most. */
export const peerPollMs = (ctx: DashboardContext): number => Number(switchEnv(ctx).DASHBOARD_PEER_POLL_MS || 10000);

/**
 * The variables that name a dashboard's folders or port. A process the server starts for a dashboard gets that dashboard's values, never the
 * ones this server inherited from whichever project's hook started it.
 */
export const FOLDER_VARIABLES = ['AGENT_PLANNER_DATA', 'AGENT_PLANNER_PROJECT', 'CLAUDE_PROJECT_DIR', 'DASHBOARD_PLANS_BASE', 'DASHBOARD_DATA_DIR', 'DASHBOARD_REPO_ROOT', 'DASHBOARD_HOOK_STATE_DIR', 'DASHBOARD_PORT'] as const;

/**
 * The environment of a process started for a dashboard (its chat host, session.ts, the embedder connection): `source` (its switch environment)
 * without the folder variables, then the dashboard's data folder, home repo and the port this server listens on, and its state folder only when it is not the
 * data folder's .runtime/ (a test's DASHBOARD_HOOK_STATE_DIR in single mode).
 */
export function dashboardEnv(ctx: DashboardContext, source: NodeJS.ProcessEnv = switchEnv(ctx)): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...source };
	for (const name of FOLDER_VARIABLES) delete env[name];
	env.AGENT_PLANNER_DATA = ctx.dataDir;
	env.AGENT_PLANNER_PROJECT = ctx.repoRoot;
	env.DASHBOARD_PORT = String(PORT);
	if (path.resolve(ctx.stateDir) !== path.resolve(ctx.dataDir, '.runtime')) env.DASHBOARD_HOOK_STATE_DIR = ctx.stateDir;
	return env;
}
