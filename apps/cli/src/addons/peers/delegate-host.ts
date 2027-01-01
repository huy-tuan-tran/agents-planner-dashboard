// The terminals `peers.ts delegate` starts a session in, reads and closes: a split pane in Orca, tmux or herdr, or a detached tmux session.
// Every program gets a fixed argv; orca and herdr take the command as one line that shellLine quoted. Only what delegate started is closed.

import { spawnSync } from 'node:child_process';
import { inputBoxName, screenState, turnAboveInput } from '@agent-planner/core/domain/screen-state.ts';
import { terminalClaudeEnv } from '@agent-planner/core/integrations/claude-env.ts';
import { orcaBinary } from '@agent-planner/core/integrations/orca-orchestration.ts';
import { TERMINAL_HANDLE_RE, createHerdrTransport, createOrcaTransport, createTmuxTransport } from '@agent-planner/core/integrations/transports.ts';
import { jsonObject, listField } from '@agent-planner/core/storage/json-fields.ts';
import type { PeerEntry, RunCommand } from '@agent-planner/core/types/sessions.ts';
import { serverIdentityUnsets } from '../../tmux.ts';
import { HERDR_PANE_RE, TMUX_PANE_RE, TMUX_SOCKET_PATH_RE, shellLine, type Host } from './delegate-plan.ts';

const TMUX_SESSION_RE = /^apd-delegate-[0-9a-f]{8}$/;
const TIMEOUT_MS = 20000;
/** A status line, the permission mode and a list of background agents can sit under the input box. */
const MAX_FOOTER_LINES = 12;
const SCREEN_LINES = 60;

const tmuxBin = () => process.env.DASHBOARD_TMUX_BIN || 'tmux';
const herdrBin = () => process.env.DASHBOARD_HERDR_BIN || 'herdr';

const run = (bin: string, args: string[], env: NodeJS.ProcessEnv = process.env) => spawnSync(bin, args, { encoding: 'utf8', timeout: TIMEOUT_MS, env });
const failure = (result: ReturnType<typeof run>): string => (result.error?.message || String(result.stderr).trim() || String(result.stdout).trim() || `exit ${result.status}`).slice(0, 300);
/** tmux never gets the terminal identity of this session: a server this call starts would hand it to every pane. */
const tmux = (socket: string | undefined, args: string[]) => run(tmuxBin(), [...(socket ? ['-S', socket] : []), ...args], terminalClaudeEnv(process.env));
const herdr = (args: string[]) => run(herdrBin(), args);
const orca = (args: string[]) => run(orcaBinary(), args);
const json = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

const runCommand = (call: (args: string[]) => ReturnType<typeof run>): RunCommand => async (args) => {
	const result = call([...args]);
	return { ok: result.status === 0, stdout: String(result.stdout ?? ''), ...(result.status === 0 ? {} : { error: failure(result) }) };
};

export const tmuxAvailable = (): boolean => tmux(undefined, ['-V']).status === 0;

/** What the record keeps of a started pane, for reading and closing it later. */
export interface StartedPane {
	terminal?: string;
	pane?: string;
	socket?: string;
	panePid?: number;
	tmuxSession?: string;
}

export type Started = { ok: true; started: StartedPane } | { ok: false; error: string };

/** The identity variables a new tmux pane would inherit from its server. */
export function paneUnsets(host: Host): string[] {
	if (host.kind !== 'tmux' && host.kind !== 'background') return [];
	const socket = host.kind === 'tmux' ? host.socket : undefined;
	return serverIdentityUnsets((...args) => tmux(socket, args)).filter((word) => word !== '-u');
}

function tmuxStarted(result: ReturnType<typeof run>, extra: StartedPane): Started {
	const [pane = '', pid = ''] = String(result.stdout ?? '').trim().split(' ');
	if (result.status !== 0 || !TMUX_PANE_RE.test(pane)) return { ok: false, error: `tmux made no pane: ${failure(result)}` };
	return { ok: true, started: { ...extra, pane, panePid: Number(pid) || undefined } };
}

const PRINTED = ['-P', '-F', '#{pane_id} #{pane_pid}'];

