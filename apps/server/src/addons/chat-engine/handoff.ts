// The handoff of a session the chat engine runs: a main session in the chat (the steps of the user's `/clear`), and the project's Brainstorm
// session, which runs no commands, so the dashboard asks it for the text, files it with the last messages of the chat, replaces the session and
// takes over for it. A handoff message is never recorded in the ledger of the user's words and carries no message id.

import { randomUUID } from 'node:crypto';
import { HANDOFF_TEXT_MAX, finishHandoff, takeHandoff, writeHandoff } from '@agent-planner/core/integrations/handoff-write.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { sleepAsync } from '@agent-planner/core/storage/fs-safe.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { registerSend } from '@agent-planner/core/storage/user-messages.ts';
import type { MainSessionOwner } from '@agent-planner/core/types/sessions.ts';
import type { DashboardContext } from '../../context.ts';
import { CLEAR_COMMAND, brainstormHead, brainstormParts, brainstormTakeOverMessage, brainstormWriteMessage, handOverMessage, takeOverMessage } from '../../handoff/messages.ts';
import { awaitText, readyToEnd, type OldSessionLook } from '../../handoff/after-ask.ts';
import type { HandoffOutcome, HandoffStepInput } from '../../handoff/types.ts';
import { CONFIRM_MS, chatHostsOf, scopeTarget } from '../../routes/terminal.ts';
import { chatEngineOn, engineOffError } from '../../switches.ts';
import type { PlanRuntime, ChatRow } from '../../types.ts';
import { messagesSince } from './ask-chat.ts';
import type { ChatHostConnection } from './chat-host/client.ts';
import { startFresh } from './routes/ask.ts';
import { replaceChatSession } from './routes/chat-host.ts';

const BY = { actor: 'daemon', session: null } as const;
/** How many of the chat's last messages go on the card word for word, and the most they take there. */
export const HANDOFF_LAST_MESSAGES = 10;
const LAST_MESSAGES_MAX = 30_000;

function traceSend(plan: PlanRuntime, trace: string, session: string, ok: boolean, what: string): void {
	appendTraceEvent(plan.traceRoot, { trace: trace || 'tr_legacy', plan: plan.id, actor: 'daemon', session, action: ok ? 'handoff.send' : 'handoff.send.failed', target: scopeTarget(plan), detail: `${what} -> ${session.slice(0, 8)} via chat` });
	plan.refreshTraces();
}

/** Delivers one message of the handoff, once. */
async function deliver(input: HandoffStepInput, host: ChatHostConnection, text: string, what: string): Promise<HandoffOutcome> {
	if (!input.claim()) return null;
	// Before it is delivered, so the hook never records it as the user's own words.
	registerSend(input.ctx.stateDir, host.status?.sessionId ?? '', text, null, { kind: 'handoff', trace: input.card.trace });
	const delivery = await host.deliver(text, CONFIRM_MS);
	traceSend(input.plan, input.card.trace, host.status?.sessionId ?? '', delivery.state !== 'failed', what);
	if (delivery.state === 'failed') return { fail: `could not reach the chat session: ${delivery.error}` };
	// `queued` only says the host holds it: the transcript shows when the session takes it.
	if (delivery.state === 'delivered') input.markAsked();
	return null;
}

const waitingOnCard = (host: ChatHostConnection): boolean => host.prompts.length > 0 || host.status?.state === 'waiting';
/** Why a chat host takes no message now, or null when it is idle. */
function hostBlocker(host: ChatHostConnection): string | null {
	if (waitingOnCard(host)) return 'the chat session is waiting on a permission or question card';
	return host.status?.state === 'idle' ? null : 'the chat session is still working';
}

const NOT_RUNNING = 'the chat session is not running';
const GONE = 'the session this card hands over is no longer the main session';
const ON_A_CARD = 'the chat session is waiting on a permission or question card';

/** Why the hand-over message may not be sent, or null: a busy chat host queues it. */
function askBlocker(host: ChatHostConnection): string | null {
	if (waitingOnCard(host)) return ON_A_CARD;
	const state = host.status?.state;
	return state === 'idle' || state === 'working' ? null : NOT_RUNNING;
}

/** One look at a session that was asked for its text. */
function lookAt(host: ChatHostConnection | undefined): OldSessionLook {
	if (!host) return { doubt: NOT_RUNNING };
	const blocked = askBlocker(host);
	if (blocked) return { doubt: blocked };
	return host.status?.state === 'idle' ? 'idle' : 'busy';
}

