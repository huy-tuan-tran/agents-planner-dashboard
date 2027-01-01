// What the Main session chat keeps between polls (the conversation so far, the status lines, whether sending is on, the draft, the
// terminal screen) and the polling and posting that change it. `chat` is what the rest of the page calls (the connection and Review's pick-up button).

import { tick } from 'svelte';
import { activityFeed } from '../activity/activity-state.svelte.ts';
import { errorMessage } from '../lib/format.ts';
import { S, pageId } from '../lib/state.svelte.ts';
import { pageQueryOf, pageRefOf } from '../lib/page-ref.ts';
import type { KeyName } from '@agent-planner/core/types/sessions.ts';
import type { ChatAttachReply, ChatCommandHint, ChatControlReply, ChatEngineInfo, ChatKeyReply, ChatPermissionMode, ChatPrompt, ChatPromptAnswer, ChatPromptDecision, ChatPromptReply, ChatPush, ChatReply, ChatRow, ChatScreenReply, ChatSendReply, ErrorReply } from '../lib/types.ts';
import { unheldPending } from './pending-rows.ts';
import { retrySend, runSend, statusUpdateDeps, type PendingMessage, type PostResult, type SendDeps } from './chat-view.ts';
import { ATTACH_MIN_GAP_MS, commandsUrl, PROMPT_ALERT_TITLE, attachRefusal, attachUrl, newPrompts, oneAtATime, runningHost } from './engine-view.ts';
import { choosePasted, pastedBody, storedNameOf } from './paste-view.ts';
import { promptAnswerText, promptHeading } from './prompt-view.ts';
import { addedRowCount, canSend, chatUrl, emptyText, highestRev, imageLabel, isIdle, isNearEnd, keyBody, keyFromKeyboard, keyResultText, nextRows, notSent, screenText, screenUrl, statusText } from './chat-view.ts';
import { url } from '../lib/base.ts';
import { JSON_HEADERS } from '../lib/post.ts';

const POLL_MS = 2000;
const SCREEN_POLL_MS = 2000;

export interface Chat {
	setActive(value: boolean): void;
	/** A server push, or (with none) a send elsewhere on the page that the chat should show. */
	onPush(push?: ChatPush): void;
	note(text: string): void;
}

class ChatView {
	rows = $state.raw<readonly ChatRow[]>([]);
	/** What the log says while it holds no row; null until the first reply, so the log starts blank. */
	emptyText = $state<string | null>(null);
	status = $state('');
	sendStatus = $state('');
	idle = $state(false);
	canSend = $state(false);
	busy = $state(false);
	draft = $state('');
	/** A terminal session's `/` list (GET /api/chat/commands); empty until a draft starts with a slash. */
	terminalCommands = $state.raw<readonly ChatCommandHint[]>([]);
	/** Rows that arrived while the reader was scrolled up; the "N new" pill shows it, and reaching the end clears it. */
	newBelow = $state(0);
	screen = $state('');
	/** The id of the screen the view shows (GET /api/chat/screen); the keys under it name it. Empty until a read worked. */
	screenId = $state('');
	/** The screen view is open: the keys under it and in it exist only then. */
	screenOpen = $state(false);
	/** The chat engine's open prompt cards. */
	prompts = $state.raw<readonly ChatPrompt[]>([]);
	/** Which engine runs the main session, and the chat engine's state; null until the first reply. */
	engine = $state.raw<ChatEngineInfo | null>(null);
	/** Images uploaded for the next message to a chat session: their ids go with it. */
	images = $state.raw<readonly WaitingImage[]>([]);
	/** The mode switch to auto waits for this confirm. */
	confirmAuto = $state(false);
	/** Messages just sent, shown as rows until the transcript has them. */
	pending = $state.raw<readonly PendingMessage[]>([]);
}

export interface WaitingImage {
	id: string;
	label: string;
	/** A data: URL of the image for the chip's thumbnail (pasted images of a terminal session); none for a chat session's. */
	preview?: string;
}

