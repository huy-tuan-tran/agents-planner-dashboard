// The chat engine's part of the page, with no DOM: the status line (state, mode, model, login, cost), the mode and model selectors, the `/`
// hints, the images waiting for the next message, and the alerts for prompt cards that wait on you (the count in the tab title, the banner,
// the header chip, the plan card mark, the desktop notification).

import { ASK_EFFORTS, ASK_MODELS, isAskEffort, isAskModel, type AskSettings } from '@agent-planner/core/domain/ask-settings.ts';
import { TERMINAL_ONLY_COMMANDS } from '@agent-planner/core/domain/slash-commands.ts';
import { pageQueryOf } from '../lib/page-ref.ts';
import type { ChatCommandHint, ChatEngineInfo, ChatHostState, ChatHostStatus, ChatPermissionMode, ChatPrompt, MainSessionInfo } from '../lib/types.ts';
import { url } from '../lib/base.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';
import { formatClock } from '../lib/format.ts';

// --- the session's state ----------------------------------------------------------------------------------------------

const STATE_LABELS: Record<ChatHostState, string> = {
	starting: 'starting',
	working: 'working',
	waiting: 'waiting on you',
	idle: 'idle',
	stopped: 'stopped',
	'taken-over': 'taken over by a terminal',
	crashed: 'crashed',
};

export const chatStateLabel = (state: ChatHostState): string => STATE_LABELS[state];

/** States in which the host process still runs: the session can be stopped, and messages reach it. */
const RUNNING_STATES: readonly ChatHostState[] = ['starting', 'working', 'waiting', 'idle'];

export const isRunningChat = (main: Pick<MainSessionInfo, 'state' | 'chatState'>): boolean => main.state === 'alive' && main.chatState !== undefined && RUNNING_STATES.includes(main.chatState);

/** The running chat session's host, when this plan's main session is one. */
export const runningHost = (engine: ChatEngineInfo | null): ChatHostStatus | null => (engine?.engine === 'chat' ? engine.host : null);

// --- status line ----------------------------------------------------------------------------------------------------------

export const MODE_LABELS: Record<ChatPermissionMode, string> = { default: 'Default', acceptEdits: 'Accept edits', plan: 'Plan mode', auto: 'Auto' };
/** The mode as the status line names it, where it stands beside the model. */
const STATUS_MODE_LABELS: Record<ChatPermissionMode, string> = { default: 'Default mode', acceptEdits: 'Accept edits', plan: 'Plan mode', auto: 'Auto mode' };
/** Modes `claude` may report that the page never sets or offers; another unknown name shows as it came. */
const REPORTED_MODE_LABELS: Record<string, string> = { bypassPermissions: 'Bypass permissions', dontAsk: "Don't ask" };

/** A mode the page may not set, as `claude` reported it (ChatHostStatus.reportedMode). */
export const reportedModeLabel = (reported: string): string => REPORTED_MODE_LABELS[reported] ?? `${reported} mode`;

/** The mode the session runs in, as the status line names it: a reported mode the page may not set wins over the last one it set. */
export const statusModeLabel = (host: Pick<ChatHostStatus, 'mode' | 'reportedMode'>): string => (host.reportedMode ? reportedModeLabel(host.reportedMode) : STATUS_MODE_LABELS[host.mode]);

const PROVIDER_LABELS: Record<string, string> = { firstParty: 'Claude', bedrock: 'Bedrock', vertex: 'Vertex', foundry: 'Foundry' };

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * "Claude Team login" from `accountInfo()`, plus the API key source only when there is one; never the email (plan decision 6). The
 * subscription may already name the provider ("Claude Team"), so the provider is added only when it does not.
 */
export function loginText(host: Pick<ChatHostStatus, 'account' | 'apiKeySource'>): string {
	const provider = host.account.apiProvider ? (PROVIDER_LABELS[host.account.apiProvider] ?? host.account.apiProvider) : 'Claude';
	const subscription = host.account.subscriptionType ? capitalized(host.account.subscriptionType) : '';
	const name = !subscription ? provider : subscription.toLowerCase().startsWith(provider.toLowerCase()) ? subscription : `${provider} ${subscription}`;
	const key = host.apiKeySource ? ` (API key from ${host.apiKeySource})` : '';
	return `${name} login${key}`;
}

