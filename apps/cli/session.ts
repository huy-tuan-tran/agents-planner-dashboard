#!/usr/bin/env bun
// The main session in a tmux session the dashboard owns, running `claude`: because the dashboard starts it, it can always type into it, read
// its screen, stop it and bring it back, with no Orca (Orca is used first for a session registered from Orca, integrations/transports.ts).
// The session names, the old project name still found, and what each command does: specs/core/terminal-and-chat.md.
//   bun $AGENT_PLANNER_HOME/apps/cli/session.ts start [--plan <id> | --project <id>] [--resume] [--force] [-- <extra claude args>]
//   bun $AGENT_PLANNER_HOME/apps/cli/session.ts status | attach | stop | restart [--plan <id> | --project <id>]
// `start` registers the new session like `remind.ts --register-main` (--force takes over from a live one); `stop` keeps the registration, so
// `start --resume` continues the conversation, and is refused while a process still holds the session id (a second copy would write the same
// transcript). tmux and claude get the environment without the starter's terminal identity (claude-env.ts, terminalClaudeEnv).
// DASHBOARD_TMUX_BIN / DASHBOARD_CLAUDE_BIN override the programs (tests).

import { activePlanId, activeProjectId } from './src/plan-arg.ts';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { dataDir, projectRoot } from '@agent-planner/core/storage/locations.ts';
import { subplanMainRefusal } from '@agent-planner/core/storage/subplans.ts';
import { resumeFolder } from '@agent-planner/core/storage/resume-folder.ts';
import { projectOf } from '@agent-planner/core/storage/projects.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { legacyChatHostRefusal } from '@agent-planner/core/integrations/daemon.ts';
import { delegateRefusal } from '@agent-planner/core/domain/delegate-guard.ts';
import { terminalClaudeEnv } from '@agent-planner/core/integrations/claude-env.ts';
import { processTty, sessionHeldBy } from '@agent-planner/core/storage/session-holders.ts';
import { TMUX_TARGET_RE, dashboardSessionHolder, legacyProjectTmuxSession, planTmuxSession, projectTmuxSession } from '@agent-planner/core/integrations/transports.ts';
import { planRegistration, projectRegistration, readRegistry, transcriptMtime, updateRegistry } from '@agent-planner/core/storage/sessions.ts';
import type { MainSessionOwner, RegistrationResult } from '@agent-planner/core/types/sessions.ts';
import { serverIdentityUnsets } from './src/tmux.ts';

const stateDir = runtimeDir();
const repoRoot = projectRoot();
const TMUX = process.env.DASHBOARD_TMUX_BIN || 'tmux';
const RESTART_EXIT_WAIT_MS = 5000;
const CLAUDE = process.env.DASHBOARD_CLAUDE_BIN || 'claude';
// Whose main session this is: the project's (--project), else the plan's.
const ownerId = activeProjectId || activePlanId;
const ownerLabel = activeProjectId ? `project "${activeProjectId}"` : `plan "${activePlanId}"`;
const owner: MainSessionOwner = activeProjectId ? { kind: 'project', id: activeProjectId } : { kind: 'plan', id: activePlanId };
const name = activeProjectId ? projectTmuxSession(activeProjectId) : planTmuxSession(activePlanId);
const ownerFlag = activeProjectId ? `--project ${activeProjectId}` : `--plan ${activePlanId}`;

const [command, ...rest] = process.argv.slice(2);
const dashAt = rest.indexOf('--');
const flags = dashAt === -1 ? rest : rest.slice(0, dashAt);
const extraClaudeArgs = dashAt === -1 ? [] : rest.slice(dashAt + 1);
// tmux and the claude in it never get the terminal identity of whoever started this (Orca, herdr, a parent tmux pane): claude-env.ts.
const tmuxEnv = terminalClaudeEnv(process.env);
const tmux = (...args: string[]) => spawnSync(TMUX, args, { encoding: 'utf8', env: tmuxEnv });
const isLive = (session: string) => tmux('has-session', '-t', `=${session}`).status === 0;
const isOwner = (other: MainSessionOwner | undefined) => other?.kind === owner.kind && other.id === owner.id;

