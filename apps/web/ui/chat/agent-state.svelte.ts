// The open subagent view of one chat (the Main session tab, or one peer window): the agents opened one from another, the rows of the one on
// show and the polling that keeps them live. Each chat makes its own AgentDrill; the polling runs only while a view is open.

import { pageId } from '../lib/state.svelte.ts';
import { errorMessage } from '../lib/format.ts';
import type { ChatAgentReply, ChatRow, ChatToolRow } from '../lib/types.ts';
import { AGENT_POLL_MS, agentMissingText, agentUrl, popStep, pushStep, shouldPollAgent, stepOf, type AgentStep } from './agent-view.ts';
import { highestRev, nextRows } from './chat-view.ts';

export class AgentDrill {
	/** The agents opened one from another; the last is on show, none means the conversation shows. */
	stack = $state.raw<readonly AgentStep[]>([]);
	rows = $state.raw<readonly ChatRow[]>([]);
	meta = $state.raw<ChatAgentReply['meta'] | null>(null);
	/** Set when the transcript did not come or the server was unreachable. */
	problem = $state('');
	cut = $state(false);
	/** True until the first reply of the agent on show. */
	loading = $state(false);

	// Bookkeeping nothing renders. `generation` drops a reply that arrives after the view moved on.
	#generation = 0;
	#since = 0;
	#epoch = '';
	#missing = 0;
	#fetching = false;
	#session: string | undefined;
	#timer: ReturnType<typeof setInterval> | undefined;

	get open(): boolean {
		return this.stack.length > 0;
	}

	/** Opens an Agent call's transcript. `session` names the peer session the call is in; nested agents stay in it. */
	openAgent = (tool: ChatToolRow, session?: string): void => {
		if (this.stack.length === 0) this.#session = session;
		this.#show(pushStep(this.stack, stepOf(tool)));
	};

	/** One view up. */
	back = (): void => {
		this.#show(popStep(this.stack));
	};

	/** Back to the conversation, whatever the depth. */
	close = (): void => {
		this.#show([]);
	};

	dispose = (): void => {
		this.close();
	};

	#show(stack: AgentStep[]): void {
		this.#generation += 1;
		this.stack = stack;
		this.rows = [];
		this.meta = null;
		this.problem = '';
		this.cut = false;
		this.#since = 0;
		this.#epoch = '';
		this.#missing = 0;
		this.#fetching = false;
		clearInterval(this.#timer);
		this.#timer = undefined;
		if (stack.length === 0) return;
		this.loading = true;
		void this.#refresh();
		this.#timer = setInterval(() => {
			if (shouldPollAgent({ open: this.open, finished: this.meta?.finished === true, hidden: document.hidden, missing: this.#missing })) void this.#refresh();
		}, AGENT_POLL_MS);
	}

	async #refresh(): Promise<void> {
		const step = this.stack.at(-1);
		if (!step || this.#fetching) return;
		const generation = this.#generation;
		this.#fetching = true;
		try {
			const res = await fetch(agentUrl(pageId, step, this.#since, this.#epoch, this.#session));
			if (generation !== this.#generation) return;
			if (res.status === 404) {
				this.#missing += 1;
				this.problem = agentMissingText(this.#missing);
				this.loading = false;
				return;
			}
			if (!res.ok) {
				this.problem = `The transcript could not be read (HTTP ${res.status}).`;
				this.loading = false;
				return;
			}
			const data: ChatAgentReply = await res.json();
			if (generation !== this.#generation) return;
			this.#missing = 0;
			this.problem = '';
			this.loading = false;
			this.#epoch = data.epoch;
			this.meta = data.meta;
			this.cut = data.cut;
			this.rows = nextRows(this.rows, data);
			this.#since = highestRev(this.rows);
		} catch (err) {
			if (generation === this.#generation) {
				this.problem = `Could not reach the dashboard server (${errorMessage(err)}).`;
				this.loading = false;
			}
		} finally {
			// A newer view's fetch may be running: only this generation's own flag is cleared.
			if (generation === this.#generation) this.#fetching = false;
		}
	}
}
