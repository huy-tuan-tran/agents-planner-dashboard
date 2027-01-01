<script lang="ts">
	// The conversation of a chat: the rows (messages, folded tool runs, status lines), the empty state and the "N new" pill. The Main session tab
	// and the Ask panel both draw it; each keeps its own scroll bookkeeping (`onscroll`, `onjump`) and its own element ids. Row text is untrusted,
	// so ChatRow and ToolRun draw it as {...} text.
	import type { ChatToolRow } from '../lib/types.ts';
	type ChatRowItem = Extract<ChatItem, { type: 'row' }>['row'];
	import ChatRow from './ChatRow.svelte';
	import QuestionBlock from './QuestionBlock.svelte';
	import ToolRun from './ToolRun.svelte';
	import ChatStatusRow from './ChatStatusRow.svelte';
	import type { ChatRow as ChatRowData } from '../lib/types.ts';
	import { newBelowLabel, type ChatItem } from './chat-view.ts';

	let {
		id,
		pillId,
		label,
		items,
		emptyText = null,
		newBelow = 0,
		live = true,
		speaker = 'Main session',
		promptSpeaker,
		hidden = false,
		onscroll,
		onjump,
		onOpenAgent,
		rowLink,
		onretry,
		working,
	}: {
		id: string;
		pillId: string;
		label: string;
		items: readonly ChatItem[];
		emptyText?: string | null;
		newBelow?: number;
		/** Whether the session is running: only then does the last run of tool calls show its calls as running. */
		live?: boolean;
		speaker?: string;
		promptSpeaker?: string;
		hidden?: boolean;
		onscroll: (log: HTMLElement) => void;
		onjump: () => void;
		onOpenAgent?: (tool: ChatToolRow) => void;
		/** A link to draw on a text row's meta line (the Brainstorm session's log links each question and answer to its card). */
		rowLink?: (row: ChatRowItem) => { hash: string; label: string } | null;
		/** Retry on a pending row that was not sent (its `retryId`): sends the same text again. */
		onretry?: (id: string) => void;
		/** What the temporary status row reads (ChatStatusRow.svelte); none draws no row. */
		working?: { rows: readonly ChatRowData[]; hostWorking: boolean | null; waiting: boolean };
	} = $props();
</script>

<div class="chat-log-wrap" class:is-hidden={hidden}>
	<!-- Focusable so the conversation can be scrolled from the keyboard. -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div class="chat-log" {id} role="log" aria-live="polite" aria-label={label} tabindex="0" onscroll={(event) => onscroll(event.currentTarget)}>
		{#if items.length === 0 && emptyText}
			<div class="empty-state">{emptyText}</div>
		{/if}
		{#each items as item, index (item.key)}
			{#if item.type === 'question'}<QuestionBlock tool={item.tool} />{:else if item.type === 'tools'}<ToolRun tools={item.tools} live={live && index === items.length - 1} {onOpenAgent} />{:else}<ChatRow row={item.row} {speaker} {promptSpeaker} link={rowLink?.(item.row) ?? null} {onretry} />{/if}
		{/each}
		{#if working}<ChatStatusRow rows={working.rows} hostWorking={working.hostWorking} waiting={working.waiting} />{/if}
	</div>
	{#if newBelow > 0}
		<button type="button" class="chat-new-pill" id={pillId} title="Scroll to the newest message" onclick={onjump}>{newBelowLabel(newBelow)}</button>
	{/if}
</div>

<style>
	.chat-log-wrap.is-hidden { display: none; }
</style>