export const costText = (costUsd: number): string => `$${costUsd.toFixed(2)} since start`;

/** The model the session runs: the one it was switched to, else the session's own "default" choice when it offers one. */
export const currentModel = (host: Pick<ChatHostStatus, 'model' | 'models'>): string | null => host.model ?? (host.models.some((choice) => choice.value === 'default') ? 'default' : null);

/** The model as the selector names it: its display name when the session offers it. */
export function modelLabel(host: Pick<ChatHostStatus, 'model' | 'models'>): string {
	const model = currentModel(host);
	if (!model) return 'default model';
	return host.models.find((choice) => choice.value === model)?.displayName ?? model;
}

/** The line above the log for a running chat session: "Chat session 0123abcd: working · Accept edits · Opus · Claude Team login · $0.42 since start". */
export function engineStatusText(host: ChatHostStatus): string {
	const state = `${chatStateLabel(host.state)}${host.reason ? ` (${host.reason})` : ''}`;
	return [`Chat session ${host.sessionId.slice(0, 8)}: ${state}`, statusModeLabel(host), modelLabel(host), loginText(host), costText(host.costUsd)].join(' · ');
}

/** The line for a chat session that has ended (stopped, taken over, crashed); the command that continues it in a terminal shows under it. */
export function endedStatusText(engine: Pick<ChatEngineInfo, 'ended'>, session: string): string {
	const ended = engine.ended;
	const state = ended ? `${chatStateLabel(ended.state)}${ended.reason ? ` (${ended.reason})` : ''}` : 'not running';
	return `Chat session ${session}: ${state}.`;
}

export const CONTINUE_IN_TERMINAL = 'Continue in a terminal:';

// --- mode and model selectors -------------------------------------------------------------------------------------------

/** The modes the selector offers, in order: auto only where the model supports it (or while it is the mode already). */
export function modeChoices(host: Pick<ChatHostStatus, 'mode' | 'autoAvailable'>): { value: ChatPermissionMode; label: string }[] {
	const modes: ChatPermissionMode[] = ['default', 'acceptEdits', 'plan'];
	if (host.autoAvailable || host.mode === 'auto') modes.push('auto');
	return modes.map((value) => ({ value, label: MODE_LABELS[value] }));
}

/** The selector's value: empty (its disabled entry naming the reported mode) while `claude` reports a mode the page may not set. */
export const selectedMode = (host: Pick<ChatHostStatus, 'mode' | 'reportedMode'>): ChatPermissionMode | '' => (host.reportedMode ? '' : host.mode);

export const AUTO_CONFIRM_TEXT = 'Auto mode lets Claude run tools without asking you first. Switch to auto?';

/** The models the selector offers; the current one stays listed even when the session no longer offers it. */
export function modelChoices(host: Pick<ChatHostStatus, 'model' | 'models'>): { value: string; label: string }[] {
	const choices = host.models.map((choice) => ({ value: choice.value, label: choice.displayName }));
	const model = currentModel(host);
	if (model && !choices.some((choice) => choice.value === model)) choices.unshift({ value: model, label: model });
	return choices;
}

// --- `/` hints ------------------------------------------------------------------------------------------------------------

// Commands a chat session refuses (they change the session id or its settings): core's list, which the server's protocol.ts reads too.
// The server refuses them whatever the page shows.
const HINTS_SHOWN = 8;

export interface CommandHint {
	/** The command as typed, with its slash. */
	command: string;
	description: string;
	argumentHint: string;
	/** It needs a terminal: shown, but picking it does not fill the box. Never set for a terminal session, which is the terminal. */
	terminalOnly: boolean;
	/** What typing it does, when the list says (a terminal session's does). */
	kind: ChatCommandHint['kind'] | null;
}

export const USE_A_TERMINAL = 'use a terminal';

