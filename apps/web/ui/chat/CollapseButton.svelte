<script lang="ts">
	// The chevron at the left of a Sessions panel's header: folds the panel to its header row (the body and the box stay mounted, only hidden).
	import { collapseLabel, type CollapsiblePanel } from './collapse-view.ts';
	import { sessionPanels } from './collapse-state.svelte.ts';

	let { panel, title, controls }: { panel: CollapsiblePanel; title: string; controls: string } = $props();
	const collapsed = $derived(sessionPanels.collapsed[panel]);
</script>

<button type="button" class="panel-collapse" id="{panel}-collapse" aria-expanded={!collapsed} aria-controls={controls} aria-label={collapseLabel(title, collapsed)} title={collapseLabel(title, collapsed)} onclick={() => sessionPanels.toggle(panel)}>
	<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
</button>

<style>
	.panel-collapse { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 1.5rem; height: 1.5rem; padding: 0; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-raised); color: var(--fg-muted); cursor: pointer; }
	.panel-collapse svg { transition: transform 0.15s; }
	.panel-collapse[aria-expanded='false'] svg { transform: rotate(-90deg); }
	.panel-collapse:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
	@media (prefers-reduced-motion: reduce) { .panel-collapse svg { transition: none; } }
</style>