/**
 * This plan's or project's dashboard session that runs now, and one that runs under its name for another owner. Its own name is its own unless
 * another owner registered it later (only the old project name has two owners); a project's old name counts only while the project registered
 * it last.
 */
function sessions(): { mine: string | null; other: { session: string; owner: MainSessionOwner } | null } {
	const registry = readRegistry(stateDir);
	const ownHolder = isLive(name) ? dashboardSessionHolder(registry, name) : undefined;
	if (ownHolder !== undefined) {
		if (!ownHolder || isOwner(ownHolder.owner)) return { mine: name, other: null };
		return { mine: null, other: { session: name, owner: ownHolder.owner } };
	}
	const legacy = activeProjectId ? legacyProjectTmuxSession(activeProjectId) : '';
	if (legacy && isLive(legacy) && isOwner(dashboardSessionHolder(registry, legacy)?.owner)) return { mine: legacy, other: null };
	return { mine: null, other: null };
}
const running = () => sessions().mine;
function fail(message: string, code = 1): never {
	console.error(message);
	process.exit(code);
}

if (!TMUX_TARGET_RE.test(name)) fail(`${activeProjectId ? 'project' : 'plan'} id "${ownerId}" is too long for a tmux session name`, 2);
if (tmux('-V').error) fail('tmux was not found. Install it (brew install tmux), or run the main session in Orca instead.', 2);

const registered = () => {
	const registry = readRegistry(stateDir);
	return activeProjectId ? registry.projects[activeProjectId] : registry.plans[activePlanId];
};

/** Why a resume would start a second copy of the conversation: a process still holds the session id, and where it runs. Null when none does. */
function heldRefusal(sessionId: string): string | null {
	const [holder] = sessionHeldBy(sessionId);
	if (!holder) return null;
	const entry = registered();
	const place = entry?.sessionId !== sessionId ? null : entry.pane ? `Orca pane ${entry.pane}` : entry.terminal ? `Orca terminal ${entry.terminal}` : entry.tmux ? `tmux ${entry.tmux.socket ? `pane ${entry.tmux.target}` : `session ${entry.tmux.target}`}` : entry.herdr ? `herdr pane ${entry.herdr.pane}` : null;
	const tty = processTty(holder.pid);
	const where = [`pid ${holder.pid}`, tty && `terminal ${tty}`, holder.cwd && `in ${holder.cwd}`, place && `registered in ${place}`].filter(Boolean).join(', ');
	return `a process still holds the session id ${sessionId} (${where}): it already runs there, so a resume would start a second copy. Use that terminal, or end that session first.`;
}

// A session a delegate starts would run without its limits, and the main session is not its to stop.
if (command === 'start' || command === 'restart' || command === 'stop') {
	const delegated = delegateRefusal(`${command}s a main session`, { runtime: stateDir });
	if (delegated) fail(delegated);
}

const attachCommand = `${cliCommand('session')} ${ownerFlag} attach`;
// A chat host from before projects would drop a project's entry with its next registry write: a project's session does not start while one runs.
const legacyHost = activeProjectId && (command === 'start' || command === 'restart') ? await legacyChatHostRefusal(stateDir) : null;

function start(): void {
	const refusal = activeProjectId ? '' : subplanMainRefusal(dataDir(), activePlanId);
	if (refusal) fail(refusal, 2);
	return startSession();
}

