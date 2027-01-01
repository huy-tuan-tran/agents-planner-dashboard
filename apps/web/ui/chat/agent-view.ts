// What the subagent view shows, with no DOM: which tool rows open a transcript, the request, the stack of agents opened one from another, the
// back button's label and the header's status line. Pure, so it is unit tested; agent-state.svelte.ts polls and AgentView.svelte draws.
// The agent's name, description and every row are transcript text, drawn as text only.

import { pageQueryOf } from '../lib/page-ref.ts';
import type { ChatAgentReply, ChatToolRow } from '../lib/types.ts';
import { url } from '../lib/base.ts';

/** One open agent: the Agent call that started it (its transcript is found by that id), and the agent id when the result named one. */
export interface AgentStep {
	tool: string;
	agentId: string | undefined;
	/** What the Agent call was for, the back button's label for the view it opened from. */
	label: string;
}

export const AGENT_POLL_MS = 2000;
/** A transcript that is not there yet is waited for about this long (the file appears a moment after the call). */
export const AGENT_WAIT_ATTEMPTS = 15;

const AGENT_TOOLS: readonly string[] = ['Agent', 'Task'];

/** Whether a tool row is a call that ran a subagent, so it gets an Open transcript button. */
export const opensAgent = (tool: ChatToolRow): boolean => AGENT_TOOLS.includes(tool.name);

export const stepOf = (tool: ChatToolRow): AgentStep => ({ tool: tool.id, agentId: tool.agentId, label: tool.input });

/** The request for the agent a step names, inside the session a peer window reads (none: the page's own chat session). */
export function agentUrl(page: string, step: AgentStep, since: number, epoch: string, session?: string): string {
	const named = step.agentId ? `&agent=${encodeURIComponent(step.agentId)}` : '';
	const peer = session ? `&session=${encodeURIComponent(session)}` : '';
	return url(`/api/chat-agent?${pageQueryOf(page)}&tool=${encodeURIComponent(step.tool)}${named}${peer}&since=${since}&epoch=${encodeURIComponent(epoch)}`);
}

/** The stack after opening an agent from the current view. */
export const pushStep = (stack: readonly AgentStep[], step: AgentStep): AgentStep[] => (stack.some((open) => open.tool === step.tool) ? [...stack] : [...stack, step]);

/** The stack after Back: one view up, the root (the conversation) when it was the only agent. */
export const popStep = (stack: readonly AgentStep[]): AgentStep[] => stack.slice(0, -1);

/** Back's label: the parent agent's call, or the conversation the first agent was opened from. */
export function backLabel(stack: readonly AgentStep[], rootLabel: string): string {
	const parent = stack.at(-2);
	return `Back to ${parent ? parent.label || 'the parent agent' : rootLabel}`;
}

/** Who wrote a user-role row of a subagent's transcript: the agent it ran under, never the user, who cannot type to a subagent. */
export const agentPromptSpeaker = (stack: readonly AgentStep[]): string => (stack.length > 1 ? 'Prompt from its parent agent' : 'Prompt from the session');

/** The header's title: the agent's type and what it was asked to do, else the call's own text. */
export function agentTitle(meta: ChatAgentReply['meta'] | null, step: AgentStep | undefined): string {
	const type = meta?.agentType.trim() ?? '';
	const description = meta?.description.trim() || step?.label || '';
	return [type, description].filter(Boolean).join(': ') || 'Subagent';
}

/** The header's status: waiting for the file, running (with its model), or finished. */
export function agentStatusText(meta: ChatAgentReply['meta'] | null, waiting: boolean): string {
	if (!meta) return waiting ? 'Waiting for the transcript...' : '';
	const state = meta.finished ? 'finished' : 'running';
	return meta.model ? `${state} · ${meta.model}` : state;
}

/** What the view says when the transcript did not come: still waited for, or given up on. */
export const agentMissingText = (attempts: number): string => (attempts < AGENT_WAIT_ATTEMPTS ? 'Waiting for the transcript...' : 'No transcript was found for this agent.');

/** Whether the next tick asks again: only an open view of an agent that has not finished and whose transcript is not given up on, on a shown page. */
export const shouldPollAgent = ({ open, finished, hidden, missing }: { open: boolean; finished: boolean; hidden: boolean; missing: number }): boolean => open && !finished && !hidden && missing < AGENT_WAIT_ATTEMPTS;

export const CUT_NOTE = 'Only the last part of this long transcript is shown.';