export const chatView = new ChatView();

// Where the next poll continues from, and the timers: bookkeeping nothing renders.
let since = 0;
let epoch = '';
let active = false;
let fetching = false;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let screenTimer: ReturnType<typeof setInterval> | undefined;
// The cards already seen, so only a new one raises a desktop notification.
let seenPrompts = new Set<string>();

// Rows from a reply or a push land here. The follow check is measured before they land: a reader who scrolled up to read stays where they are.
async function applyRows(data: { reset: boolean; rows: readonly ChatRow[] }): Promise<void> {
	const log = document.getElementById('chat-log');
	const follow = data.reset || (log !== null && isNearEnd(log));
	const before = chatView.rows;
	chatView.rows = nextRows(before, data);
	since = highestRev(chatView.rows);
	chatView.pending = unheldPending(chatView.rows, chatView.pending);
	if (follow) chatView.newBelow = 0;
	else chatView.newBelow += addedRowCount(before, chatView.rows);
	if (follow && log) {
		await tick();
		log.scrollTop = log.scrollHeight;
	}
}

/** The "N new" pill's click: to the newest row. */
export function jumpToNewest(): void {
	const log = document.getElementById('chat-log');
	if (log) log.scrollTop = log.scrollHeight;
	chatView.newBelow = 0;
}

/** The log's scroll: reaching the end by hand counts as having read the new rows. */
export function noteLogScrolled(log: HTMLElement): void {
	if (chatView.newBelow > 0 && isNearEnd(log)) chatView.newBelow = 0;
}

// Every change of the open cards comes through here, from a reply or a push, even while the tab is hidden: the tab title, the banner and the
// chip count read them. A card that is new while the tab is hidden raises a desktop notification when the Live activity alerts are on.
function setPrompts(prompts: readonly ChatPrompt[]): void {
	const fresh = newPrompts(seenPrompts, prompts);
	seenPrompts = new Set(prompts.map((prompt) => prompt.id));
	chatView.prompts = prompts;
	if (document.hidden) for (const prompt of fresh) notifyPrompt(prompt);
}

function notifyPrompt(prompt: ChatPrompt): void {
	if (!activityFeed.alertsOn || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
	try {
		new Notification(PROMPT_ALERT_TITLE, { body: promptHeading(prompt), tag: `prompt-${prompt.id}` });
	} catch {
		// some browsers only allow notifications from a service worker: the title count and the banner still show it
	}
}

async function refresh(): Promise<void> {
	// A plan the server does not know (deleted, or never there) has no chat: asking would only get 404s.
	if (fetching || document.hidden || S.planMissing) return;
	fetching = true;
	try {
		const res = await fetch(chatUrl(pageId, since, epoch));
		if (!res.ok) return;
		const data: ChatReply = await res.json();
		if (data.reset) chatView.emptyText = emptyText(data);
		epoch = data.epoch;
		chatView.status = statusText(data);
		chatView.idle = isIdle(data);
		chatView.canSend = canSend(data);
		chatView.engine = data.engine ?? null;
		setPrompts(data.prompts ?? []);
		await applyRows(data);
	} catch {
		chatView.status = 'Could not reach the dashboard server.';
	} finally {
		fetching = false;
	}
}

// The caller names the reply type of the route it posts to.
async function post<Reply extends ErrorReply>(path: string, body: object): Promise<PostResult<Reply>> {
	const res = await fetch(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...pageRefOf(pageId), ...body }) });
	const data: Reply = await res.json().catch(() => ({}));
	return { ok: res.ok, data, status: res.status };
}

const COMMANDS_REFRESH_MS = 30_000;
let commandsLoadedAt = 0;