export async function chatMainDriver(input: HandoffStepInput): Promise<HandoffOutcome> {
	const { ctx, plan, card, ref } = input;
	const { handoff } = card;
	if (!chatEngineOn(ctx)) return { fail: engineOffError(ctx) };
	const owner: MainSessionOwner = { kind: 'project', id: card.project };
	const registered = readRegistry(ctx.stateDir).projects[card.project]?.sessionId ?? '';
	const replaced = registered !== '' && registered !== handoff.oldSession;
	const found = await chatHostsOf(ctx).ensure(owner);
	const host = found?.status?.sessionId === registered ? found : undefined;
	switch (handoff.state.step) {
		case 'requested': {
			if (replaced) return { fail: GONE };
			if (!host) return { wait: NOT_RUNNING };
			const blocked = askBlocker(host);
			if (blocked) return { wait: blocked };
			input.advance({ type: 'ask' });
			return null;
		}
		case 'writing': {
			if (replaced) return { fail: GONE };
			if (input.sent) {
				return awaitText(input, handOverMessage(card.id, card.project), lookAt(host), () => {
					const written = writeHandoff({ ref, stateDir: ctx.stateDir, text: null }, BY);
					return written.ok ? null : { fail: written.error };
				});
			}
			const why = host ? askBlocker(host) : NOT_RUNNING;
			if (input.overdue) return { fail: `the old session was never asked${why ? `: ${why}` : ''}` };
			if (!host || why) return { wait: why ?? NOT_RUNNING };
			return deliver(input, host, handOverMessage(card.id, card.project), 'the handoff message');
		}
		case 'written': {
			if (!replaced) {
				const blocked = host ? hostBlocker(host) : null;
				if (blocked) return { wait: blocked };
				const ready = readyToEnd(input, handOverMessage(card.id, card.project));
				if (!ready.go) return ready.outcome;
			}
			input.advance({ type: 'clear' });
			return null;
		}
		case 'clearing': {
			if (replaced) {
				input.advance({ type: 'cleared' });
				return null;
			}
			if (input.sent) return { wait: 'the chat session was cleared but no new session registered' };
			const blocked = host ? hostBlocker(host) : null;
			if (blocked) return { wait: blocked };
			const ready = readyToEnd(input, handOverMessage(card.id, card.project));
			if (!ready.go) return ready.outcome;
			if (!input.claim()) return null;
			const started = await replaceChatSession(plan, owner, randomUUID(), { mode: 'new', stop: Boolean(host) });
			traceSend(plan, card.trace, handoff.oldSession, started.ok, CLEAR_COMMAND);
			return started.ok ? null : { fail: started.error };
		}
		case 'starting': {
			if (input.sent) return { wait: 'the new session did not confirm that it took over' };
			if (!replaced || !host) return { wait: 'no new chat session runs in place of the old one' };
			const blocked = hostBlocker(host);
			return blocked ? { wait: blocked } : deliver(input, host, takeOverMessage(card.id, card.project), 'the take over message');
		}
		default:
			return null;
	}
}

/** The reply to the dashboard's own message that starts with `head`: null while the message is not in the rows, '' before any reply. */
function replyTo(rows: readonly ChatRow[], head: string): string | null {
	const at = rows.findLastIndex((row) => row.kind === 'text' && row.role === 'user' && row.text.startsWith(head));
	if (at === -1) return null;
	return rows
		.slice(at + 1)
		.flatMap((row) => (row.kind === 'text' && row.role === 'assistant' ? [row.text] : []))
		.join('\n\n')
		.trim();
}

/** Whether the turn after the dashboard's message was stopped or failed: what it wrote until then is not the reply. */
function cutOff(rows: readonly ChatRow[], head: string): boolean {
	const at = rows.findLastIndex((row) => row.kind === 'text' && row.role === 'user' && row.text.startsWith(head));
	return at !== -1 && rows.slice(at + 1).some((row) => row.kind === 'status' && (row.status === 'interrupted' || row.status === 'usage-limit' || row.status === 'api-error'));
}

const CUT_OFF = 'the Brainstorm session did not finish its reply (it was stopped, or hit a usage limit or an API error)';

/** The reply once the session's turn has ended, else ''. */
async function finishedReply(host: ChatHostConnection, head: string): Promise<string> {
	if (host.status?.state !== 'idle' || !replyTo(host.mirror.rows(), head)) return '';
	await sleepAsync(250);
	return host.status.state === 'idle' ? (replyTo(host.mirror.rows(), head) ?? '') : '';
}

/** The last messages of the chat, word for word, as the card holds them: the newest kept when they are too long. */
function lastMessages(rows: readonly ChatRow[]): string {
	const quoted = messagesSince(rows, 0)
		.slice(-HANDOFF_LAST_MESSAGES)
		.map((message) => `**${message.role === 'user' ? 'User' : 'Brainstorm session'}:**\n${message.text.split('\n').map((line) => `> ${line}`).join('\n')}`);
	if (!quoted.length) return '';
	const text = quoted.join('\n\n');
	return `## The last messages of the chat, word for word\n\n${text.length > LAST_MESSAGES_MAX ? `(older text cut)\n${text.slice(-LAST_MESSAGES_MAX)}` : text}`;
}

const busyWithAsks = (ctx: DashboardContext, project: string): boolean => [...ctx.chat.askJobs.values()].some((job) => job.projectId === project && job.state !== 'failed');

