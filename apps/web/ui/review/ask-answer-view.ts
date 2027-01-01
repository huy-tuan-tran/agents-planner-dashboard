// The Brainstorm asks the project's Brainstorm session answers (specs/addons/chat-engine.md, "The Brainstorm session"): what the page sends it and says about it.
// Pure; ask-answer.svelte.ts holds the state and the request. The page asks the session only while the chat-engine add-on is on; with it off an ask is
// answered by the main session as before (`ask.ts answer`).

import type { PageRef } from '../lib/page-ref.ts';

/** One ask the session is answering, from GET /api/ask. */
export interface AskAnswering {
	/** The ask's id. */
	id: string;
	/** The plan or project page that holds the card (its runtime id). */
	plan: string;
	/** The comment it follows up, or '' for the question itself. */
	comment: string;
	state: 'queued' | 'answering' | 'failed';
	error: string;
}

/** POST /api/ask/answer: the card (and the follow-up comment) the session is to answer; the text comes from the card, never from the page. */
export const relayBody = (page: PageRef, id: string, comment?: string): Record<string, unknown> => ({ ...page, id, ...(comment ? { comment } : {}) });

/** Whether an ask goes to the Brainstorm session: only with the chat-engine add-on on. */
export const relayWanted = (chatEngineOn: boolean): boolean => chatEngineOn;

/** The ask's live job, if the session is on it. */
export const answeringOf = (jobs: readonly AskAnswering[], id: string): AskAnswering | undefined => jobs.find((job) => job.id === id);

/** What a card says while the session works on it, or why it could not answer. */
export function answeringLabel(job: AskAnswering): { tag: string; tone: 'working' | 'failed'; title: string } {
	if (job.state === 'failed') return { tag: 'not answered', tone: 'failed', title: `The Brainstorm session could not answer: ${job.error}. The main session can still answer it.` };
	return { tag: job.state === 'queued' ? 'waiting for the session...' : 'answering...', tone: 'working', title: 'The Brainstorm session is working on it; its reply is saved here as the answer.' };
}

/** What the Brainstorm box says after the ask was added and the session was asked (an empty `error`: it was). */
export function askAddedStatus({ relayed, error }: { relayed: boolean; error: string }): string {
	if (!relayed) return 'Added. A session answers it read only; no work starts.';
	return error ? `Added. The Brainstorm session could not take it (${error}): the main session can still answer it.` : 'Added. The Brainstorm session is answering it read only; no work starts.';
}

/** How long to wait before reading the session again: quickly while it works on an ask, slowly otherwise. */
export const askReadMs = (jobs: readonly AskAnswering[], running: boolean): number => (jobs.some((job) => job.state !== 'failed') ? 800 : running ? 3000 : 6000);