/** Reads a terminal session's `/` list when a draft starts a command, at most every 30 s (a skill added meanwhile shows then). */
export async function loadTerminalCommands(): Promise<void> {
	if (Date.now() - commandsLoadedAt < COMMANDS_REFRESH_MS) return;
	commandsLoadedAt = Date.now();
	try {
		const res = await fetch(commandsUrl(pageId));
		if (!res.ok) return;
		const data: { commands?: ChatCommandHint[] } = await res.json();
		chatView.terminalCommands = data.commands ?? [];
	} catch {
		// no list: the box just offers no hints
	}
}

function followLog(): void {
	void tick().then(() => {
		const log = document.getElementById('chat-log');
		if (log) log.scrollTop = log.scrollHeight;
	});
}

function sendDeps(): SendDeps {
	return {
		getDraft: () => chatView.draft,
		setDraft: (value) => (chatView.draft = value),
		getImages: () => chatView.images,
		setImages: (images) => (chatView.images = images),
		addPending: (message) => {
			chatView.pending = [...chatView.pending, message];
			followLog();
		},
		updatePending: (id, patch) => (chatView.pending = chatView.pending.map((message) => (message.id === id ? { ...message, ...patch } : message))),
		setStatus: (text) => (chatView.sendStatus = text),
		refresh: () => void refresh(),
		currentRev: () => since,
		now: () => new Date().toISOString(),
		post: postMessage,
	};
}

// A terminal session's pasted images stay in the page (File objects) until Send: each is then uploaded (POST /api/chat/image) and the send names the
// stored files, which the server types after the text as `[image: <path>]` tokens. A chat session's images were uploaded when pasted (attachImages).
const heldFiles = new Map<string, File>();
let heldCount = 0;

const readDataUrl = (file: File): Promise<string | undefined> =>
	new Promise((resolve) => {
		const reader = new FileReader();
		reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
		reader.onerror = () => resolve(undefined);
		reader.readAsDataURL(file);
	});

/** Pasted or dropped images for the next message to a terminal session: each shows as a chip with a thumbnail; the upload waits for Send. */
export async function holdImages(files: readonly File[]): Promise<void> {
	const { accepted, refusals } = choosePasted(files, chatView.images.length);
	const added: WaitingImage[] = [];
	for (const file of accepted) {
		const id = `local-${++heldCount}`;
		heldFiles.set(id, file);
		added.push({ id, label: imageLabel({ mediaType: file.type, bytes: file.size }), preview: await readDataUrl(file) });
	}
	chatView.images = [...chatView.images, ...added];
	chatView.sendStatus = refusals.length ? `Not attached: ${refusals.join('; ')}.` : '';
}

async function uploadHeld(ids: readonly string[]): Promise<{ names: string[] } | { error: string }> {
	const names: string[] = [];
	for (const id of ids) {
		const file = heldFiles.get(id);
		if (!file) return { error: 'an image was lost: attach it again' };
		if (names.length > 0) await new Promise((resolve) => setTimeout(resolve, ATTACH_MIN_GAP_MS));
		try {
			const res = await fetch(url(`/api/chat/image?${pageQueryOf(pageId)}`), { method: 'POST', headers: { 'content-type': file.type, 'x-dashboard': '1' }, body: file });
			const reply: { name?: unknown; error?: string } = await res.json().catch(() => ({}));
			const name = res.ok ? storedNameOf(reply) : null;
			if (!name) return { error: reply.error || `HTTP ${res.status}` };
			names.push(name);
		} catch (err) {
			return { error: errorMessage(err) };
		}
	}
	return { names };
}

async function postMessage(text: string, images: string[]): Promise<PostResult<ChatSendReply>> {
	const held = images.filter((id) => heldFiles.has(id));
	let names: string[] = [];
	if (held.length > 0) {
		const uploaded = await uploadHeld(held);
		if ('error' in uploaded) return { ok: false, status: 0, data: { error: `an image was not uploaded: ${uploaded.error}` } };
		names = uploaded.names;
	}
	const chatSession = images.filter((id) => !heldFiles.has(id));
	const result = await post<ChatSendReply>(url('/api/chat/send'), { text, clientKey: crypto.randomUUID(), ...(chatSession.length && { images: chatSession }), ...pastedBody(names) });
	if (result.ok) for (const id of held) heldFiles.delete(id);
	return result;
}

