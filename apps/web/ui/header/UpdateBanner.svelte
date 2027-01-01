<script lang="ts">
	// Offers a reload when the server's UI build is not the one this tab loaded (after a rebuild or a restart).
	import { untrack } from 'svelte';
	import { live } from '../lib/live.svelte.ts';
	import { checkBuild, updateState } from './header-state.svelte.ts';

	$effect(() => {
		const payload = live.payload;
		if (payload) untrack(() => checkBuild(payload));
	});
</script>

<div class="update-banner" id="update-banner" role="status" hidden={!updateState.available}>
	<span>The dashboard was updated. Reload to run the new version.</span>
	<button type="button" class="attention-open" id="update-reload" onclick={() => location.reload()}>Reload</button>
</div>