/** A pane beside the main session's, or a detached session when there is none to split, running `argv` in `folder`. */
export function startPane(host: Host, { folder, argv, tmuxSession }: { folder: string; argv: string[]; tmuxSession: string }): Started {
	if (host.kind === 'tmux') return tmuxStarted(tmux(host.socket, ['split-window', '-d', '-h', '-t', host.pane, '-c', folder, ...PRINTED, ...argv]), { socket: host.socket });
	if (host.kind === 'background') return tmuxStarted(tmux(undefined, ['new-session', '-d', '-s', tmuxSession, '-c', folder, '-x', '220', '-y', '50', ...PRINTED, ...argv]), { tmuxSession });
	if (host.kind === 'herdr') {
		const split = herdr(['pane', 'split', host.pane, '--direction', 'right', '--cwd', folder, '--no-focus']);
		const pane = jsonObject(jsonObject(jsonObject(json(String(split.stdout)))?.result)?.pane)?.pane_id;
		if (split.status !== 0 || typeof pane !== 'string' || !HERDR_PANE_RE.test(pane)) return { ok: false, error: `herdr made no pane: ${failure(split)}` };
		const started = herdr(['pane', 'run', pane, shellLine(argv, folder)]);
		if (started.status === 0) return { ok: true, started: { pane } };
		herdr(['pane', 'close', pane]);
		return { ok: false, error: `herdr did not run the command: ${failure(started)}` };
	}
	const split = orca(['terminal', 'split', '--terminal', host.terminal, '--direction', 'vertical', '--command', shellLine(argv, folder), '--json']);
	const handle = jsonObject(jsonObject(jsonObject(json(String(split.stdout)))?.result)?.split)?.handle;
	if (split.status !== 0 || typeof handle !== 'string' || !TERMINAL_HANDLE_RE.test(handle)) return { ok: false, error: `Orca made no split: ${failure(split)}` };
	const paneId = orcaTerminals()?.find((terminal) => terminal.handle === handle)?.paneId;
	return { ok: true, started: { terminal: handle, ...(paneId ? { pane: paneId } : {}) } };
}

type Presence = 'here' | 'gone' | 'unknown';

/** What tmux and herdr say of a thing that does not exist; any other failure proves nothing. */
const TMUX_GONE_RE = /can't find|no server running|no such file or directory|connection refused/i;
const HERDR_GONE_RE = /not[_ ]found/i;

const goneWhen = (result: ReturnType<typeof run>, gone: RegExp): Presence => (!result.error && gone.test(`${result.stderr} ${result.stdout}`) ? 'gone' : 'unknown');

/** Orca's terminals with their stable pane ids, or null when they cannot be listed. */
function orcaTerminals(): { handle: unknown; paneId: string | null }[] | null {
	const listed = orca(['terminal', 'list', '--json']);
	const terminals = jsonObject(jsonObject(json(String(listed.stdout)))?.result)?.terminals;
	if (listed.status !== 0 || !Array.isArray(terminals)) return null;
	return listField(terminals).map((terminal) => {
		const fields = jsonObject(terminal);
		return { handle: fields?.handle, paneId: typeof fields?.tabId === 'string' && typeof fields.leafId === 'string' ? `${fields.tabId}:${fields.leafId}` : null };
	});
}

/** Whether the start got as far as recording what it made: without that nothing can be looked for, only the background session's name. */
export const paneRecorded = (peer: PeerEntry): boolean => Boolean(peer.delegate?.host === 'orca' ? peer.terminal : peer.delegate?.pane);

/** Ends what a start that failed had already made; it is this call's own, so nothing has to be proven. */
export function endStarted(host: Host, { terminal = '', pane = '', tmuxSession = '' }: StartedPane): void {
	if (host.kind === 'orca') orca(['terminal', 'close', '--terminal', terminal, '--json']);
	else if (host.kind === 'herdr') herdr(['pane', 'close', pane]);
	else if (host.kind === 'tmux') tmux(host.socket, ['kill-pane', '-t', pane]);
	else tmux(undefined, ['kill-session', '-t', `=${tmuxSession}`]);
}

/** For a background start cut off before its pane was recorded: its name was recorded first. */
export function endByName(peer: PeerEntry): void {
	const name = peer.delegate?.tmuxSession;
	if (name && TMUX_SESSION_RE.test(name)) tmux(undefined, ['kill-session', '-t', `=${name}`]);
}