/** Retry on a failed pending row of the Main session chat. */
export async function retryPending(id: string): Promise<void> {
	const failed = chatView.pending.find((message) => message.id === id);
	if (!failed || failed.state !== 'failed') return;
	await retrySend(sendDeps(), failed);
}

export async function sendDraft(): Promise<void> {
	if (chatView.busy) return;
	chatView.busy = true;
	await runSend(sendDeps());
	chatView.busy = false;
}

/** The Update status button: the user's own "update status" through the same send as Send, leaving the box's text and images alone. */
export async function sendStatusUpdate(): Promise<void> {
	if (chatView.busy) return;
	chatView.busy = true;
	await runSend(statusUpdateDeps(sendDeps()));
	chatView.busy = false;
}

/** Answers one prompt card. -> what the card should say: nothing when the answer went through (the card then closes), else why not. */
export async function answerPrompt(promptId: string, decision: ChatPromptDecision, extra: { answers?: Record<string, ChatPromptAnswer>; feedback?: string } = {}): Promise<string> {
	try {
		const result = await post<ChatPromptReply>(url('/api/chat/prompt'), { promptId, decision, ...extra });
		if (result.ok) setPrompts(chatView.prompts.filter((prompt) => prompt.id !== promptId));
		else void refresh();
		return promptAnswerText(result);
	} catch (err) {
		return notSent(errorMessage(err));
	}
}

export async function sendKey(key: KeyName): Promise<void> {
	const body = keyBody(key, chatView.screenId);
	if (!body) {
		chatView.sendStatus = notSent('the screen has not been read yet');
		return;
	}
	chatView.sendStatus = 'Sending key...';
	try {
		const result = await post<ChatKeyReply>(url('/api/chat/key'), body);
		chatView.sendStatus = keyResultText(result);
		// The terminal changed since the page showed it: show the new screen and wait for the next press, never press again by itself.
		if (result.status === 409 && result.data.lines && result.data.id) showScreenReply(result.data.lines, result.data.id);
	} catch (err) {
		chatView.sendStatus = notSent(errorMessage(err));
	}
}

/** A key pressed in the focused screen view: the browser's own handling of the key (a scroll, a space) is replaced by the press. */
export function pressScreenKey(event: KeyboardEvent): void {
	const key = keyFromKeyboard(event);
	if (!key) return;
	event.preventDefault();
	void sendKey(key);
}

// --- the chat engine's controls ------------------------------------------------------------------------------------------

async function control(action: 'interrupt' | 'permission-mode' | 'model', value?: string): Promise<void> {
	chatView.sendStatus = 'Sending...';
	try {
		const result = await post<ChatControlReply>(url('/api/chat/control'), { action, ...(value !== undefined && { value }) });
		chatView.sendStatus = result.ok ? '' : notSent(result.data.error || `HTTP ${result.status}`);
	} catch (err) {
		chatView.sendStatus = notSent(errorMessage(err));
	}
	void refresh();
}

/** Stop in the composer: the chat engine's turn is interrupted through the SDK, a terminal gets Ctrl-C. */
export function interruptTurn(): Promise<void> {
	return runningHost(chatView.engine) ? control('interrupt') : sendKey('interrupt');
}

/** The mode selector: auto waits for the confirm (it runs tools without asking), every other mode switches at once. */
export function chooseMode(mode: ChatPermissionMode): void {
	if (mode === 'auto') {
		chatView.confirmAuto = true;
		return;
	}
	chatView.confirmAuto = false;
	void control('permission-mode', mode);
}

export function answerAutoConfirm(confirmed: boolean): void {
	chatView.confirmAuto = false;
	if (confirmed) void control('permission-mode', 'auto');
}

export function chooseModel(model: string): Promise<void> {
	return control('model', model);
}

