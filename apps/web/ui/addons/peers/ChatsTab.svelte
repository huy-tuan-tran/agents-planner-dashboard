<script lang="ts">
	// The Sub chats tab: a grid of watch-only peer windows (a plan page: its plan session peer and task peers; a project page: every peer of the
	// project's plans). Peers are opened by the main session; nothing here types into one. `#chats/<short>` scrolls to that peer's window.
	import { onMount, tick } from 'svelte';
	import { live } from '../../lib/live.svelte.ts';
	import { tabRoute } from '../../tabs/route.svelte.ts';
	import PeerWindow from './PeerWindow.svelte';
	import { watchPeers } from './chats-state.svelte.ts';
	import { EMPTY_CHATS_TEXT, chatsRouteOf, peerWindowId } from './chats-view.ts';

	const peers = $derived(live.project?.peers ?? live.payload?.peers ?? []);
	const shown = $derived(tabRoute.activeTab === 'chats');
	let focusedPeer = $state<string | null>(null);

	$effect(() => watchPeers(peers, shown));

	async function followHash(): Promise<void> {
		const route = chatsRouteOf(location.hash);
		focusedPeer = route?.peer ?? null;
		if (!focusedPeer) return;
		await tick();
		document.getElementById(peerWindowId(focusedPeer))?.scrollIntoView({ block: 'start' });
	}

	onMount(() => {
		void followHash();
		window.addEventListener('hashchange', followHash);
		return () => {
			window.removeEventListener('hashchange', followHash);
			watchPeers([], false);
		};
	});
</script>

<div class="tabpanel" role="tabpanel" id="panel-chats" data-panel="chats" aria-labelledby="tab-chats" hidden>
	{#if peers.length === 0}
		<p class="empty-state">{EMPTY_CHATS_TEXT}</p>
	{:else}
		<div class="peer-grid">
			{#each peers as peer (peer.short)}<PeerWindow {peer} focused={focusedPeer === peer.short} />{/each}
		</div>
	{/if}
</div>

<style>
	/* Two windows across the 880px main column, one when the column is narrower than a window. */
	.peer-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr)); gap: 0.75rem; }
</style>
