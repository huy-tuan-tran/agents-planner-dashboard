<script lang="ts">
	// A run of tool calls in a row, folded under one header ("Ran 3 commands · Edited 2 files"). Inputs and outputs are transcript text, drawn
	// as {...} text only; an Edit shows its diff instead of its one-line output, and a result's images show, enlargeable.
	import type { ChatToolRow } from '../lib/types.ts';
	import ChatPicture from './ChatPicture.svelte';
	import DiffView from './DiffView.svelte';
	import { opensAgent } from './agent-view.ts';
	import { CLIPPED_MARK, imageLabel, runHeader, showsToolOutput, toolName, toolTitle } from './chat-view.ts';

	// `onOpenAgent` is given where a subagent's transcript can open: an Agent call then gets an Open transcript button.
	let { tools, live, onOpenAgent }: { tools: readonly ChatToolRow[]; live: boolean; onOpenAgent?: (tool: ChatToolRow) => void } = $props();
</script>

<details class="tool-run">
	<summary>{runHeader(tools, live)}</summary>
	{#each tools as tool (tool.id)}
		<div class="tool" class:is-error={tool.isError}>
			<div class="tool-head">
				<span class="tool-name" title={toolTitle(tool)}>{toolName(tool)}</span>
				{#if tool.input}<code class="tool-input">{tool.input}</code>{/if}
				{#if tool.isError}<span class="tool-flag">failed</span>{:else if live && !tool.done}<span class="tool-flag">running</span>{/if}
				{#if onOpenAgent && opensAgent(tool)}<button type="button" class="filter-btn tool-open" onclick={() => onOpenAgent(tool)}>Open transcript</button>{/if}
			</div>
			{#if tool.editPatch}<DiffView hunks={tool.editPatch} />{/if}
			{#if showsToolOutput(tool)}<pre class="tool-output">{tool.output}</pre>{/if}
			{#each tool.images as image, index (index)}<ChatPicture source={{ kind: 'block', image }} name={imageLabel(image)} />{/each}
			{#if tool.clipped}<div class="tool-note">{CLIPPED_MARK}</div>{/if}
		</div>
	{/each}
</details>

<style>
	.tool-run { align-self: stretch; max-width: 100%; padding: 0.3rem 0.6rem; border: 1px dashed var(--border); border-radius: 10px; font-size: 0.8rem; color: var(--fg-muted); }
	.tool-run > summary { cursor: pointer; }
	.tool-run[open] > summary { margin-bottom: 0.35rem; }
	.tool { padding: 0.35rem 0; border-top: 1px solid var(--border); min-width: 0; }
	.tool-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.4rem; }
	.tool-name { font-weight: 600; color: var(--fg); }
	.tool-input { font-family: var(--mono); font-size: 0.75rem; overflow-wrap: anywhere; white-space: pre-wrap; }
	.tool-flag { font-size: 0.72rem; padding: 0 0.4rem; border-radius: 999px; background: var(--status-pending-bg); color: var(--status-pending-fg); }
	.is-error .tool-flag { background: var(--status-blocked-bg); color: var(--status-blocked-fg); }
	.tool-output { max-height: 16rem; overflow: auto; margin: 0.35rem 0 0; padding: 0.4rem 0.6rem; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-sunken); font-family: var(--mono); font-size: 0.75rem; line-height: 1.35; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--fg); }
	.tool-note { margin-top: 0.25rem; font-size: 0.72rem; color: var(--fg-faint); }
</style>
