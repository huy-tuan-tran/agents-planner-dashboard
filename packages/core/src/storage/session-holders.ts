// Which live processes hold a Claude session id: Claude Code keeps one file per process in ~/.claude/sessions/<pid>.json (CLAUDE_CONFIG_DIR
// moves it) naming the session it runs. A file can outlive its process, and its pid can be reused, so a holder counts only while its pid runs
// and its command line names the session (`--session-id <id>` or `--resume <id>`). The chat host refuses to start over a terminal holder with
// it, `session.ts start --resume` refuses a second copy with it, and mainSessionLiveness reads an idle terminal session alive with it.

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { errorCode, readJsonFile } from './fs-safe.ts';
import { objectFields } from './json-fields.ts';

export interface SessionHolder {
	pid: number;
	/** How Claude Code was started: `cli` for a terminal, `sdk-ts` for a chat host's child. */
	entrypoint: string | null;
	/** The folder the process runs in, as its file says. */
	cwd: string | null;
	/** The name SendMessage and the session list know it by. */
	name: string | null;
}

/** Does a process with this pid run? EPERM means it runs under another user. */
export function processRunning(pid: number): boolean {
	// kill(0) and kill(-n) signal a whole process group, which would always "run".
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return errorCode(err) === 'EPERM';
	}
}

const sessionsDir = (env: NodeJS.ProcessEnv): string => path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'sessions');

/** The live processes whose file says they hold this session; their command line is not checked (sessionHeldBy does). */
export function sessionHolders(sessionId: string, env: NodeJS.ProcessEnv = process.env): SessionHolder[] {
	let names: string[] = [];
	try {
		names = readdirSync(sessionsDir(env)).filter((name) => /^\d+\.json$/.test(name));
	} catch {
		return [];
	}
	const holders: SessionHolder[] = [];
	for (const name of names) {
		const entry = objectFields(readJsonFile(path.join(sessionsDir(env), name), null));
		const pid = entry?.pid;
		if (!sessionId || entry?.sessionId !== sessionId || typeof pid !== 'number' || !processRunning(pid)) continue;
		holders.push({ pid, entrypoint: typeof entry.entrypoint === 'string' ? entry.entrypoint : null, cwd: typeof entry.cwd === 'string' ? entry.cwd : null, name: typeof entry.name === 'string' ? entry.name : null });
	}
	return holders;
}

/** Whether the process's command line names this session: a pid from a stale file may have been reused. */
export function commandNamesSession(pid: number, sessionId: string): boolean {
	const ps = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 });
	return ps.status === 0 && Boolean(sessionId) && String(ps.stdout).includes(sessionId);
}

/** The controlling terminal of a process (`ttys004`), or null when it has none or cannot be read. */
export function processTty(pid: number): string | null {
	const ps = spawnSync('ps', ['-o', 'tty=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 });
	const tty = ps.status === 0 ? String(ps.stdout).trim() : '';
	return tty && tty !== '??' && tty !== '?' ? tty : null;
}

/** The processes that hold this session now: a live pid whose command line names it. */
export function sessionHeldBy(sessionId: string, env: NodeJS.ProcessEnv = process.env): SessionHolder[] {
	return sessionHolders(sessionId, env).filter((holder) => commandNamesSession(holder.pid, sessionId));
}

/** Whether a terminal `claude` (not a chat host's child) holds this session now. */
export const terminalHoldsSession = (sessionId: string, env: NodeJS.ProcessEnv = process.env): boolean => sessionHeldBy(sessionId, env).some((holder) => holder.entrypoint !== 'sdk-ts');
