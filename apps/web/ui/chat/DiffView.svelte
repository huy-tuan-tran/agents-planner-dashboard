<script lang="ts">
	// An Edit or Write result's patch as +/- lines. The lines are file text from the transcript, so each is drawn as {...} text; long lines
	// scroll sideways instead of wrapping, so the columns stay aligned.
	import type { ChatPatchHunk } from '../lib/types.ts';
	import { diffLines } from './chat-view.ts';

	let { hunks }: { hunks: readonly ChatPatchHunk[] } = $props();
	const lines = $derived(diffLines(hunks));
</script>

<div class="diff" role="group" aria-label="Changes">
	<!-- One box as wide as the widest line, so every line's colour runs the full width when scrolled sideways. -->
	<div class="diff-lines">
		{#each lines as line, index (index)}
			<div class="diff-line" data-kind={line.kind}><span class="diff-marker" aria-hidden="true">{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}</span>{line.text}</div>
		{/each}
	</div>
</div>

<style>
	.diff { overflow-x: auto; margin: 0.35rem 0 0; padding: 0.35rem 0; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-sunken); font-family: var(--mono); font-size: 0.75rem; line-height: 1.4; }
	.diff-lines { display: inline-block; min-width: 100%; box-sizing: border-box; }
	.diff-line { white-space: pre; padding: 0 0.6rem; }
	.diff-marker { display: inline-block; width: 1.1em; user-select: none; }
	.diff-line[data-kind='add'] { background: var(--status-done-bg); color: var(--status-done-fg); }
	.diff-line[data-kind='del'] { background: var(--status-blocked-bg); color: var(--status-blocked-fg); }
	.diff-line[data-kind='hunk'] { color: var(--fg-faint); }
	.diff-line[data-kind='hunk'] .diff-marker { display: none; }
</style>
