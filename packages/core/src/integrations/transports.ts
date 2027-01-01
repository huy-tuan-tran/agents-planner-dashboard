// How the dashboard types into, and reads from, the main session's terminal. Two transports:
//   orca  the user's Orca setup (`orca terminal ...`), found through the registered pane id / handle
//   tmux  a tmux pane: one the dashboard owns (session.ts start: session "dashboard-<plan>", a project's "dashboard-project_<id>"), or the pane
//         a main session registered from inside its own tmux (--register-main records $TMUX_PANE)
//   herdr a herdr pane (--register-main records $HERDR_PANE_ID, e.g. "w7:p8"); `herdr pane send-text/send-keys/read`
// "auto" (default) tries Orca first when the session was registered from Orca, then tmux, then herdr. Nothing here takes a
// command from a request: every argv is a fixed template plus values validated against the patterns below.

import { withDraft } from '../domain/screen-state.ts';
import { objectFields } from '../storage/json-fields.ts';
import type { CommandResult, KeyName, MainSessionEntry, ResolvedMainSession, ResolvedTerminal, RunCommand, SessionRegistry, TerminalTransport, TmuxTarget, TransportSet, Transports } from '../types/sessions.ts';

export const TERMINAL_HANDLE_RE = /^term_[0-9a-f-]{36}$/;
const PANE_RE = /^[0-9a-f-]{36}:[0-9a-f-]{36}$/;
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
export const TMUX_TARGET_RE = /^(%[0-9]{1,6}|dashboard-(project_)?[a-z0-9][a-z0-9-]{0,40})$/;

// The tmux sessions the dashboard starts itself (apps/cli/session.ts). A plan's is dashboard-<plan>. A project's is dashboard-project_<id>: tmux
// allows `_` in a session name (unlike `.` and `:`) and no plan id holds one (PLAN_ID_RE), so no plan's session can take a project's name.
export const planTmuxSession = (plan: string): string => `dashboard-${plan}`;
export const projectTmuxSession = (project: string): string => `dashboard-project_${project}`;
/** The name a project's session had before the underscore, dashboard-project-<id>: plan "project-<id>" uses it too. */
export const legacyProjectTmuxSession = (project: string): string => `dashboard-project-${project}`;

/**
 * Whose main session runs in the dashboard tmux session `session` (on the default socket): the registry entry that registered it last, or null
 * when none did. Only the old project name has two possible owners, a project and plan "project-<id>"; tmux refuses a second session of one
 * name, so the later registration started the session that runs there now.
 */
export function dashboardSessionHolder(registry: SessionRegistry, session: string): ResolvedMainSession | null {
	const claims: ResolvedMainSession[] = [
		...Object.entries(registry.plans).map(([id, entry]): ResolvedMainSession => ({ owner: { kind: 'plan', id }, entry })),
		...Object.entries(registry.projects).map(([id, entry]): ResolvedMainSession => ({ owner: { kind: 'project', id }, entry })),
	].filter(({ entry }) => entry.tmux?.target === session && !entry.tmux.socket);
	return claims.reduce<ResolvedMainSession | null>((latest, claim) => (!latest || claim.entry.registeredAt > latest.entry.registeredAt ? claim : latest), null);
}

/**
 * The entry as a transport may use it: a dashboard tmux session another owner registered later is not this entry's any more (plan
 * "project-<id>" took over a project's old session name, or the other way round), so its tmux target is dropped.
 */
export function withOwnTmux(registry: SessionRegistry, entry: MainSessionEntry): MainSessionEntry {
	const target = entry.tmux?.target;
	if (!target?.startsWith('dashboard-') || entry.tmux?.socket) return entry;
	if (dashboardSessionHolder(registry, target)?.entry.sessionId === entry.sessionId) return entry;
	const { tmux: _taken, ...rest } = entry;
	return rest;
}

