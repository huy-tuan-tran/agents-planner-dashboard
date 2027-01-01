<script lang="ts">
	// One row of the chat that is not a tool call: a prompt (its text and pasted images) or a reply (ReplyBody: markdown, highlighted code and
	// visuals), collapsed thinking, or a status line (a Dashboard check or a message from another session folds its text under it). Transcript
	// text is untrusted, so everything here is {...} text; links and paths stay text.
	import type { ChatRow } from '../lib/types.ts';
	import ChatPicture from './ChatPicture.svelte';
	import NoticeBlock from './NoticeBlock.svelte';
	import ReplyBody from './ReplyBody.svelte';
	import { pageId } from '../lib/state.svelte.ts';
	import { hasUserWords, rowSegments, userWords } from './notice-view.ts';
	import { CLIPPED_MARK, imageLabel, isFoldedStatus, rowMeta, statusLabel } from './chat-view.ts';

	// The id the dashboard recorded for the user's own message: small beside it, click to copy (what a gated action cites with --user-msg).
	let copied = $state(false);
	async function copyId(id: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(id);
			copied = true;
			setTimeout(() => (copied = false), 1200);
		} catch {
			// no clipboard: the id stays readable beside the message
		}
	}

	let { row, speaker = 'Main session', promptSpeaker, link = null, onretry }: { row: Exclude<ChatRow, { kind: 'tool' }>; speaker?: string; promptSpeaker?: string; link?: { hash: string; label: string } | null; onretry?: (id: string) => void } = $props();
	// A user row's harness blocks (task notifications, reminders, hook output, hand-backs, commands) are drawn as notices; only its own words
	// keep the "You" bubble, and a row of blocks only has none.
	const segments = $derived(row.kind === 'text' ? rowSegments(row) : []);
</script>

{#if row.kind === 'text' && !hasUserWords(segments)}
	<div class="chat-notices" data-role="notice">
		{#each segments as segment, index (index)}{#if segment.kind !== 'text'}<NoticeBlock {segment} />{/if}{/each}
		{#each row.images as image, index (index)}<ChatPicture source={{ kind: 'block', image }} name={imageLabel(image)} />{/each}
		{#if row.clipped}<div class="chat-note">{CLIPPED_MARK}</div>{/if}
	</div>
{:else if row.kind === 'text'}
	{#each segments as segment, index (index)}
		{#if segment.kind !== 'text'}<NoticeBlock {segment} />{/if}
	{/each}
	<div class="chat-msg" data-role={row.msgSource === 'injected' ? 'injected' : (row.sender ?? row.role)}>
		<div class="chat-meta">{rowMeta(row, speaker, promptSpeaker)}{#if row.role === 'user' && row.msgId && row.sender !== 'main-session'}  <button type="button" class="chat-msg-id" title="The id of this message: click to copy" onclick={() => copyId(row.msgId ?? '')}>{copied ? 'copied' : row.msgId}</button>{/if}{#if link}  <button type="button" class="chat-card-link" onclick={() => (location.hash = link.hash)}>{link.label}</button>{/if}{#if row.retryId && onretry}  <button type="button" class="chat-card-link chat-retry" onclick={() => onretry(row.retryId ?? '')}>Retry</button>{/if}</div>
		{#if row.role === 'assistant'}
			<ReplyBody text={row.text} />
		{:else}
			<div class="chat-text">{userWords(segments, row.text)}</div>
		{/if}
		{#each row.images as image, index (index)}<ChatPicture source={{ kind: 'block', image }} name={imageLabel(image)} />{/each}
		{#if row.pasted?.length}
			<div class="chat-pasted" data-role="pasted-images">
				{#each row.pasted as name (name)}<ChatPicture source={{ kind: 'pasted', page: pageId, name }} name="pasted image" />{/each}
			</div>
		{/if}
		{#if row.clipped}<div class="chat-note">{CLIPPED_MARK}</div>{/if}
	</div>
{:else if row.kind === 'thinking'}
	<details class="chat-thinking">
		<summary>Thinking</summary>
		<div class="chat-text">{row.text}</div>
		{#if row.clipped}<div class="chat-note">{CLIPPED_MARK}</div>{/if}
	</details>
{:else if isFoldedStatus(row)}
	<details class="chat-status" data-status={row.status}>
		<summary>{statusLabel(row)}</summary>
		<div class="chat-text">{row.text}</div>
		{#if row.clipped}<div class="chat-note">{CLIPPED_MARK}</div>{/if}
	</details>
{:else}
	<div class="chat-status" data-status={row.status} role={row.status === 'usage-limit' || row.status === 'api-error' ? 'alert' : undefined}>{statusLabel(row)}</div>
{/if}

<style>
	.chat-notices { display: flex; flex-direction: column; gap: 0.3rem; align-self: stretch; max-width: min(46rem, 100%); }
	.chat-msg-id { margin-left: 0.4rem; padding: 0; border: 0; background: none; font: inherit; font-size: 0.68rem; color: var(--fg-faint); cursor: pointer; font-family: var(--mono, monospace); }
	.chat-msg-id:hover { color: var(--fg-muted); text-decoration: underline; }
	.chat-pasted { display: flex; flex-wrap: wrap; gap: 0.4rem; margin-top: 0.3rem; }
	.chat-pasted :global(.chat-picture) { margin: 0; width: 7rem; }
	.chat-pasted :global(.chat-image-open img) { max-height: 5.5rem; width: 100%; object-fit: cover; }
	.chat-note { margin-top: 0.25rem; font-size: 0.72rem; opacity: 0.75; }
	.chat-thinking, details.chat-status { align-self: stretch; font-size: 0.8rem; color: var(--fg-muted); }
	.chat-thinking summary, details.chat-status summary { cursor: pointer; }
	.chat-thinking .chat-text, details.chat-status .chat-text { margin-top: 0.3rem; padding-left: 0.6rem; border-left: 2px solid var(--border); font-size: 0.8rem; }
	.chat-status { align-self: center; max-width: 100%; text-align: center; font-size: 0.78rem; color: var(--fg-faint); overflow-wrap: anywhere; }
	details.chat-status { text-align: left; }
	.chat-status[data-status='usage-limit'], .chat-status[data-status='api-error'] { padding: 0.2rem 0.6rem; border-radius: 999px; background: var(--status-blocked-bg); color: var(--status-blocked-fg); }
</style>
