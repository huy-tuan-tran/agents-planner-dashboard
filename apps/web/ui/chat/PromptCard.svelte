<script lang="ts">
	// One prompt card of the chat engine: a tool call to approve, an AskUserQuestion to answer, or a plan to approve (ExitPlanMode). Its text
	// comes from the session, so everything is {...} text; a command shows whole in monospace with invisible and direction-changing
	// characters made visible and its line count beside it; a run of blank lines shows as one marker, so no line hides past the scrolled box.
	// The answer names only the decision and the picked options: the server builds what Claude gets.
	import { answerPrompt } from './chat-state.svelte.ts';
	import { CLIPPED_MARK } from './chat-view.ts';
	import type { ChatPrompt, ChatPromptAnswer, ChatPromptDecision } from '../lib/types.ts';
	import { EXTRA_INPUT_LABEL, FEEDBACK_PLACEHOLDER, OTHER_LABEL, PLAN_TOO_LARGE_TEXT, TOO_LARGE_TEXT, SESSION_RULES_LABEL, approvalChoices, commandLines, emptyPick, lineCountText, pickOption, pickOther, planChoices, promptHeading, questionAnswers, visibleText, type CommandLine, type QuestionPick } from './prompt-view.ts';

	let { prompt }: { prompt: ChatPrompt } = $props();
	let busy = $state(false);
	let status = $state('');
	let picks = $state<Record<string, QuestionPick>>({});
	let feedback = $state('');
	const answers = $derived(prompt.kind === 'question' ? questionAnswers(prompt.questions, picks) : null);

	const detail = $derived(prompt.kind === 'approval' ? commandLines(prompt.detail) : null);
	const extraInput = $derived(prompt.kind === 'approval' && prompt.extraInput ? commandLines(prompt.extraInput) : null);

	const pickOf = (question: string): QuestionPick => picks[question] ?? emptyPick();

	async function send(decision: ChatPromptDecision, extra: { answers?: Record<string, ChatPromptAnswer>; feedback?: string } = {}): Promise<void> {
		if (busy) return;
		busy = true;
		status = 'Sending...';
		status = await answerPrompt(prompt.id, decision, extra);
		busy = false;
	}
</script>

