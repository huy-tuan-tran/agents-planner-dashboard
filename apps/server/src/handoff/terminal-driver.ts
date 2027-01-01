// The handoff of a main session in a terminal (Orca, tmux or herdr). Every message is typed only into the registered session's own pane while it
// shows an empty, idle input prompt; a question, a dialog, unsent text or a running turn is waited for and never typed into. It needs no chat engine.

import { inputText, screenState, turnAboveInput } from '@agent-planner/core/domain/screen-state.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { writeHandoff } from '@agent-planner/core/integrations/handoff-write.ts';
import { withOwnTmux } from '@agent-planner/core/integrations/transports.ts';
import { sleepAsync } from '@agent-planner/core/storage/fs-safe.ts';
import { mainSessionLiveness, readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { registerSend } from '@agent-planner/core/storage/user-messages.ts';
import { chatHostKey } from '@agent-planner/core/integrations/daemon.ts';
import type { MainSessionEntry, TerminalTarget, TerminalTransport } from '@agent-planner/core/types/sessions.ts';
import type { DashboardContext } from '../context.ts';
import { MAX_FOOTER_LINES, NO_PROMPT, QUESTION_OPEN, UNSENT_TEXT } from '../main-session-io.ts';
import { COMPLETE_MIN_GAP_MS, scopeTarget, transportsOf } from '../routes/terminal.ts';
import { CLEAR_COMMAND, handOverMessage, takeOverMessage } from './messages.ts';
import { awaitText, readyToEnd, type OldSessionLook } from './after-ask.ts';
import { handoffSettleMs } from './times.ts';
import type { HandoffOutcome, HandoffStepInput } from './types.ts';

const SCREEN_LINES = 60;

export interface TerminalSessionView {
	entry: MainSessionEntry;
	transport: TerminalTransport;
	target: TerminalTarget;
}

/**
 * The project's registered main session as a terminal that may be typed into, or why not. A session that just took `replaced`'s place (a /clear the
 * SessionStart hook followed) counts as alive before it has written a line of transcript.
 */
export async function terminalSessionOf(ctx: DashboardContext, project: string, replaced = ''): Promise<TerminalSessionView | { error: string }> {
	const registry = readRegistry(ctx.stateDir);
	const entry = registry.projects[project];
	if (!entry?.sessionId) return { error: 'no main session is registered for this project' };
	if (entry.engine === 'chat') return { error: 'the main session is a chat session' };
	if (entry.displacedBy) return { error: 'another session started in the registered terminal' };
	const followed = replaced !== '' && entry.tookOverFrom === replaced;
	if (!followed && mainSessionLiveness(entry) !== 'alive') return { error: 'the main session is not alive (no recent activity)' };
	const terminal = await transportsOf(ctx).resolve(withOwnTmux(registry, entry));
	if ('error' in terminal) return { error: terminal.error };
	return { entry, transport: terminal.transport, target: terminal.target };
}

/** Why nothing may be typed into this screen, or null at an empty idle input prompt. */
export function promptBlocker(lines: readonly string[] | null): string | null {
	const state = screenState(lines, { maxFooterLines: MAX_FOOTER_LINES });
	if (state === 'dialog') return QUESTION_OPEN;
	if (state === 'busy' || (state === 'idle' && turnAboveInput(lines))) return 'the session is still working';
	if (state !== 'idle') return NO_PROMPT;
	return inputText(lines) === '' ? null : UNSENT_TEXT;
}

const compact = (text: string): string => text.replace(/\s+/g, '');
/** Whether the input box holds exactly this message, however the terminal wraps it. */
const holds = (lines: readonly string[] | null, text: string): boolean => compact(inputText(lines) ?? '') === compact(text);

/**
 * Why the hand-over message may not be typed, or null: a busy session queues it and reads it after its current step. `own` is that message: a box
 * that holds it, typed and not yet entered, is not the user's unsent text.
 */
export function askBlocker(lines: readonly string[] | null, own = ''): string | null {
	const state = screenState(lines, { maxFooterLines: MAX_FOOTER_LINES });
	if (state === 'dialog') return QUESTION_OPEN;
	const text = state === 'unreadable' ? null : inputText(lines);
	if (text === null) return NO_PROMPT;
	return text === '' || (own !== '' && holds(lines, own)) ? null : UNSENT_TEXT;
}

type Blocker = (lines: readonly string[] | null) => string | null;

const blockerOf = async (session: TerminalSessionView, blocker: Blocker = promptBlocker): Promise<string | null> => blocker(await session.transport.screen(session.target, SCREEN_LINES));
/** Presses Enter only while the screen, read now, can be read, shows no dialog and has an input box holding exactly this message. */
async function enterIfHeld(input: HandoffStepInput, session: TerminalSessionView, text: string): Promise<void> {
	const lines = await session.transport.screen(session.target, SCREEN_LINES);
	const state = screenState(lines, { maxFooterLines: MAX_FOOTER_LINES });
	if (state !== 'dialog' && state !== 'unreadable' && holds(lines, text) && input.live()) await session.transport.enter(session.target);
}

interface TypeOptions {
	blocker?: Blocker;
	before?: () => { go: boolean; outcome: HandoffOutcome };
	/**
	 * For a session that may be working, where a permission question can open at any moment: the text is typed without Enter, and Enter is a second
	 * step that reads the screen first. A box that holds the message already is only entered, never typed into again.
	 */
	split?: boolean;
}

/** Types one of the handoff's messages, once. -> null once typed (or already claimed). `before` has the last word, right before the keys. */
async function type(input: HandoffStepInput, session: TerminalSessionView, text: string, { blocker = promptBlocker, before, split = false }: TypeOptions = {}): Promise<HandoffOutcome> {
	const lines = await session.transport.screen(session.target, SCREEN_LINES);
	const blocked = blocker(lines);
	if (blocked) return { wait: blocked };
	const typedBefore = split && holds(lines, text);
	const { ctx, plan, card } = input;
	const recipient = chatHostKey({ kind: 'project', id: card.project });
	if (Date.now() - (ctx.limits.completeNotice.get(recipient) ?? 0) < COMPLETE_MIN_GAP_MS) return { wait: 'the session was just messaged' };
	const last = before?.();
	if (last && !last.go) return last.outcome;
	if (!input.claim()) return null;
	ctx.limits.completeNotice.set(recipient, Date.now());
	registerSend(ctx.stateDir, session.entry.sessionId, text, null, { kind: 'handoff', trace: card.trace });
	const sent = typedBefore ? { ok: true } : await session.transport[split ? 'type' : 'send'](session.target, text);
	const what = text === CLEAR_COMMAND ? CLEAR_COMMAND : 'the handoff message';
	appendTraceEvent(plan.traceRoot, { trace: card.trace || 'tr_legacy', plan: plan.id, actor: 'daemon', session: session.entry.sessionId, action: sent.ok ? 'handoff.send' : 'handoff.send.failed', target: scopeTarget(plan), detail: `${what} -> main session ${session.entry.sessionId.slice(0, 8)} via ${session.transport.name}` });
	plan.refreshTraces();
	if (!sent.ok) return { fail: 'could not reach the main session terminal' };
	// A long paste can swallow the Enter of `send`: it is pressed once more while the box still holds the message.
	await sleepAsync(handoffSettleMs());
	await enterIfHeld(input, session, text);
	return null;
}

/** One look at a session that was asked for its text. */
async function lookAt(session: TerminalSessionView | { error: string }, own: string): Promise<OldSessionLook> {
	if ('error' in session) return { doubt: session.error };
	const lines = await session.transport.screen(session.target, SCREEN_LINES);
	if (!lines) return { doubt: 'its terminal cannot be read' };
	const blocked = askBlocker(lines, own);
	if (blocked) return { doubt: blocked };
	return promptBlocker(lines) ? 'busy' : 'idle';
}

const GONE = 'the session this card hands over is no longer the main session';

export async function terminalDriver(input: HandoffStepInput): Promise<HandoffOutcome> {
	const { ctx, card, ref } = input;
	const { handoff } = card;
	const main = readRegistry(ctx.stateDir).projects[card.project];
	const replaced = Boolean(main?.sessionId) && main?.sessionId !== handoff.oldSession;
	// Only the SessionStart hook's follow says the new session sits in the old one's terminal; a session registered from elsewhere does not.
	const followed = replaced && main?.tookOverFrom === handoff.oldSession;
	const ask = handOverMessage(card.id, card.project);
	const askable = (lines: readonly string[] | null) => askBlocker(lines, ask);
	switch (handoff.state.step) {
		case 'requested': {
			if (replaced) return { fail: GONE };
			const session = await terminalSessionOf(ctx, card.project);
			if ('error' in session) return { wait: session.error };
			const blocked = await blockerOf(session, askable);
			if (blocked) return { wait: blocked };
			input.advance({ type: 'ask' });
			return null;
		}
		case 'writing': {
			if (replaced) return { fail: GONE };
			const session = await terminalSessionOf(ctx, card.project);
			if (input.sent) {
				const arrival = input.arrival(ask);
				// Still in the box: its Enter waited for a dialog to close, or was swallowed.
				if (!arrival && !('error' in session)) await enterIfHeld(input, session, ask);
				return awaitText(input, ask, await lookAt(session, ask), () => {
					const written = writeHandoff({ ref, stateDir: ctx.stateDir, text: null }, { actor: 'daemon', session: null });
					return written.ok ? null : { fail: written.error };
				});
			}
			const why = 'error' in session ? session.error : await blockerOf(session, askable);
			if (input.overdue) return { fail: `the old session was never asked${why ? `: ${why}` : ''}` };
			if ('error' in session) return { wait: session.error };
			return type(input, session, ask, { blocker: askable, split: true });
		}
		case 'written': {
			if (followed) {
				input.advance({ type: 'clear' });
				return null;
			}
			if (replaced) return { fail: GONE };
			const session = await terminalSessionOf(ctx, card.project);
			if ('error' in session) return { wait: session.error };
			const blocked = await blockerOf(session);
			if (blocked) return { wait: blocked };
			const ready = readyToEnd(input, ask);
			if (!ready.go) return ready.outcome;
			input.advance({ type: 'clear' });
			return null;
		}
		case 'clearing': {
			// The registration moved: the SessionStart hook followed the terminal to the new conversation (or the user replaced it already).
			if (followed) {
				input.advance({ type: 'cleared' });
				return null;
			}
			if (replaced) return { fail: 'another session was registered as the main session while this one was being cleared' };
			if (input.sent) return { wait: '/clear was sent but the registration did not follow the terminal to a new session' };
			const session = await terminalSessionOf(ctx, card.project);
			if ('error' in session) return { wait: session.error };
			return type(input, session, CLEAR_COMMAND, { before: () => readyToEnd(input, ask) });
		}
		case 'starting': {
			if (input.sent) return { wait: 'the new session did not confirm that it took over' };
			// Never the old session id: the message goes only to the session registered in its place.
			if (!replaced) return { wait: 'no new session is registered in place of the old one' };
			const session = await terminalSessionOf(ctx, card.project, followed ? handoff.oldSession : '');
			if ('error' in session) return { wait: session.error };
			return type(input, session, takeOverMessage(card.id, card.project));
		}
		default:
			return null;
	}
}
