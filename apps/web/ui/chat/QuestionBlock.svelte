<script lang="ts">
	// An AskUserQuestion call in the chat (the user's request, 2026-12-09: "Used AskUserQuestion should be show in chat ui, now it only show in terminal"):
	// each question with its header chip, its options (label and description) and whether several may be chosen, and, once the call has its result, the
	// options that were chosen. Read only: it has no button, so it sends nothing; the session's dialog is answered where it runs (a terminal session in
	// its terminal, a chat session on the prompt card). The text comes from the transcript and is drawn as {...} text only.
	import type { ChatToolRow } from '../lib/types.ts';
	import { answerFor, chosenLabels, questionAnswers, questionState } from './chat-view.ts';

	let { tool }: { tool: ChatToolRow } = $props();
	const state = $derived(questionState(tool));
	const answers = $derived(questionAnswers(tool.output));
</script>

<div class="question-block" data-state={state} role="group" aria-label="A question the session asked you">
	{#each tool.questions ?? [] as question, at (at)}
		{@const chosen = chosenLabels(answerFor(answers, question.question), question.multiSelect)}
		<div class="question">
			<div class="question-head">
				{#if question.header}<span class="question-chip">{question.header}</span>{/if}
				<span class="question-text">{question.question}</span>
				{#if question.multiSelect}<span class="question-multi">several can be chosen</span>{/if}
			</div>
			<ul class="question-options">
				{#each question.options as option, optionAt (optionAt)}
					<li class="question-option" class:is-chosen={chosen.includes(option.label)}>
						<span class="question-label">{option.label}</span>
						{#if option.description}<span class="question-description">{option.description}</span>{/if}
					</li>
				{/each}
			</ul>
			{#if chosen.length && !question.options.some((option) => chosen.includes(option.label))}<div class="question-other">Answered: {chosen.join(', ')}</div>{/if}
		</div>
	{/each}
	<div class="question-state">
		{#if state === 'waiting'}Waiting for your answer in the session (the dialog is in its terminal, or on its card above).
		{:else if state === 'not-answered'}Not answered{#if tool.output}: {tool.output}{/if}
		{:else if answers.size === 0 && tool.output}{tool.output}
		{:else}Answered.{/if}
	</div>
</div>

<style>
	.question-block { align-self: stretch; display: flex; flex-direction: column; gap: 0.6rem; padding: 0.6rem 0.75rem; border: 1px solid var(--border); border-left: 4px solid var(--status-waiting-fg, var(--accent)); border-radius: 10px; background: var(--bg-raised); font-size: 0.85rem; }
	.question-block[data-state='answered'] { border-left-color: var(--status-done-fg, var(--border)); }
	.question-block[data-state='not-answered'] { border-left-color: var(--border); opacity: 0.85; }
	.question-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.4rem; }
	.question-chip { font-size: 0.7rem; font-weight: 600; text-transform: none; letter-spacing: 0; padding: 0 0.45rem; border-radius: 999px; background: var(--bg-sunken); color: var(--fg-muted); }
	.question-text { font-weight: 600; overflow-wrap: anywhere; }
	.question-multi { font-size: 0.72rem; color: var(--fg-muted); }
	.question-options { list-style: none; margin: 0.35rem 0 0; padding: 0; display: flex; flex-direction: column; gap: 0.25rem; }
	.question-option { display: flex; flex-direction: column; gap: 0.1rem; padding: 0.3rem 0.5rem; border: 1px solid var(--border); border-radius: 6px; min-width: 0; }
	.question-option.is-chosen { border-color: var(--status-done-fg, var(--accent)); background: var(--bg-sunken); }
	.question-label { font-weight: 600; overflow-wrap: anywhere; }
	.question-description { color: var(--fg-muted); font-size: 0.8rem; overflow-wrap: anywhere; }
	.question-other, .question-state { font-size: 0.78rem; color: var(--fg-muted); overflow-wrap: anywhere; }
</style>
