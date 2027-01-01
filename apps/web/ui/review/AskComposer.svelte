<script lang="ts">
	// The one Ask composer, mounted in the Brainstorm panel (ReviewSection) and under the Brainstorm session's chat in the Sessions tab (the chat-engine add-on's
	// AskLogSection). The Main session's composer (ChatComposer) with the Brainstorm session's rules: Enter sends, Shift+Enter is a newline, an IME composition
	// keeps its Enter and blank text never sends (askEnterSubmits). What a send does is the mount's: the Brainstorm panel makes a new ask card per question
	// (with the chat-engine add-on on, the same chat message as the Sessions tab, POST /api/ask/chat, never a card; with it off, addAsk: POST /api/brainstorm/add); the Sessions tab chat passes `send` for the same message. Each mount keeps its own draft.
	import type { Snippet } from 'svelte';
	import ChatComposer from '../chat/ChatComposer.svelte';
	import { perDashboardKey } from '../lib/base.ts';
	import { pageId } from '../lib/state.svelte.ts';
	import { askSessionOn } from './ask-answer.svelte.ts';
	import { MessageHistory, historyKey } from '../chat/input-history.ts';
	import { brainstorm, sendFromPanel } from './brainstorm-state.svelte.ts';
	import { askMenuCommands, type AskSkill } from '@agent-planner/core/domain/slash-commands.ts';
	import { askSettingCommand, type AskSettings } from '@agent-planner/core/domain/ask-settings.ts';
	import { askSessionCommand, askSettingHelp, askSettingRequest, commandHints, filledDraft } from '../chat/engine-view.ts';
	import { ASK_MAX_CHARS, askEnterSubmits } from './review-view.ts';

	/** What the field says with the chat-engine add-on off: a send makes an ask card. */
	const PLACEHOLDER = 'Ask (saved to Brainstorm)';
	/** What the field says with the add-on on, in both mounts: a send is a chat message to the Brainstorm session. */
	const CHAT_PLACEHOLDER = 'Discuss with the Brainstorm session (nothing is saved until Save as card)';

	/** The one-row composer has no room for the long words: the field is one line. */
	const ONE_ROW_PLACEHOLDER = 'Discuss with Brainstorm';

	let {
		idPrefix,
		box,
		send: sendFn,
		oncommand,
		onsetting,
		settings = null,
		skills = [],
		placeholder = askSessionOn() ? CHAT_PLACEHOLDER : PLACEHOLDER,
		sendLabel = askSessionOn() ? 'Send' : 'Ask',
		disabled = false,
		oneRow = false,
		onsent,
		onstop,
		controls,
	}: {
		/** The ids of the form, the field, the button and the status line start with it (`brainstorm`, `ask-log`). */
		idPrefix: string;
		/** The mount's own draft: `{ draft }`, a $state object. */
		box: { draft: string };
		/** What a send does with the box: the default is the Brainstorm panel's: a chat message to the Brainstorm session (an ask card per question only with the add-on off). */
		send?: (box: { draft: string }) => Promise<void>;
		/** The Brainstorm session chat's `/` commands: a draft that is exactly one runs it (never sent as text) and a `/` shows the menu. Absent in the Brainstorm panel. */
		oncommand?: (command: 'clear' | 'compact') => Promise<string>;
		/** `/model <name>` and `/effort <level>` typed as the whole draft (the Brainstorm session chat only): saves the choice through the guarded control route, never sent as text. */
		onsetting?: (change: { model: string } | { effort: string }) => Promise<{ ok: boolean; message: string }>;
		/** The project's saved model and effort, for the reply to a bare `/model` or `/effort`. */
		settings?: AskSettings | null;
		/** The skills the `/` menu lists after the commands: a message that starts with one is sent as typed and the server adds its instructions. */
		skills?: readonly AskSkill[];
		placeholder?: string;
		sendLabel?: string;
		disabled?: boolean;
		/** The Brainstorm panel's composer: one line (field, Send, a ... menu with the session's controls). */
		oneRow?: boolean;
		/** Called after a question was added (the Brainstorm session chat reads its rows again). */
		onsent?: () => void;
		/** Shows a Stop button for the Brainstorm session's current turn (the chat mount). */
		onstop?: () => void;
		/** After Stop: the Brainstorm session's control (the chat-engine add-on's, in the Brainstorm mount). */
		controls?: Snippet;
	} = $props();

	let sending = $state(false);
	// Up and Down recall what the user sent from this box (the last 50, per dashboard, page and box).
	const history = $derived(new MessageHistory(typeof localStorage === 'undefined' ? null : localStorage, historyKey(pageId, idPrefix, perDashboardKey)));

	const hints = $derived(oncommand ? commandHints(box.draft, askMenuCommands(skills)) : []);

	async function send(): Promise<void> {
		if (sending) return;
		history.add(box.draft);
		const setting = oncommand && onsetting ? askSettingCommand(box.draft) : null;
		if (setting && onsetting) {
			if (!setting.value) {
				brainstorm.status = askSettingHelp(setting.kind, settings);
				return;
			}
			const request = askSettingRequest(setting.kind, setting.value);
			if ('error' in request) {
				brainstorm.status = request.error;
				return;
			}
			sending = true;
			box.draft = '';
			brainstorm.status = `/${setting.kind}...`;
			const result = await onsetting(request.body);
			brainstorm.status = result.ok ? `/${setting.kind} ${setting.value} saved${result.message ? `: ${result.message}` : ''}` : `/${setting.kind} not run: ${result.message}`;
			sending = false;
			onsent?.();
			return;
		}
		const command = oncommand ? askSessionCommand(box.draft) : null;
		if (command) {
			sending = true;
			box.draft = '';
			brainstorm.status = `/${command}...`;
			const refused = (await oncommand?.(command)) ?? '';
			brainstorm.status = refused ? `/${command} not run: ${refused}` : `/${command} done.`;
			sending = false;
			onsent?.();
			return;
		}
		sending = true;
		await (sendFn ?? sendFromPanel)(box);
		sending = false;
		onsent?.();
	}