export const TMUX_SOCKET_RE = /^\/[A-Za-z0-9_./-]{1,200}$/;
export const HERDR_PANE_RE = /^w[0-9]{1,6}:p[0-9]{1,6}$/;
export const KEY_NAMES: readonly KeyName[] = ['interrupt', 'escape', 'enter', 'up', 'down', 'left', 'right', 'space', 'tab', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
export const isKeyName = (value: unknown): value is KeyName => KEY_NAMES.some((name) => name === value);

// The arguments each transport sends for a key name. A table has an entry for every KeyName (the type checks it) and nothing falls back to
// Enter: a name that is not an own key of the table is refused by `keyFrom`.
// Orca has no named-key flag: the arrows and Tab are constant raw bytes through --text.
const ORCA_KEY_ARGS: Record<KeyName, string[]> = {
	interrupt: ['--interrupt'], escape: ['--text', '\u001b'], enter: ['--enter'],
	up: ['--text', '\u001b[A'], down: ['--text', '\u001b[B'], right: ['--text', '\u001b[C'], left: ['--text', '\u001b[D'], tab: ['--text', '\t'], space: ['--text', ' '],
	1: ['--text', '1'], 2: ['--text', '2'], 3: ['--text', '3'], 4: ['--text', '4'], 5: ['--text', '5'], 6: ['--text', '6'], 7: ['--text', '7'], 8: ['--text', '8'], 9: ['--text', '9'],
};
// tmux: a fixed key name, or (digits) the character typed literally with -l.
const TMUX_KEYS: Record<KeyName, string[]> = {
	interrupt: ['C-c'], escape: ['Escape'], enter: ['Enter'],
	up: ['Up'], down: ['Down'], left: ['Left'], right: ['Right'], space: ['Space'], tab: ['Tab'],
	1: ['-l', '--', '1'], 2: ['-l', '--', '2'], 3: ['-l', '--', '3'], 4: ['-l', '--', '4'], 5: ['-l', '--', '5'], 6: ['-l', '--', '6'], 7: ['-l', '--', '7'], 8: ['-l', '--', '8'], 9: ['-l', '--', '9'],
};
// herdr: the names are best-known and not verified against a real herdr (specs/core/terminal-and-chat.md, "Peer sessions").
const HERDR_KEYS: Record<KeyName, string> = {
	interrupt: 'ctrl+c', escape: 'esc', enter: 'enter', up: 'up', down: 'down', left: 'left', right: 'right', space: 'space', tab: 'tab',
	1: '1', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9',
};

const refusedKey = (name: unknown): CommandResult => ({ ok: false, stdout: '', error: `${String(name).slice(0, 40)} is not a key the dashboard presses` });
// An own key of the table only: `__proto__` and `toString` are not keys.
const keyFrom = <Value>(table: Record<KeyName, Value>, name: unknown): Value | null => (isKeyName(name) && Object.hasOwn(table, name) ? table[name] : null);

const jsonOf = (stdout: string): unknown => {
	try {
		return JSON.parse(stdout);
	} catch {
		return null;
	}
};
const cleanLines = (text: unknown) => {
	const lines = String(text).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').split('\n').map((line) => line.replace(CONTROL_RE, '').trimEnd());
	while (lines.length > 1 && lines.at(-1) === '') lines.pop();
	return lines;
};

// Types a message of one or more lines. Claude Code turns a backslash right before Enter into a new line in its input box (the way that works in every
// terminal, with no paste mode to rely on), so each line but the last is typed, then "\\", then Enter; the last line is typed and Enter submits. A line that
// fails stops the message before the final Enter, so a half-typed message is never submitted. `submit` is that final Enter (`leaveTyped` for none).
async function typeLines(text: string, type: (line: string) => Promise<CommandResult>, enter: () => Promise<CommandResult>, submit: () => Promise<CommandResult> = enter): Promise<CommandResult> {
	const lines = text.split('\n');
	for (const [index, line] of lines.entries()) {
		const typed = line ? await type(line) : { ok: true, stdout: '' };
		if (!typed.ok) return typed;
		if (index === lines.length - 1) break;
		const joined = await type('\\');
		if (!joined.ok) return joined;
		const pressed = await enter();
		if (!pressed.ok) return pressed;
	}
	return submit();
}

const leaveTyped = async (): Promise<CommandResult> => ({ ok: true, stdout: '' });

/** An Orca terminal from `orca terminal list`, once its handle is known to be one. Its other fields are as Orca sent them. */
type OrcaTerminal = Record<string, unknown> & { handle: string };

// `run(args)` -> { ok, stdout } runs `orca <args>`.
export function createOrcaTransport(run: RunCommand): TerminalTransport<string> {
	const send = (handle: string, extra: string[]) => run(['terminal', 'send', '--terminal', handle, ...extra, '--json']);
	return {
		name: 'orca',
		// Orca handles go stale when Orca restarts, so the saved handle is only a hint. The pane id
		// (ORCA_AGENT_PANE: <tab id>:<leaf id>) names the same pane across runs.
		async resolve(entry) {
			const listed = await run(['terminal', 'list', '--json']);
			if (!listed.ok) return { error: 'could not reach Orca (is it running?)' };
			const terminals = objectFields(objectFields(jsonOf(listed.stdout))?.result)?.terminals;
			if (!Array.isArray(terminals)) return { error: 'could not read the terminal list from Orca' };
			const usable = terminals.flatMap((terminal: unknown): OrcaTerminal[] => {
				const fields = objectFields(terminal);
				const handle = fields?.handle;
				return fields && typeof handle === 'string' && TERMINAL_HANDLE_RE.test(handle) ? [{ ...fields, handle }] : [];
			});
			const byPane = PANE_RE.test(entry.pane ?? '') ? usable.find((t) => `${t.tabId}:${t.leafId}` === entry.pane) : null;
			const byHandle = usable.find((t) => t.handle === entry.terminal);
			// Last resort for sessions registered before panes were saved: a pane whose recent output names the session.
			const bySession = usable.filter((t) => String(t.preview ?? '').includes(String(entry.sessionId)));
			const found = byPane ?? byHandle ?? (bySession.length === 1 ? bySession[0] : null);
			if (!found) return { error: 'the main session terminal was not found in Orca (its handle is stale): run `remind.ts --register-main` again from that terminal' };
			if (found.writable === false) return { error: 'the main session terminal is not writable' };
			return { target: found.handle };
		},
		send: (handle, text) => (text.includes('\n') ? typeLines(text, (line) => send(handle, ['--text', line]), () => send(handle, ['--enter'])) : send(handle, ['--text', text, '--enter'])),
		type: (handle, text) => typeLines(text, (line) => send(handle, ['--text', line]), () => send(handle, ['--enter']), leaveTyped),
		enter: (handle) => send(handle, ['--enter']),
		async key(handle, name) {
			const args = keyFrom(ORCA_KEY_ARGS, name);
			return args ? send(handle, args) : refusedKey(name);
		},
		async screen(handle, limit = 40) {
			const result = await run(['terminal', 'read', '--terminal', handle, '--screen', '--limit', String(limit), '--json']);
			if (!result.ok) return null;
			const terminal = objectFields(objectFields(objectFields(jsonOf(result.stdout))?.result)?.terminal);
			const draft = typeof terminal?.draft === 'string' ? cleanLines(terminal.draft).join('\n') : '';
			const lines = Array.isArray(terminal?.tail) ? cleanLines(terminal.tail.join('\n')) : [];
			// Orca's raw accumulated output, given where no screen could be rendered: it shows no input box even when there is one.
			if (terminal?.source === 'screen-unavailable' || terminal?.source === 'stream') return Object.assign(lines, { unrendered: { draft } });
			return Array.isArray(terminal?.tail) ? withDraft(lines, draft) : [];
		},
	};
}

// `run(args)` -> { ok, stdout } runs `tmux <args>`. entry.tmux = { target, socket? }.
export function createTmuxTransport(run: RunCommand): TerminalTransport<TmuxTarget> {
	const base = (target: TmuxTarget) => (target.socket ? ['-S', target.socket] : []);
	const keys = (target: TmuxTarget, ...extra: string[]) => run([...base(target), 'send-keys', '-t', target.name, ...extra]);
	return {
		name: 'tmux',
		async resolve(entry) {
			const tmux = entry.tmux;
			if (!tmux || !TMUX_TARGET_RE.test(tmux.target ?? '') || (tmux.socket && !TMUX_SOCKET_RE.test(tmux.socket))) return { error: 'no usable tmux target is registered for the main session' };
			const target = { name: tmux.target, socket: tmux.socket || '' };
			const alive = await run([...base(target), 'display-message', '-p', '-t', target.name, '#{pane_id}']);
			if (!alive.ok) return { error: `the tmux pane ${target.name} is not running (start it with session.ts start)` };
			return { target };
		},
		// -l: the text is typed literally (no key-name parsing); `--` keeps a leading "-" from being an option.
		send: (target, text) => typeLines(text, (line) => keys(target, '-l', '--', line), () => keys(target, 'Enter')),
		type: (target, text) => typeLines(text, (line) => keys(target, '-l', '--', line), () => keys(target, 'Enter'), leaveTyped),
		enter: (target) => keys(target, 'Enter'),
		async key(target, name) {
			const press = keyFrom(TMUX_KEYS, name);
			return press ? keys(target, ...press) : refusedKey(name);
		},
		async screen(target, limit = 40) {
			const result = await run([...base(target), 'capture-pane', '-p', '-t', target.name, '-S', `-${Math.min(Math.max(limit, 1), 200)}`]);
			return result.ok ? cleanLines(result.stdout) : null;
		},
	};
}

// `run(args)` -> { ok, stdout } runs `herdr <args>`. entry.herdr = { pane: "w7:p8" }. The key names are herdr's own
// (`esc`, `ctrl+c`, `enter`). Reading is tolerant about the JSON shape: the first text-like field wins, plain text works too.
export function createHerdrTransport(run: RunCommand): TerminalTransport<string> {
	const keys = (pane: string, ...names: string[]) => run(['pane', 'send-keys', pane, ...names]);
	const textOf = (value: unknown): string | null => {
		if (typeof value === 'string') return value;
		if (Array.isArray(value)) return value.map((item: unknown) => (typeof item === 'string' ? item : textOf(item) ?? '')).join('\n');
		const fields = objectFields(value);
		if (fields) {
			for (const key of ['text', 'output', 'content', 'screen', 'lines', 'tail']) {
				const found = key in fields ? textOf(fields[key]) : null;
				if (found !== null && found !== '') return found;
			}
			for (const inner of Object.values(fields)) {
				const found = textOf(inner);
				if (found) return found;
			}
		}
		return null;
	};
	return {
		name: 'herdr',
		async resolve(entry) {
			const pane = entry.herdr?.pane;
			if (pane === undefined || !HERDR_PANE_RE.test(pane)) return { error: 'no usable herdr pane is registered for the main session' };
			const alive = await run(['pane', 'get', pane]);
			if (!alive.ok) return { error: `the herdr pane ${pane} is not available (is herdr running?)` };
			return { target: pane };
		},
		send: (pane, text) => typeLines(text, (line) => run(['pane', 'send-text', pane, line]), () => keys(pane, 'enter')),
		type: (pane, text) => typeLines(text, (line) => run(['pane', 'send-text', pane, line]), () => keys(pane, 'enter'), leaveTyped),
		enter: (pane) => keys(pane, 'enter'),
		async key(pane, name) {
			const press = keyFrom(HERDR_KEYS, name);
			return press ? keys(pane, press) : refusedKey(name);
		},
		async screen(pane, limit = 40) {
			const result = await run(['pane', 'read', pane, '--source', 'visible', '--lines', String(Math.min(Math.max(limit, 1), 200))]);
			if (!result.ok) return null;
			let parsed: unknown = null;
			try {
				parsed = JSON.parse(result.stdout);
			} catch {
				// plain text output
			}
			return cleanLines(textOf(objectFields(parsed)?.result ?? parsed) ?? result.stdout);
		},
	};
}

// -> { resolve(entry) -> { transport, target } | { error } }
export function createTransports({ orca, tmux, herdr, mode = 'auto' }: TransportSet): Transports {
	return {
		mode,
		async resolve(entry): Promise<ResolvedTerminal> {
			if (!entry?.sessionId) return { error: 'no main session is registered for this plan' };
			const wantsOrca = mode === 'orca' || (mode === 'auto' && (!entry.tmux && !entry.herdr ? true : entry.terminal || entry.pane));
			const wantsTmux = mode === 'tmux' || (mode === 'auto' && entry.tmux);
			const wantsHerdr = mode === 'herdr' || (mode === 'auto' && entry.herdr);
			const errors: string[] = [];
			const candidates: [unknown, TerminalTransport | undefined][] = [[wantsOrca, orca], [wantsTmux, tmux], [wantsHerdr, herdr]];
			for (const [wanted, transport] of candidates) {
				if (!wanted || !transport) continue;
				const found = await transport.resolve(entry);
				if (!('error' in found)) return { transport, target: found.target };
				errors.push(found.error);
			}
			return { error: errors.join('; ') || 'the main session has no terminal registered: run `remind.ts --register-main` from its terminal (Orca, tmux or herdr) or start it with `session.ts start`' };
		},
	};
}
