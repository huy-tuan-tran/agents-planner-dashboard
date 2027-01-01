// The chat host's files and the JSON-lines protocol on its socket, shared by the host process (host.ts) and the server's side (client.ts).
// One host runs per owner, the root plan or the project whose main session it runs, keyed `plan:<id>` or `project:<id>` (chatHostKey in
// packages/core/src/integrations/daemon.ts), under the runtime folder:
//   chat-hosts/<key>.json   the host's record: its pid while it runs, the session, the epoch, the permission mode and model, its state
//   chat-hosts/<key>.sock   a Unix socket (0600), one JSON message per line each way
//   chat-hosts/<key>.log    the host's stdout and stderr
// A host started before hosts had owners used the bare root plan id as its key; its record is still read (readChatHostRecord) and its socket
// still reached (client.ts) until it stops.
// Bun binds and connects Unix sockets past the 104-byte sun_path limit, so the long data-folder path is used as is.

import path from 'node:path';
import { chatHostKey, chatHostsDir, legacyChatHostKey } from '@agent-planner/core/integrations/daemon.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import { readJsonFile } from '@agent-planner/core/storage/fs-safe.ts';
import { CHAT_SESSION_COMMANDS, TERMINAL_ONLY_COMMANDS } from '@agent-planner/core/domain/slash-commands.ts';
import type { MainSessionOwner } from '@agent-planner/core/types/sessions.ts';
import type { ChatHostState, ChatHostStatus, ChatPermissionMode, ChatPrompt, ChatPromptAnswer, ChatPromptDecision, ChatRow } from '../../../types.ts';

/** The permission modes the page may set (plan decision 2): never bypassPermissions. */
export const PERMISSION_MODES: readonly ChatPermissionMode[] = ['default', 'plan', 'acceptEdits', 'auto'];
export const isPermissionMode = (value: unknown): value is ChatPermissionMode => PERMISSION_MODES.some((mode) => mode === value);
export const ENDED_STATES: readonly ChatHostState[] = ['stopped', 'taken-over', 'crashed'];

/** The session's mode as the host keeps it: the last mode the page may set, and any other mode `claude` reports (shown, never offered). */
export interface ChatModeState {
	mode: ChatPermissionMode;
	reportedMode: string | null;
}

const REPORTED_MODE_RE = /^[A-Za-z]{1,40}$/;

/**
 * The mode after `claude` reports one (system/init on every turn, system/status when it changes: a plan approval, EnterPlanMode): a mode the
 * page may set becomes the host's; any other (bypassPermissions, dontAsk) is only recorded as reported. Anything that is not a mode name
 * changes nothing.
 */
export function followReportedMode(current: ChatModeState, reported: unknown): ChatModeState {
	if (isPermissionMode(reported)) return { mode: reported, reportedMode: null };
	if (typeof reported === 'string' && REPORTED_MODE_RE.test(reported)) return { mode: current.mode, reportedMode: reported };
	return current;
}

// The host's status and its parts are page-facing, so they live in ../types.ts; they are re-exported here for the host and its client.
export type { ChatAccount, ChatCommandHint, ChatHostState, ChatHostStatus, ChatModelChoice, ChatPermissionMode } from '../../../types.ts';

/** chat-hosts/<key>.json. `owner` is the host's key; `pid` is null once the host has exited; `reason` says why it ended or never started. */
export interface ChatHostRecord {
	pid: number | null;
	owner: string;
	sessionId: string;
	epoch: string;
	mode: ChatPermissionMode;
	model: string | null;
	state: ChatHostState;
	reason?: string;
	updatedAt: string;
}

/** An image sent with a message: its media type and its bytes in base64. */
export interface ChatImageBlock {
	mediaType: string;
	data: string;
}

/** How a message to the session ended: replayed by `claude` (delivered), written but not yet taken (queued), or not written (failed). */
export type ChatDeliveryState = 'delivered' | 'queued' | 'failed';