const STILL_ANSWERING = 'the Brainstorm session was still answering';

export async function brainstormDriver(input: HandoffStepInput): Promise<HandoffOutcome> {
	const { ctx, plan, card, ref } = input;
	const { handoff } = card;
	if (!chatEngineOn(ctx)) return { fail: engineOffError(ctx) };
	const project = card.project;
	const host = await chatHostsOf(ctx).ask(project);
	const sessionId = host?.status?.sessionId ?? '';
	const old = sessionId === handoff.oldSession ? host : undefined;
	const fresh = sessionId && sessionId !== handoff.oldSession ? host : undefined;
	const answering = (session: ChatHostConnection) => busyWithAsks(ctx, project) || session.status?.state === 'working';
	switch (handoff.state.step) {
		case 'requested': {
			const parts = brainstormParts();
			if (!parts.ok) return { fail: parts.error };
			if (!old) return { fail: 'the Brainstorm session this card hands over is not running' };
			if (answering(old)) return { busy: STILL_ANSWERING };
			const blocked = hostBlocker(old);
			if (blocked) return { wait: blocked };
			input.advance({ type: 'ask' });
			return null;
		}
		case 'writing': {
			if (!old) return { fail: 'the Brainstorm session stopped before it wrote the handoff' };
			const file = (text: string | null): HandoffOutcome => {
				const written = writeHandoff({ ref, stateDir: ctx.stateDir, text, addition: lastMessages(old.mirror.rows()) }, BY);
				return written.ok ? null : { fail: written.error };
			};
			const head = brainstormHead(card.id, 'write', handoff.stepAt);
			if (input.sent) {
				const reply = await finishedReply(old, head);
				if (old.status?.state === 'idle' && cutOff(old.mirror.rows(), head)) return { fail: CUT_OFF };
				if (reply) return file(reply.slice(0, HANDOFF_TEXT_MAX));
				return awaitText(input, head, waitingOnCard(old) ? { doubt: ON_A_CARD } : old.status?.state === 'idle' ? 'idle' : answering(old) ? 'busy' : { doubt: NOT_RUNNING }, () => file(null));
			}
			if (answering(old)) return { busy: STILL_ANSWERING };
			const blocked = hostBlocker(old);
			if (input.overdue) return { fail: `the old session was never asked${blocked ? `: ${blocked}` : ''}` };
			const parts = brainstormParts();
			if (!parts.ok) return { fail: parts.error };
			return blocked ? { wait: blocked } : deliver(input, old, brainstormWriteMessage(head, parts.write), 'the handoff message');
		}
		// No second look before the stop, unlike a main session: this one has no agent or question tool (ask-policy.ts), a question in its reply
		// is part of the text, and the routes that would give it work refuse while it hands over (brainstormHandingOver).
		case 'written':
			input.advance({ type: 'clear' });
			return null;
		case 'clearing': {
			if (old) {
				if (!input.live()) return null;
				if (!(await old.stop())) return { wait: 'the Brainstorm session did not stop' };
				appendTraceEvent(plan.traceRoot, { trace: card.trace || 'tr_legacy', plan: plan.id, actor: 'daemon', session: handoff.oldSession, action: 'ask.stop', target: plan.id, detail: `Brainstorm session ${handoff.oldSession.slice(0, 8)} stopped for its handoff` });
				ctx.chat.askOrient.delete(project);
				ctx.chat.askSavedRev.delete(project);
			}
			input.advance({ type: 'cleared' });
			return null;
		}
		case 'starting': {
			const parts = brainstormParts();
			if (!parts.ok) return { fail: parts.error };
			// A session that runs already is used, so a restarted server never starts a second one.
			if (!fresh) {
				if (input.sent) return { wait: 'the new Brainstorm session stopped before it took over' };
				if (!input.live()) return null;
				const started = await startFresh(ctx, plan, { actor: 'user' });
				if (!started.ok) return started.status === 429 ? { wait: started.error } : { fail: started.error };
				return null;
			}
			const head = brainstormHead(card.id, 'take over', handoff.stepAt);
			if (!input.sent) {
				const blocked = hostBlocker(fresh);
				return blocked ? { wait: blocked } : deliver(input, fresh, brainstormTakeOverMessage(head, card.id, parts.takeOver, card.body), 'the take over message');
			}
			const reply = await finishedReply(fresh, head);
			if (fresh.status?.state === 'idle' && cutOff(fresh.mirror.rows(), head)) return { fail: CUT_OFF };
			if (!reply) return { wait: 'the new Brainstorm session did not answer the take over' };
			if (!input.live()) return null;
			const taken = takeHandoff(ref, { session: sessionId, note: reply.split('\n')[0] ?? 'taken over' }, BY);
			if (!taken.ok) return { fail: taken.error };
			const finished = finishHandoff(ref, BY);
			return finished.ok ? null : { fail: finished.error };
		}
		default:
			return null;
	}
}