</script>

<!-- The `/` menu of the Brainstorm session chat: picking a hint only fills the box; the command runs when it is sent, as the whole message. -->
{#snippet aboveInput()}
	{#if hints.length}
		<ul class="chat-hints" id={`${idPrefix}-hints`} role="listbox" aria-label="Brainstorm session commands">
			{#each hints as hint (hint.command)}
				<li role="option" aria-selected="false" class="chat-hint">
					<button type="button" class="chat-hint-btn" tabindex="-1" onmousedown={(event) => event.preventDefault()} onclick={() => { box.draft = filledDraft(hint); document.getElementById(`${idPrefix}-input`)?.focus(); }}>
						<span class="mono">{hint.command}</span>
						<span class="chat-hint-note">{hint.description}</span>
					</button>
				</li>
			{/each}
		</ul>
	{/if}
{/snippet}

<ChatComposer
	formId={`${idPrefix}-form`}
	inputId={`${idPrefix}-input`}
	sendId={`${idPrefix}-ask`}
	statusId={`${idPrefix}-status`}
	label="Ask a question (no work starts)"
	placeholder={oneRow ? ONE_ROW_PLACEHOLDER : placeholder}
	{sendLabel}
	askRow
	{oneRow}
	bind:draft={box.draft}
	maxlength={ASK_MAX_CHARS}
	{disabled}
	sendDisabled={sending || brainstorm.busy}
	stopTitle="Interrupt the Brainstorm session's current turn"
	status={brainstorm.status}
	onsubmit={(event) => {
		event.preventDefault();
		void send();
	}}
	onkeydown={(event) => {
		if (!askEnterSubmits(event, box.draft, sending || brainstorm.busy)) return;
		event.preventDefault();
		void send();
	}}
	{onstop}
	{controls}
	{aboveInput}
	{history}
	historyOff={hints.length > 0}
/>