/** Server -> host. Every command but `hello` carries an id its reply echoes. */
export type HostCommand =
	| { type: 'hello'; since: number; epoch: string }
	| { type: 'deliver'; id: string; text: string; confirmMs?: number; images?: ChatImageBlock[]; tracePlan?: string }
	| { type: 'interrupt'; id: string }
	| { type: 'stop'; id: string }
	| { type: 'set-mode'; id: string; mode: ChatPermissionMode }
	| { type: 'set-model'; id: string; model: string }
	| { type: 'set-effort'; id: string; effort: string }
	// `plan` names the host the card is for, as the host keys itself: its owner key (a host from before owners: its plan id).
	| { type: 'prompt-answer'; id: string; promptId: string; plan: string; epoch: string; decision: ChatPromptDecision; answers?: Record<string, ChatPromptAnswer>; feedback?: string };

/**
 * A refused prompt answer says why: `settled` (answered, closed, or not this run's card) or `invalid` (the answer does not fit the card).
 * `traced`: the host wrote the delivery's chat.send line itself (a `deliver` that named its `tracePlan`), so the server must not write another.
 */
export type HostReply = { type: 'reply'; id: string; ok: true; delivery?: { state: Exclude<ChatDeliveryState, 'failed'>; uuid: string }; traced?: true } | { type: 'reply'; id: string; ok: false; error: string; code?: 'settled' | 'invalid'; traced?: true };

/** Host -> server. `rows` with `reset` replaces every row the server kept for this epoch; `prompts` is every open card, sent whole on each change. */
export type HostEvent = { type: 'status'; status: ChatHostStatus } | { type: 'rows'; epoch: string; reset: boolean; rows: ChatRow[] } | { type: 'prompts'; epoch: string; prompts: ChatPrompt[] } | HostReply;

export interface ChatHostPaths {
	dir: string;
	record: string;
	socket: string;
	log: string;
	/** Held while a host starts, so two starts of one owner cannot both pass the checks. */
	lock: string;
}

export { chatHostsDir };

/**
 * The key of a project's Brainstorm session (specs/core/terminal-and-chat.md, "The Brainstorm session"): `ask:<project>`, beside the project's own `project:<id>`.
 * It is no owner of a main session, so nothing that walks the registry (the cap, the stale clean-up, the reconnect) ever reaches it.
 */
export const askHostKey = (projectId: string): string => `ask:${projectId}`;

/** The files of the host keyed `key` (an owner key, or a legacy host's plan id). */
export function chatHostPaths(stateDir: string, key: string): ChatHostPaths {
	const dir = chatHostsDir(stateDir);
	return { dir, record: path.join(dir, `${key}.json`), socket: path.join(dir, `${key}.sock`), log: path.join(dir, `${key}.log`), lock: path.join(dir, `.${key}.lock`) };
}

const CHAT_STATES: readonly ChatHostState[] = ['starting', 'working', 'waiting', 'idle', 'stopped', 'taken-over', 'crashed'];

/** The record of the owner's host: its own, else (a plan's) the one a host from before owners left. null when neither is a record. */
export function readChatHostRecord(stateDir: string, owner: MainSessionOwner): ChatHostRecord | null {
	const own = readChatHostRecordAt(stateDir, chatHostKey(owner));
	if (own) return own;
	const legacy = legacyChatHostKey(owner);
	const old = legacy === null ? null : readChatHostRecordAt(stateDir, legacy);
	return old && { ...old, owner: chatHostKey(owner) };
}

/** chat-hosts/<key>.json as the host wrote it, or null when it is missing or not a record. */
export function readChatHostRecordAt(stateDir: string, key: string): ChatHostRecord | null {
	const fields = objectFields(readJsonFile(chatHostPaths(stateDir, key).record, null));
	if (!fields || typeof fields.sessionId !== 'string' || typeof fields.epoch !== 'string') return null;
	const state = CHAT_STATES.find((known) => known === fields.state) ?? 'stopped';
	return {
		pid: typeof fields.pid === 'number' && Number.isInteger(fields.pid) ? fields.pid : null,
		owner: key,
		sessionId: fields.sessionId,
		epoch: fields.epoch,
		mode: isPermissionMode(fields.mode) ? fields.mode : 'default',
		model: typeof fields.model === 'string' ? fields.model : null,
		state,
		...(typeof fields.reason === 'string' && { reason: fields.reason }),
		updatedAt: typeof fields.updatedAt === 'string' ? fields.updatedAt : '',
	};
}