/** Whether the pane delegate started is still there and still the same one; 'gone' only on proof. */
function presence(peer: PeerEntry): Presence {
	const { host, pane, socket, panePid, tmuxSession } = peer.delegate ?? { host: 'background' as const };
	if (!paneRecorded(peer)) return 'unknown';
	if (host === 'orca') {
		const terminals = orcaTerminals();
		if (!terminals || !peer.terminal) return 'unknown';
		// Handles are reissued when Orca restarts; the pane id stays. The record in hand takes the new handle, which reading and closing use.
		const found = terminals.find((terminal) => terminal.handle === peer.terminal) ?? terminals.find((terminal) => terminal.paneId !== null && (terminal.paneId === pane || terminal.paneId === peer.pane));
		if (typeof found?.handle !== 'string') return 'gone';
		peer.terminal = found.handle;
		return 'here';
	}
	if (host === 'herdr') {
		if (!pane || !HERDR_PANE_RE.test(pane)) return 'unknown';
		const got = herdr(['pane', 'get', pane]);
		return got.status === 0 ? 'here' : goneWhen(got, HERDR_GONE_RE);
	}
	if (host === 'background') {
		if (!tmuxSession || !TMUX_SESSION_RE.test(tmuxSession)) return 'unknown';
		const has = tmux(undefined, ['has-session', '-t', `=${tmuxSession}`]);
		return has.status === 0 ? 'here' : goneWhen(has, TMUX_GONE_RE);
	}
	if (!pane || !TMUX_PANE_RE.test(pane) || !socket || !TMUX_SOCKET_PATH_RE.test(socket)) return 'unknown';
	// A pane id is reused after the server restarts; the process it started is not.
	const shown = tmux(socket, ['display-message', '-p', '-t', pane, '#{pane_pid}']);
	if (shown.status !== 0) return goneWhen(shown, TMUX_GONE_RE);
	return String(shown.stdout).trim() === String(panePid) ? 'here' : 'gone';
}

async function screenOf(peer: PeerEntry): Promise<string[] | null> {
	const { host, pane = '', socket = '' } = peer.delegate ?? { host: 'background' as const };
	if (host === 'orca') return createOrcaTransport(runCommand(orca)).screen(peer.terminal ?? '', SCREEN_LINES);
	if (host === 'herdr') return createHerdrTransport(runCommand(herdr)).screen(pane, SCREEN_LINES);
	return createTmuxTransport(runCommand((args) => run(tmuxBin(), args, terminalClaudeEnv(process.env)))).screen({ name: pane, socket }, SCREEN_LINES);
}

export type PaneState = 'gone' | 'dialog' | 'working' | 'idle' | 'unknown';

export async function paneState(peer: PeerEntry): Promise<PaneState> {
	const there = presence(peer);
	if (there !== 'here') return there;
	const lines = await screenOf(peer);
	const state = screenState(lines, { maxFooterLines: MAX_FOOTER_LINES });
	if (state === 'dialog') return 'dialog';
	if (state === 'busy' || turnAboveInput(lines)) return 'working';
	return state === 'idle' ? 'idle' : 'unknown';
}

export type Closed = { ok: true; line: string } | { ok: false; error: string };

export async function closePane(peer: PeerEntry): Promise<Closed> {
	const { host, pane = '', socket, tmuxSession = '', name = '' } = peer.delegate ?? { host: 'background' as const };
	const where = paneName(peer);
	const there = presence(peer);
	if (there === 'gone') return { ok: true, line: `${where} was already gone` };
	if (there === 'unknown') return { ok: false, error: `${where} cannot be read, so nothing shows it is gone: check that ${host === 'background' ? 'tmux' : host} runs and look at it` };
	let result: ReturnType<typeof run>;
	if (host === 'orca') result = orca(['terminal', 'close', '--terminal', peer.terminal ?? '', '--json']);
	else if (host === 'tmux') result = tmux(socket, ['kill-pane', '-t', pane]);
	else if (host === 'background') result = tmux(undefined, ['kill-session', '-t', `=${tmuxSession}`]);
	else {
		// herdr reuses pane ids and gives nothing else to tell its panes apart: the name claude draws above its input line is the proof.
		const lines = await screenOf(peer);
		if (!name || inputBoxName(lines) !== name) return { ok: false, error: `${where} does not show the name ${name}, so it cannot be shown to be the delegated session (the id may name another pane now): look at it, and if the delegated session is still there or has ended in it, close that pane by hand, then run close again` };
		result = herdr(['pane', 'close', pane]);
	}
	return result.status === 0 ? { ok: true, line: `${where} closed` } : { ok: false, error: `${where} was not closed: ${failure(result)}` };
}

export function paneName(peer: PeerEntry): string {
	const { host, pane, tmuxSession } = peer.delegate ?? { host: 'background' as const };
	if (host === 'orca') return `Orca terminal ${peer.terminal}`;
	if (host === 'background') return `tmux session ${tmuxSession}`;
	return `${host} pane ${pane}`;
}
