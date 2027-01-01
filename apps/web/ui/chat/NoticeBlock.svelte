<script lang="ts">
	// One harness block of a prompt, drawn as a compact notice instead of the user's words (notice-parse.ts, notice-view.ts): a task notification
	// (status icon, summary as the title, id and duration as meta, details folded), a security review (warning style), an agent hand-back
	// (Markdown, folded when long), a reminder or hook output (one muted line, folded), a system notification and a local command (a chip, output
	// folded). Every field is untrusted text, drawn as {...}; the hand-back's Markdown goes through the same parser as a reply, with no visuals.
	// Open or closed is the element's own state, per row and not kept.
	import MarkdownBlock from '../docs/MarkdownBlock.svelte';
	import { parseMarkdown } from '../lib/markdown.ts';
	import CodeBlock from './CodeBlock.svelte';
	import type { NoticeSegment } from './notice-parse.ts';
	import { commandChip, firstLine, handbackTitle, hookLabel, isLong, reminderLabel, systemNotificationLabel, taskDetails, taskIcon, taskMeta, taskTitle } from './notice-view.ts';

	let { segment }: { segment: Exclude<NoticeSegment, { kind: 'text' }> } = $props();
</script>

{#if segment.kind === 'task'}
	<details class="chat-notice is-task" data-status={segment.status} data-security={segment.security ? 'true' : undefined}>
		<summary>
			<span class="notice-icon" aria-hidden="true">{taskIcon(segment)}</span>
			<span class="notice-title">{taskTitle(segment)}</span>
			<span class="notice-meta">{taskMeta(segment)}</span>
		</summary>
		{#each taskDetails(segment) as section (section.label)}
			<div class="notice-section"><div class="notice-label">{section.label}</div><div class="notice-text">{section.text}</div></div>
		{:else}
			<div class="notice-text is-quiet">No details.</div>
		{/each}
	</details>
{:else if segment.kind === 'agent-message'}
	<details class="chat-notice is-handback" open={!isLong(segment.body)}>
		<summary>
			<span class="notice-icon" aria-hidden="true">↩</span>
			<span class="notice-title">{handbackTitle(segment.from)}</span>
			{#if isLong(segment.body)}<span class="notice-meta">{firstLine(segment.body, 60)}</span>{/if}
		</summary>
		<div class="doc-body chat-md notice-md">
			{#each parseMarkdown(segment.body) as block, index (index)}
				{#if block.type === 'code'}<CodeBlock text={block.text} lang={block.lang} />{:else}<MarkdownBlock {block} assets={null} />{/if}
			{/each}
		</div>
	</details>
{:else if segment.kind === 'command'}
	{#if segment.name || segment.output || !segment.caveat}
		<details class="chat-notice is-command">
			<summary>
				<span class="notice-chip">{commandChip(segment.name, segment.args)}</span>
				{#if segment.output}<span class="notice-meta">{firstLine(segment.output, 80)}</span>{:else}<span class="notice-meta">no output</span>{/if}
			</summary>
			{#if segment.output}<div class="notice-text">{segment.output}</div>{/if}
		</details>
	{:else}
		<div class="chat-notice is-line"><span class="notice-meta">Local command caveat</span></div>
	{/if}
{:else}
	<details class="chat-notice is-quiet-line" data-kind={segment.kind}>
		<summary>
			<span class="notice-label-inline">{segment.kind === 'reminder' ? reminderLabel : segment.kind === 'hook' ? hookLabel(segment.name) : systemNotificationLabel}</span>
			<span class="notice-meta">{firstLine(segment.text, 70)}</span>
		</summary>
		<div class="notice-text">{segment.text}</div>
	</details>
{/if}

<style>
	.chat-notice { align-self: stretch; max-width: min(46rem, 100%); box-sizing: border-box; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); font-size: 0.8rem; color: var(--fg-muted); }
	.chat-notice summary { display: flex; align-items: baseline; gap: 0.4rem; padding: 0.3rem 0.6rem; cursor: pointer; min-width: 0; }
	.chat-notice summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
	.chat-notice.is-line { padding: 0.2rem 0.6rem; }
	.notice-icon { flex: none; width: 1.1rem; text-align: center; font-weight: 700; }
	.notice-title { color: var(--fg); font-weight: 600; overflow-wrap: anywhere; flex: 1 1 8rem; min-width: 0; }
	.notice-meta { font-size: 0.72rem; color: var(--fg-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
	.is-task summary .notice-meta { flex: none; }
	.notice-label-inline { flex: none; font-weight: 600; }
	.notice-chip { flex: none; padding: 0 0.45rem; border-radius: 999px; background: var(--bg-sunken); border: 1px solid var(--border); color: var(--fg); font-family: ui-monospace, monospace; font-size: 0.75rem; }
	.notice-section { padding: 0 0.6rem 0.4rem 1.7rem; }
	.notice-label { font-size: 0.7rem; text-transform: none; letter-spacing: 0; color: var(--fg-faint); }
	.notice-text { padding: 0 0.6rem 0.4rem; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.4; max-height: 18rem; overflow-y: auto; }
	.notice-section .notice-text { padding: 0; }
	.notice-text.is-quiet { color: var(--fg-faint); }
	.notice-md { padding: 0 0.6rem 0.5rem; font-size: 0.85rem; color: var(--fg); }
	.is-task[data-status='completed'] .notice-icon { color: var(--status-done-fg, var(--fg)); }
	.is-task[data-status='failed'] .notice-icon { color: var(--status-blocked-fg); }
	.is-task[data-security='true'] { background: var(--status-waiting-bg); border-color: var(--status-waiting-fg); color: var(--status-waiting-fg); }
	.is-task[data-security='true'] .notice-title, .is-task[data-security='true'] .notice-meta { color: var(--status-waiting-fg); }
	.is-quiet-line, .is-command { background: transparent; border-style: dashed; }
	@media (max-width: 700px) {
		.notice-meta { white-space: normal; }
		.chat-notice summary { flex-wrap: wrap; }
	}
</style>