function startSession(): void {
	const { mine, other } = sessions();
	if (mine) {
		console.log(`already running: tmux session ${mine} (main session ${registered()?.sessionId ?? 'unknown'}). Attach: ${attachCommand}`);
		return;
	}
	if (other) fail(`tmux session ${other.session} runs the main session of ${other.owner.kind} "${other.owner.id}", which registered it last: stop that one first (${cliCommand('session')} --${other.owner.kind} ${other.owner.id} stop)`);
	const resume = flags.includes('--resume') || command === 'restart';
	const previous = registered()?.sessionId;
	if (resume && !previous) fail(`nothing to resume: no main session is registered for this ${activeProjectId ? 'project' : 'plan'} (run start without --resume)`);
	const sessionId = resume && previous ? previous : randomUUID();
	let held = resume ? heldRefusal(sessionId) : null;
	// restart has just stopped the tmux session: its claude gets a moment to exit before it counts as a second copy.
	for (let waited = 0; held && command === 'restart' && waited < RESTART_EXIT_WAIT_MS; waited += 250) {
		Bun.sleepSync(250);
		held = heldRefusal(sessionId);
	}
	if (held) fail(held);
	// A new session starts in the home repo; a resume goes back to the listed repo the session registered from.
	const where = resumeFolder(dataDir(), owner, resume ? registered()?.cwd : undefined, repoRoot);
	if (legacyHost) fail(legacyHost);
	// Register first: a live main session of this plan (or project) refuses it (unless --force), and then nothing is started.
	let result: RegistrationResult | undefined;
	updateRegistry(stateDir, (registry) => {
		const request = { registry, sessionId, terminal: null, tmux: { target: name }, ...(where.listed && { cwd: where.folder }), force: flags.includes('--force'), lastActivityOf: (id: string) => transcriptMtime(id) };
		result = activeProjectId ? projectRegistration({ ...request, projectId: activeProjectId }) : planRegistration({ ...request, planId: activePlanId, project: projectOf(dataDir(), activePlanId) || null });
		return result.ok ? result.registry : null;
	});
	// updateRegistry runs the callback once under the registry lock (or throws), so the result is there.
	if (!result) fail('the session registry was not read');
	if (!result.ok) fail(result.error);
	const unsets = serverIdentityUnsets(tmux);
	const made = tmux('new-session', '-d', '-s', name, '-c', where.folder, '-x', '220', '-y', '50', ...(unsets.length ? ['env', ...unsets] : []), CLAUDE, resume ? '--resume' : '--session-id', sessionId, ...extraClaudeArgs);
	if (made.status !== 0) fail(`could not start tmux session ${name}: ${made.stderr?.trim() || made.error?.message || 'unknown error'}`);
	console.log(`started tmux session ${name}: main session ${sessionId} of ${ownerLabel}${resume ? ' (resumed)' : ''}\nAttach: ${attachCommand}   (detach with Ctrl-b d; it keeps running)`);
}

function stop(): void {
	const session = running();
	if (!session) {
		console.log(`not running: tmux session ${name}`);
		return;
	}
	const killed = tmux('kill-session', '-t', `=${session}`);
	if (killed.status !== 0) fail(`could not stop ${session}: ${killed.stderr?.trim()}`);
	console.log(`stopped tmux session ${session} (the registration is kept: start --resume continues the conversation)`);
}

if (command === 'start') start();
else if (command === 'stop') stop();
else if (command === 'restart') {
	stop();
	start();
} else if (command === 'status') {
	const entry = registered();
	const session = running();
	console.log(JSON.stringify({ ...(activeProjectId ? { project: activeProjectId } : { plan: activePlanId }), tmuxSession: session ?? name, running: Boolean(session), sessionId: entry?.sessionId ?? null, tmuxRegistered: Boolean(entry?.tmux) }, null, 2));
} else if (command === 'attach') {
	const session = running();
	if (!session) fail(`tmux session ${name} is not running: ${cliCommand('session')} ${ownerFlag} start`);
	process.exit(spawnSync(TMUX, ['attach-session', '-t', `=${session}`], { stdio: 'inherit' }).status ?? 1);
} else {
	fail('usage: session.ts start [--plan <id> | --project <id>] [--resume] [--force] [-- <claude args>] | status | attach | stop | restart', 2);
}