/**
 * Pasted or dropped images: each is uploaded for the next message, after the uploads before it; one that cannot go says why in the send
 * status. One upload at a time, across pastes and drops too: each upload's `keep` must name every image already attached, and the server
 * forgets the waiting images `keep` leaves out, so an upload still in flight while the next one starts would be dropped.
 */
export const attachImages = oneAtATime(uploadImages);
// The server refuses a second upload within its gap; uploads run one at a time, so spacing them here is enough.
let lastUploadAt = 0;

async function uploadImages(files: readonly File[]): Promise<void> {
	for (const file of files) {
		const refusal = attachRefusal(file, chatView.images.length);
		if (refusal) {
			chatView.sendStatus = `Not attached: ${refusal}.`;
			continue;
		}
		chatView.sendStatus = 'Attaching image...';
		const sinceLast = Date.now() - lastUploadAt;
		if (sinceLast < ATTACH_MIN_GAP_MS) await new Promise((resolve) => setTimeout(resolve, ATTACH_MIN_GAP_MS - sinceLast));
		lastUploadAt = Date.now();
		try {
			const res = await fetch(attachUrl(pageId, chatView.images.map((image) => image.id)), { method: 'POST', headers: { 'content-type': file.type, 'x-dashboard': '1' }, body: file });
			const reply: ChatAttachReply = await res.json().catch(() => ({}));
			if (!res.ok || !reply.id) {
				chatView.sendStatus = `Not attached: ${reply.error || `HTTP ${res.status}`}.`;
				continue;
			}
			chatView.images = [...chatView.images, { id: reply.id, label: imageLabel({ mediaType: file.type, bytes: file.size }) }];
			chatView.sendStatus = '';
		} catch (err) {
			chatView.sendStatus = `Not attached: ${errorMessage(err)}.`;
		}
	}
}

/** Takes an image off the next message: the next attach or send no longer names it, so the server forgets it. */
export function dropImage(id: string): void {
	heldFiles.delete(id);
	chatView.images = chatView.images.filter((image) => image.id !== id);
}

async function pullScreen(): Promise<void> {
	try {
		const res = await fetch(screenUrl(pageId));
		const data: ChatScreenReply = await res.json().catch(() => ({}));
		chatView.screen = screenText({ ok: res.ok, status: res.status, data });
		chatView.screenId = res.ok && data.id ? data.id : '';
	} catch (err) {
		chatView.screen = `(${errorMessage(err)})`;
		chatView.screenId = '';
	}
}

function showScreenReply(lines: readonly string[], id: string): void {
	chatView.screen = lines.join('\n');
	chatView.screenId = id;
}

/** The terminal screen is read only while its fold is open. */
export function showScreen(open: boolean): void {
	clearInterval(screenTimer);
	chatView.screenOpen = open;
	if (!open) {
		chatView.screenId = '';
		return;
	}
	void pullScreen();
	screenTimer = setInterval(() => {
		if (active && !S.planMissing) void pullScreen();
	}, SCREEN_POLL_MS);
}

export const chat: Chat = {
	// Polls only while the page is visible; a server push (onPush) refreshes immediately.
	setActive(value: boolean) {
		active = value;
		clearInterval(pollTimer);
		if (!active) return;
		void refresh();
		pollTimer = setInterval(refresh, POLL_MS);
	},
	// Rows in a push of the source the page already has are applied directly (the chat engine); otherwise the page fetches what is new, and a
	// new epoch comes back as a reset.
	onPush(push?: ChatPush) {
		if (push && push.plan !== pageId) return;
		// Cards apply even while the chat is not polling, so an answer in another tab closes them here too.
		if (push?.prompts) setPrompts(push.prompts);
		if (!active) return;
		if (push?.rows && push.epoch === epoch) void applyRows({ reset: false, rows: push.rows });
		else if (!push?.prompts) void refresh();
	},
	// A status line from elsewhere (the pick-up button) shown where the chat reports sends.
	note(text: string) {
		chatView.sendStatus = text;
	},
};