/** What a terminal session's hint says besides its description. A menu is finished in the terminal: the dashboard presses no Enter for it. */
export const hintKindNote = (hint: Pick<CommandHint, 'kind'>): string => (hint.kind === 'menu' ? 'menu: finish it in the terminal' : hint.kind === 'session' ? 'starts another session' : '');

/** The list of a terminal session: GET /api/chat/commands for the page. */
export const commandsUrl = (plan: string): string => url(`/api/chat/commands?${pageQueryOf(plan)}`);

/**
 * The hints for a draft that is a command being typed (a slash and a name, nothing after it): the session's commands whose name starts with
 * what was typed, the ones that need a terminal last. None for any other draft.
 * `inTerminal` is a terminal session's list: nothing is terminal-only there (it is the terminal), and each hint keeps its kind.
 */
export function commandHints(draft: string, commands: readonly ChatCommandHint[], inTerminal = false): CommandHint[] {
	const typed = /^\/([\w:-]*)$/.exec(draft)?.[1]?.toLowerCase();
	if (typed === undefined) return [];
	const hints = commands
		.map((command) => {
			const name = command.name.replace(/^\//, '');
			return { command: `/${name}`, description: command.description, argumentHint: command.argumentHint, terminalOnly: !inTerminal && TERMINAL_ONLY_COMMANDS.includes(name.toLowerCase()), kind: command.kind ?? null };
		})
		.filter((hint) => hint.command.slice(1).toLowerCase().startsWith(typed));
	return [...hints.filter((hint) => !hint.terminalOnly), ...hints.filter((hint) => hint.terminalOnly)].slice(0, HINTS_SHOWN);
}

/** What picking a hint puts in the box: the command and a space, ready for its arguments. It never sends. */
export const filledDraft = (hint: CommandHint): string => `${hint.command} `;

/** The hint the arrow keys move to, wrapping at both ends. */
export const steppedHint = (index: number, step: 1 | -1, count: number): number => (count === 0 ? 0 : (index + step + count) % count);

// --- /clear and /resume in a chat session -------------------------------------------------------------------------------
// The page runs them itself instead of sending them (the server refuses them as a message): /clear starts a fresh chat session, /resume opens
// a picker of the repo's earlier conversations. Each is the user's own send, then click.

/** The chat session command a draft is, as the whole message (the space a hint leaves is fine); null for any other draft. */
export function chatSessionCommand(draft: string): 'clear' | 'resume' | null {
	const name = /^\s*\/(clear|resume)\s*$/i.exec(draft)?.[1]?.toLowerCase();
	return name === 'clear' || name === 'resume' ? name : null;
}

export const clearUrl = (): string => url('/api/chat/clear');
export const resumeConversationUrl = (): string => url('/api/chat/resume-conversation');
export const conversationsUrl = (plan: string): string => url(`/api/chat/conversations?${pageQueryOf(plan)}`);

/** One earlier conversation, as GET /api/chat/conversations lists it (apps/server/src/addons/chat-engine/chat-host/conversations.ts). */
export interface ChatConversation {
	sessionId: string;
	firstPrompt: string;
	at: string;
}

export interface ChatConversationsReply {
	conversations: ChatConversation[];
	current: string | null;
}

/** The picker's line for a conversation: its id, when it last changed and its first prompt; rendered as text. */
export function conversationLabel(conversation: ChatConversation, current: string | null, time: (iso: string) => string = formatClock): string {
	const parts = [conversation.sessionId.slice(0, 8), time(conversation.at), conversation.firstPrompt || '(no prompt)'];
	if (conversation.sessionId === current) parts.push('running now');
	return parts.join(' · ');
}

// --- images for the next message ------------------------------------------------------------------------------------------

export const ATTACH_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
// A hand copy of apps/server/src/addons/chat-engine/chat-host/protocol.ts IMAGE_MAX_BYTES: 5 MiB of base64, the most Claude Code takes for one image.
export const ATTACH_MAX_BYTES = 3_932_160;
export const ATTACH_MAX_COUNT = 4;
// A hand copy of apps/server/src/routes/terminal.ts CHAT_ATTACH_MIN_GAP_MS: the page waits this long between two uploads.
export const ATTACH_MIN_GAP_MS = 250;

/** `task` run one call at a time: a call starts when every call before it has settled, whether it succeeded or failed. */
export function oneAtATime<Input>(task: (input: Input) => Promise<void>): (input: Input) => Promise<void> {
	let previous: Promise<void> = Promise.resolve();
	return (input) => {
		const run = previous.then(() => task(input));
		previous = run.catch(() => undefined);
		return run;
	};
}

/** Why an image cannot be attached, or null when it can. */
export function attachRefusal(file: { type: string; size: number }, waiting: number): string | null {
	if (!ATTACH_TYPES.includes(file.type)) return 'only PNG, JPEG, WebP or GIF images can be attached';
	if (file.size > ATTACH_MAX_BYTES) return 'an image can be at most 3.75 MB';
	if (waiting >= ATTACH_MAX_COUNT) return `at most ${ATTACH_MAX_COUNT} images go with one message`;
	return null;
}

/** The upload of one image: it names the images the composer still holds, and the server forgets the rest (a removed chip frees its place). */
export const attachUrl = (plan: string, keep: readonly string[]): string => url(`/api/chat/attach?${pageQueryOf(plan)}&keep=${keep.map(encodeURIComponent).join(',')}`);

// --- alerts for cards that wait on you ----------------------------------------------------------------------------------

/** The banner's line: what the open cards ask, by kind; '' with none (the banner hides). */
export function promptBannerText(prompts: readonly Pick<ChatPrompt, 'kind'>[]): string {
	const count = (kind: ChatPrompt['kind']) => prompts.filter((prompt) => prompt.kind === kind).length;
	const parts: string[] = [];
	if (count('approval')) parts.push(plural(count('approval'), 'tool call to approve', 'tool calls to approve'));
	if (count('question')) parts.push(plural(count('question'), 'question', 'questions'));
	if (count('plan')) parts.push(plural(count('plan'), 'plan to approve', 'plans to approve'));
	return parts.length ? `The main session waits on you: ${parts.join(', ')}` : '';
}

/** The plan card's mark for a chat session that waits on you; '' otherwise. */
export const waitingMark = (main: Pick<MainSessionInfo, 'chatState'>): string => (main.chatState === 'waiting' ? 'waiting on you' : '');

/** The cards that were not open before: each gets a desktop notification while the tab is hidden. */
export const newPrompts = <Prompt extends Pick<ChatPrompt, 'id'>>(before: ReadonlySet<string>, prompts: readonly Prompt[]): Prompt[] => prompts.filter((prompt) => !before.has(prompt.id));

export const PROMPT_ALERT_TITLE = 'The main session waits on you';

/** The Brainstorm session chat command a draft is, as the whole message (the space a hint leaves is fine); null for any other draft. */
export function askSessionCommand(draft: string): 'clear' | 'compact' | null {
	const name = /^\s*\/(clear|compact)\s*$/i.exec(draft)?.[1]?.toLowerCase();
	return name === 'clear' || name === 'compact' ? name : null;
}

/**
 * What a typed `/model <name>` or `/effort <level>` asks the route for, or why not (nothing is sent then). The route checks the same lists again: this only saves a round trip.
 */
export function askSettingRequest(kind: 'model' | 'effort', value: string): { body: { model: string } | { effort: string } } | { error: string } {
	if (kind === 'model') return isAskModel(value) ? { body: { model: value } } : { error: `use /model <${ASK_MODELS.join('|')}>` };
	return isAskEffort(value) ? { body: { effort: value } } : { error: `use /effort <${ASK_EFFORTS.join('|')}>` };
}

/** The reply to a bare `/model` or `/effort`: the saved value and the allowed list, as text (there is no dropdown to find them in). */
export function askSettingHelp(kind: 'model' | 'effort', settings: AskSettings | null): string {
	const allowed = (kind === 'model' ? ASK_MODELS : ASK_EFFORTS).join(', ');
	const current = settings ? `${kind} is ${settings[kind]}; ` : '';
	return `${current}use /${kind} <${allowed}>`;
}
