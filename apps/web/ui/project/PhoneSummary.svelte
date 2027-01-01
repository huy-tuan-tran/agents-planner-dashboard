<script lang="ts">
	// On a phone (700px or less) the project page's left column is one line that stands for the Now strip, Sessions and Storage: what runs, how many
	// sessions are active, the data folder's size. A tap opens the three below it (the page sets `data-phone-open` on the column from `open`). Wider
	// than a phone the line is hidden and the three show as they always did. phone-summary-view.ts decides the words.
	import { live } from '../lib/live.svelte.ts';
	import { navSummary } from '../sessions/nav-count.svelte.ts';
	import { compactView } from '../storage/storage-view.ts';
	import { storage } from '../storage/storage-state.svelte.ts';
	import { nowStrip } from './now-strip-view.ts';
	import { phoneSummary } from './phone-summary-view.ts';

	let { open = $bindable(false) }: { open?: boolean } = $props();

	const runningText = $derived(live.project ? nowStrip({ project: live.project.project, map: live.project.map, tasks: live.project.tasks, peers: live.project.peers, pending: live.project.pending, planInboxes: live.project.planInboxes, now: Date.now() }).runningText : 'Nothing runs now.');
	const line = $derived(phoneSummary({ runningText, sessions: navSummary, storageTotal: compactView(storage.reply, Date.now()).totalLine }));
</script>

<button type="button" class="phone-summary" aria-expanded={open} aria-controls="left-col" onclick={() => (open = !open)}>
	<span class="phone-summary-text">{line}</span>
	<span class="phone-summary-caret" aria-hidden="true">{open ? '\u25B4' : '\u25BE'}</span>
</button>