// Commands that change the session's id or settings, or need the terminal's own screens: a chat session refuses them (the built-in list in
// core, domain/slash-commands.ts, marks them, and the page reads the same list). /clear and /resume are refused as a message too, though the
// page runs them itself (CHAT_SESSION_COMMANDS: routes/chat-host.ts). The server answers 400 before it sends; the host refuses them too,
// whoever delivers.
export { TERMINAL_ONLY_COMMANDS, CHAT_SESSION_COMMANDS };

/** The slash command a message starts with, as typed (`/config`), when a chat session must refuse it as a message; else null. */
export function terminalOnlyCommand(text: string): string | null {
	const name = /^\s*\/([A-Za-z][\w-]*)/.exec(text)?.[1]?.toLowerCase();
	return name && (TERMINAL_ONLY_COMMANDS.includes(name) || CHAT_SESSION_COMMANDS.includes(name)) ? `/${name}` : null;
}

export const terminalOnlyError = (command: string): string =>
	CHAT_SESSION_COMMANDS.includes(command.slice(1)) ? `${command} is run by the chat box, not sent as a message: send ${command} alone from the chat box` : `${command} needs a terminal: use Continue in terminal`;

// --- the chat.send trace line ---------------------------------------------------------------------------------------------
// The host writes it once the delivery's outcome is known, because the host outlives a dashboard restart that cuts the route's wait for that
// outcome. The route writes it only when the host never answered (unreachable, gone, or a reply without `traced`).

// The route puts the recorded id of the user's message on a last line (`[your message id m_...]`); the trace line quotes the user's words only.
const ID_LINE = /\n\n\[your message id m_[0-9a-z]{9,16}\]$/;

/** The message as the trace line and the activity feed quote it: its first 60 characters (without the id line), and how many images went with it. */
export const chatSendPreview = (text: string, imageCount: number): string => {
	const words = text.replace(ID_LINE, '');
	return `${words.length > 60 ? `${words.slice(0, 60)}...` : words}${imageCount ? ` (+${imageCount} image${imageCount === 1 ? '' : 's'})` : ''}`;
};

export const chatSendAction = (state: ChatDeliveryState): string => (state === 'failed' ? 'chat.send.failed' : 'chat.send');

export const chatSendDetail = (sessionId: string, preview: string, state: ChatDeliveryState): string => `-> chat session ${sessionId.slice(0, 8)}: "${preview.replace(/\n/g, ' ')}" (${state})`.slice(0, 190);

/** The slash command a delivered message starts with (`/compact`), traced as chat.command; else null. */
export const slashCommandOf = (text: string): string | null => /^\s*(\/[A-Za-z][\w-]*)/.exec(text)?.[1]?.slice(0, 60) ?? null;

// A command line holds a message with up to 4 images of 5 MB (base64); a rows line can hold a whole log on reconnect.
// Claude Code refuses an image whose base64 is over 5 MB (it measures the base64, not the bytes), and a refused image stays in the
// conversation, failing every later turn. So an attached image may be at most 5 MiB of base64: 3,932,160 bytes (3.75 MB).
export const IMAGE_BASE64_MAX = 5 * 1024 * 1024;
export const IMAGE_MAX_BYTES = (IMAGE_BASE64_MAX / 4) * 3;
export const MAX_COMMAND_LINE = 32 * 1024 * 1024;
export const MAX_EVENT_LINE = 64 * 1024 * 1024;

export const encodeLine = (message: HostCommand | HostEvent): string => `${JSON.stringify(message)}\n`;

/**
 * Splits a byte stream into JSON values, one per line. A line longer than `maxLine` throws, so the caller drops a peer that never ends a
 * line; a line that is not JSON is skipped.
 */
export class JsonLineReader {
	#buffer = '';
	readonly #maxLine: number;

	constructor(maxLine: number) {
		this.#maxLine = maxLine;
	}

	push(chunk: string): unknown[] {
		this.#buffer += chunk;
		const values: unknown[] = [];
		for (let newline = this.#buffer.indexOf('\n'); newline !== -1; newline = this.#buffer.indexOf('\n')) {
			const line = this.#buffer.slice(0, newline);
			this.#buffer = this.#buffer.slice(newline + 1);
			if (!line.trim()) continue;
			try {
				values.push(JSON.parse(line));
			} catch {
				// not JSON: skipped
			}
		}
		if (this.#buffer.length > this.#maxLine) throw new Error('a line over the size cap');
		return values;
	}
}
