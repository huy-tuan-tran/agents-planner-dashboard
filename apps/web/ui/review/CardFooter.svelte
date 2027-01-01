<script lang="ts">
	// The one footer of every card (the review list's rows and the detail page's bar), the session summary card's footer as the model: one quiet link on the
	// left (`link`), then on the right, grouped with a small gap, the secondary buttons and the one primary, rightmost. The buttons are `children`: a plain
	// run of buttons in that order, or the controls that take their place from detail/detail-actions.ts (they group their buttons with display: contents).
	// A confirm question, a note or a result line takes a full line of its own (`.confirm-text`, `.pickup-note`, `.comment-status` below). Not for the summary
	// card, whose SummaryActions row is the model this one copies.
	import type { Snippet } from 'svelte';

	let { link, children, label = 'Actions', bar = false }: { link?: Snippet | undefined; children: Snippet; label?: string; bar?: boolean } = $props();
</script>

<div class="card-footer" class:bar class:no-link={!link} role="toolbar" aria-label={label} data-card-footer>
	{#if link}<span class="card-footer-link">{@render link()}</span>{/if}
	{@render children()}
</div>

<style>
	.card-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 0.5rem; margin-top: 0.6rem; }
	/* The detail page's bar sits between two rules. */
	.card-footer.bar { margin: 0.6rem 0; padding: 0.5rem 0; border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); }
	.card-footer.no-link, .card-footer:has(.card-footer-link:empty) { justify-content: flex-end; }
	.card-footer-link:empty { display: none; }
	/* The link takes the free room, so every button after it sits on the right; with no link the group still sits right. */
	.card-footer-link { order: 0; margin-right: auto; display: inline-flex; align-items: center; gap: 0.9rem; min-width: 0; }
	.card-footer :global(button), .card-footer :global(.card-footer-link a) { white-space: nowrap; }
	.card-footer :global(.confirm-text) { flex: 1 1 100%; }
	.card-footer :global(.pickup-note) { order: -1; }
	.card-footer :global(.comment-status:empty) { display: none; }
	.card-footer :global(.comment-status) { flex: 1 1 100%; order: 100; }
</style>
