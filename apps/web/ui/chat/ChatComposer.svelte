<script lang="ts">
	// The box under a conversation: the message field, Send, Stop (the current turn) and a status line. The Main session tab and the Ask panel both
	// draw it; the Main session fills the slots with its `/` hints, pasted images, the auto-mode confirmation and its selectors, the Ask panel
	// with its own End session button. `draft` is the page's own state, so each chat keeps its text.
	import { tick, type Snippet } from 'svelte';
	import type { MessageHistory } from './input-history.ts';

	let {
		formId,
		inputId,
		sendId,
		statusId,
		label,
		placeholder,
		draft = $bindable(),
		maxlength,
		disabled,
		sendDisabled,
		stopTitle,
		sendLabel = 'Send',
		askRow = false,
		oneRow = false,
		status,
		dragging = false,
		ariaControls,
		onsubmit,
		onkeydown,
		oninput,
		onpaste,
		ondragover,
		ondragleave,
		ondrop,
		onstop,
		onstatusupdate,
		aboveInput,
		extras,
		controls,
		history,
		historyOff = false,
	}: {
		formId: string;
		inputId: string;
		sendId: string;
		statusId: string;
		label: string;
		placeholder: string;
		draft: string;
		maxlength: number;
		/** The field and Stop are off (nothing to type into). */
		disabled: boolean;
		/** Send is off while a send is under way, besides `disabled`. */
		sendDisabled: boolean;
		stopTitle: string;
		/** The send button's words. */
		sendLabel?: string;
		/** The ask composer's row: the status on the left (cut short with an ellipsis), the buttons on the right, one row that does not wrap. */
		askRow?: boolean;
		/** One line: the field, Send and a ... menu holding the `controls`; the status line shows only when it has text. */
		oneRow?: boolean;
		status: string;
		dragging?: boolean;
		ariaControls?: string;
		onsubmit: (event: SubmitEvent) => void;
		onkeydown: (event: KeyboardEvent) => void;
		oninput?: () => void;
		onpaste?: (event: ClipboardEvent) => void;
		ondragover?: (event: DragEvent) => void;
		ondragleave?: () => void;
		ondrop?: (event: DragEvent) => void;
		/** Stop for the current turn; none draws no Stop button (the ask composer in the Brainstorm panel). */
		onstop?: () => void;
		/** The Update status button next to Send (the Main session chat only): sends the user's own "update status" like a typed message. */
		onstatusupdate?: () => void;
		/** Over the field: the `/` hints. */
		aboveInput?: Snippet;
		/** Between the field and the buttons: images waiting, a confirmation. */
		extras?: Snippet;
		/** After Stop, before the status: selectors or extra buttons. */
		controls?: Snippet;
		/** The box's sent messages: Up and Down recall them (input-history.ts). The mount adds each message it sends. */
		history?: MessageHistory;
		/** A menu the arrows belong to is open: the arrows are not recall then. */
		historyOff?: boolean;
	} = $props();

	// The field grows with its text (CSS `field-sizing: content`, capped in style.css); a browser without it gets the same from the text's scroll height.
	const needsHeightFallback = typeof CSS !== 'undefined' && !CSS.supports('field-sizing', 'content');
	let field: HTMLTextAreaElement | undefined = $state();
	$effect(() => {
		draft;
		if (!needsHeightFallback || !field) return;
		field.style.height = 'auto';
		field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
	});

	// Up and Down walk the user's sent messages, unless the mount's own handler took the key (the `/` hints' arrows call preventDefault) or a menu is open.
	function keydown(event: KeyboardEvent): void {
		onkeydown(event);
		if (event.defaultPrevented || !history || historyOff || disabled || !field) return;
		const recalled = history.recall(event, draft, field.selectionStart, field.selectionEnd);
		if (!recalled) return;
		event.preventDefault();
		draft = recalled.text;
		const box = field;
		void tick().then(() => {
			const at = recalled.caret === 'start' ? 0 : box.value.length;
			box.setSelectionRange(at, at);
		});
	}
</script>

<!-- Images are dropped anywhere on the form; the box is the keyboard's way in (paste). -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<form class="chat-form" id={formId} class:is-dragging={dragging} class:is-one-row={oneRow} {onsubmit} {ondragover} {ondragleave} {ondrop}>
	<label class="visually-hidden" for={inputId}>{label}</label>
	<div class="chat-input-wrap">
		{@render aboveInput?.()}
		<textarea id={inputId} class="chat-input chat-input-grow" rows={oneRow ? 1 : 2} bind:this={field} {maxlength} {placeholder} {disabled} aria-controls={ariaControls} bind:value={draft} {oninput} onkeydown={keydown} {onpaste}></textarea>
	</div>
	{@render extras?.()}
	<div class="chat-actions" class:is-ask-row={askRow} class:is-one-row={oneRow}>
		<button type="submit" class="filter-btn chat-send" id={sendId} disabled={disabled || sendDisabled}>{sendLabel}</button>
		{#if onstatusupdate}
			<button type="button" class="filter-btn" id="chat-status-update" disabled={disabled || sendDisabled} title="Ask the main session for a status update" onclick={onstatusupdate}>Update status</button>
		{/if}
		{#if onstop}
			<button type="button" class="filter-btn" data-key="interrupt" {disabled} title={stopTitle} onclick={onstop}>Stop</button>
		{/if}
		{#if oneRow && controls}
			<details class="chat-more">
				<summary aria-label="Brainstorm session controls" title="The Brainstorm session: its status, Save as card, Start, Restart, Stop">&#8943;</summary>
				<div class="chat-more-pop">{@render controls()}</div>
			</details>
		{:else}
			{@render controls?.()}
		{/if}
		<span class="comment-status" id={statusId} role="status">{status}</span>
	</div>
</form>
