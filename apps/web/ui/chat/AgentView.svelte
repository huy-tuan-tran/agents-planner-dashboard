<script lang="ts">
	// A read-only view of one subagent's rows in place of the conversation, with a back button (to the parent agent, or the conversation). It draws
	// the same rows as the Main session chat; an agent it ran opens onward through the Open transcript button of its own row. The agent's name,
	// its description and every row are transcript text, drawn as {...} text only.
	import { tick } from 'svelte';
	import type { AgentDrill } from './agent-state.svelte.ts';
	import { CUT_NOTE, agentPromptSpeaker, agentStatusText, agentTitle, backLabel } from './agent-view.ts';
	import ChatRow from './ChatRow.svelte';
	import ToolRun from './ToolRun.svelte';
	import QuestionBlock from './QuestionBlock.svelte';
	import { groupRows, isNearEnd } from './chat-view.ts';

	let { drill, rootLabel, compact = false }: { drill: AgentDrill; rootLabel: string; compact?: boolean } = $props();

	const items = $derived(groupRows(drill.rows));
	const title = $derived(agentTitle(drill.meta, drill.stack.at(-1)));
	const speaker = $derived(drill.meta?.agentType.trim() || 'Subagent');
	let log = $state<HTMLElement>();

	// A reader who scrolled up to read stays where they are; one at the end follows the agent.
	$effect(() => {
		void drill.rows;
		const element = log;
		if (element && isNearEnd(element)) void tick().then(() => (element.scrollTop = element.scrollHeight));
	});
</script>

<div class="agent-view">
	<div class="agent-head">
		<button type="button" class="filter-btn agent-back" onclick={drill.back}>{backLabel(drill.stack, rootLabel)}</button>
		<span class="agent-title">{title}</span>
		<span class="doc-meta" role="status">{agentStatusText(drill.meta, drill.loading)}</span>
	</div>
	{#if drill.problem}<p class="doc-meta agent-problem" role="status">{drill.problem}</p>{/if}
	{#if drill.cut}<p class="doc-meta">{CUT_NOTE}</p>{/if}
	<!-- Focusable so the transcript can be scrolled from the keyboard. -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div class="chat-log agent-log" class:is-compact={compact} role="log" aria-label="Transcript of {title}" tabindex="0" bind:this={log}>
		{#each items as item, index (item.key)}
			{#if item.type === 'question'}<QuestionBlock tool={item.tool} />{:else if item.type === 'tools'}<ToolRun tools={item.tools} live={!drill.meta?.finished && index === items.length - 1} onOpenAgent={(tool) => drill.openAgent(tool)} />{:else}<ChatRow row={item.row} {speaker} promptSpeaker={agentPromptSpeaker(drill.stack)} />{/if}
		{/each}
	</div>
</div>

<style>
	.agent-view { display: flex; flex-direction: column; gap: 0.4rem; flex: 1; min-height: 0; }
	.agent-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.5rem; min-width: 0; }
	.agent-title { font-weight: 600; font-size: 0.9rem; overflow-wrap: anywhere; min-width: 0; }
	.agent-problem { margin: 0; }
	.agent-log { flex: 1; max-height: none; }
	.agent-log.is-compact { flex: none; max-height: 26rem; min-height: 8rem; }
</style>