<!-- On one line: inside <pre> every space and newline of the template shows. -->
{#snippet command(lines: CommandLine[])}<pre class="prompt-detail mono">{#each lines as line, index (index)}{#if line.kind === 'blank-run'}<span class="prompt-blank-run">{line.text}</span>{:else}{line.text}{/if}{index < lines.length - 1 ? '\n' : ''}{/each}</pre>{/snippet}

<article class="prompt-card" data-kind={prompt.kind} aria-label={promptHeading(prompt)}>
	<div class="prompt-head">
		<strong>{promptHeading(prompt)}</strong>
		<span class="prompt-tool mono">{prompt.toolName}</span>
	</div>
	{#if prompt.description}<p class="prompt-description">{prompt.description}</p>{/if}

	{#if prompt.kind === 'approval'}
		{#if detail}
			{#if detail.count > 1}<div class="prompt-rules">{lineCountText(detail.count)}</div>{/if}
			{@render command(detail.lines)}
		{/if}
		{#if extraInput}
			<div class="prompt-rules">{EXTRA_INPUT_LABEL}{extraInput.count > 1 ? ` (${lineCountText(extraInput.count)})` : ''}</div>
			{@render command(extraInput.lines)}
		{/if}
		{#if prompt.detailClipped}<div class="chat-note">{CLIPPED_MARK} {TOO_LARGE_TEXT}</div>{/if}
		{#if prompt.sessionRules.length}
			<div class="prompt-rules">{SESSION_RULES_LABEL} {#each prompt.sessionRules as rule (rule)}<code class="mono">{visibleText(rule)}</code> {/each}</div>
		{/if}
		<div class="prompt-actions">
			{#each approvalChoices(prompt) as choice (choice.decision)}
				<button type="button" class="filter-btn" data-decision={choice.decision} disabled={busy} onclick={() => send(choice.decision)}>{choice.label}</button>
			{/each}
		</div>
	{:else if prompt.kind === 'question'}
		{#each prompt.questions as question, questionIndex (question.question)}
			<fieldset class="prompt-question">
				<legend>{#if question.header}<span class="prompt-tool">{question.header}</span> {/if}{question.question}</legend>
				{#each question.options as option (option.label)}
					<label class="prompt-option">
						<input type={question.multiSelect ? 'checkbox' : 'radio'} name="{prompt.id}-{questionIndex}" checked={pickOf(question.question).labels.includes(option.label)} onchange={() => (picks[question.question] = pickOption(pickOf(question.question), question, option.label))} />
						<span>{option.label}</span>
						{#if option.description}<span class="prompt-option-note">{option.description}</span>{/if}
					</label>
				{/each}
				<label class="prompt-option">
					<input type={question.multiSelect ? 'checkbox' : 'radio'} name="{prompt.id}-{questionIndex}" checked={pickOf(question.question).useOther} onchange={() => (picks[question.question] = question.multiSelect && pickOf(question.question).useOther ? { ...pickOf(question.question), useOther: false } : pickOther(pickOf(question.question), question))} />
					<span>{OTHER_LABEL}</span>
					<input type="text" class="prompt-other" name="{prompt.id}-{questionIndex}-other" maxlength="1000" aria-label="{OTHER_LABEL}: {question.question}" value={pickOf(question.question).other} oninput={(event) => (picks[question.question] = { ...pickOther(pickOf(question.question), question), other: event.currentTarget.value })} />
				</label>
			</fieldset>
		{/each}
		<div class="prompt-actions">
			<button type="button" class="filter-btn" data-decision="answer" disabled={busy || !answers} onclick={() => answers && send('answer', { answers })}>Answer</button>
		</div>
	{:else}
		{#if prompt.planFilePath}<div class="prompt-file mono">{prompt.planFilePath}</div>{/if}
		<pre class="prompt-plan">{prompt.plan}</pre>
		{#if prompt.planClipped}<div class="chat-note">{CLIPPED_MARK} {PLAN_TOO_LARGE_TEXT}</div>{/if}
		<textarea class="chat-input prompt-feedback" name="{prompt.id}-feedback" rows="2" maxlength="4000" placeholder={FEEDBACK_PLACEHOLDER} aria-label={FEEDBACK_PLACEHOLDER} bind:value={feedback}></textarea>
		<div class="prompt-actions">
			{#each planChoices(prompt) as choice (choice.decision)}
				<button type="button" class="filter-btn" data-decision={choice.decision} disabled={busy} onclick={() => send(choice.decision, choice.decision === 'deny' && feedback.trim() ? { feedback } : {})}>{choice.label}</button>
			{/each}
		</div>
	{/if}
	<span class="comment-status" role="status">{status}</span>
</article>

<style>
	.prompt-card { display: flex; flex-direction: column; gap: 0.4rem; padding: 0.6rem 0.7rem; border: 1px solid var(--status-waiting-fg); border-radius: 8px; background: var(--bg-raised); font-size: 0.85rem; }
	.prompt-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0.4rem; overflow-wrap: anywhere; }
	.prompt-tool { font-size: 0.72rem; color: var(--fg-muted); }
	.prompt-description { margin: 0; color: var(--fg-muted); overflow-wrap: anywhere; }
	/* The command is never cut: it wraps and the block scrolls. */
	.prompt-detail, .prompt-plan { margin: 0; max-height: 18rem; overflow: auto; padding: 0.45rem 0.55rem; border-radius: 6px; background: var(--bg-sunken); white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.8rem; }
	.prompt-plan { font-family: inherit; }
	.prompt-blank-run { color: var(--fg-muted); font-style: italic; }
	.prompt-rules, .prompt-file { font-size: 0.75rem; color: var(--fg-muted); overflow-wrap: anywhere; }
	.prompt-rules code { padding: 0 0.25rem; border-radius: 4px; background: var(--bg-sunken); }
	.prompt-question { margin: 0; padding: 0.4rem 0.5rem; border: 1px solid var(--border); border-radius: 6px; }
	.prompt-question legend { padding: 0 0.25rem; overflow-wrap: anywhere; }
	.prompt-option { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.35rem; padding: 0.15rem 0; cursor: pointer; }
	.prompt-option-note { flex-basis: 100%; padding-left: 1.4rem; font-size: 0.75rem; color: var(--fg-muted); }
	.prompt-other { flex: 1; min-width: 8rem; font: inherit; }
	.prompt-feedback { width: 100%; }
	.prompt-actions { display: flex; flex-wrap: wrap; gap: 0.4rem; }
</style>
