<script lang="ts">
	// One peer session's window in the Sub chats tab, watch-only: its name, its task links, its workspace, its state and last activity, Show in Orca,
	// and its conversation (each linked session in order) drawn with the Main session chat's own rows. Transcript text is untrusted: only {...}.
	import type { PeerSummary } from '../../lib/types.ts';
	import { onDestroy } from 'svelte';
	import { AgentDrill } from '../../chat/agent-state.svelte.ts';
	import AgentView from '../../chat/AgentView.svelte';
	import ChatRow from '../../chat/ChatRow.svelte';
	import ToolRun from '../../chat/ToolRun.svelte';
	import QuestionBlock from '../../chat/QuestionBlock.svelte';
	import { groupRows } from '../../chat/chat-view.ts';
	import { chatsView, showInOrca } from './chats-state.svelte.ts';
	import { lastActivityText, peerName, peerStateText, peerWindowId, taskLinks, workspaceText } from './chats-view.ts';

	let { peer, focused = false }: { peer: PeerSummary; focused?: boolean } = $props();
	const name = $derived(peerName(peer));
	const activity = $derived(lastActivityText(peer.lastActivityAt));
	const agentDrill = new AgentDrill();
	onDestroy(agentDrill.dispose);
	const showStatus = $derived(chatsView.showStatus.get(peer.short) ?? '');
</script>

<article class="peer-window" id={peerWindowId(peer.short)} data-state={peer.state} class:is-stale={!peer.reachable} class:is-focused={focused} aria-label={name}>
	<header class="peer-head">
		<div class="peer-title">
			<span class="mono">{name}</span>
			<span class="peer-chip" data-state={peer.state}>{peerStateText(peer)}</span>
		</div>
		<div class="peer-meta">
			{#each taskLinks(peer) as link (link.href)}<a href={link.href}>{link.text}</a>{/each}
			<span>{workspaceText(peer.worktree, peer.repo)}</span>
			{#if activity}<span>{activity}</span>{/if}
		</div>
		{#if peer.state === 'waiting'}<p class="peer-wait" role="status">Waiting on a prompt: answer it in Orca.</p>{/if}
		{#if peer.canShow && peer.sessions.length > 0}
			<div class="peer-actions">
				<button type="button" class="filter-btn" onclick={() => showInOrca(peer)}>Show in Orca</button>
				{#if showStatus}<span class="peer-show-status" role="status">{showStatus}</span>{/if}
			</div>
		{/if}
	</header>
	{#if agentDrill.open}<AgentView drill={agentDrill} rootLabel={name} compact />{/if}
	<!-- A scrolling log takes the keyboard focus so it can be scrolled with the keys. -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div class="chat-log peer-log" class:is-hidden={agentDrill.open} role="log" aria-label="Conversation of {name}" tabindex="0">
		{#if peer.sessions.length === 0}
			<div class="peer-empty">Not linked to a Claude session yet: it links on its first prompt.</div>
		{/if}
		{#each peer.sessions as session, index (session)}
			{@const chat = chatsView.sessions.get(session)}
			{@const items = groupRows(chat?.rows ?? [])}
			{#if index > 0}<div class="chat-status">continued in session {session.slice(0, 8)}</div>{/if}
			{#if chat?.error}<div class="chat-status">{chat.error}</div>{/if}
			{#each items as item, itemIndex (item.key)}
				{#if item.type === 'question'}<QuestionBlock tool={item.tool} />{:else if item.type === 'tools'}<ToolRun tools={item.tools} live={index === peer.sessions.length - 1 && itemIndex === items.length - 1} onOpenAgent={(tool) => agentDrill.openAgent(tool, session)} />{:else}<ChatRow row={item.row} speaker={name} />{/if}
			{/each}
		{/each}
	</div>
</article>

<style>
	.peer-window { display: flex; flex-direction: column; gap: 0.5rem; min-width: 0; padding: 0.75rem; border: 1px solid var(--border); border-radius: 10px; background: var(--bg-raised); }
	.peer-window.is-focused { outline: 2px solid var(--accent); outline-offset: 2px; }
	.peer-window.is-stale .peer-head, .peer-window.is-stale .peer-log { opacity: 0.6; }
	.peer-head { display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; }
	.peer-title { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; font-weight: 600; }
	.peer-chip { padding: 0.05rem 0.5rem; border-radius: 999px; font-size: 0.75rem; font-weight: 500; background: var(--bg-sunken); color: var(--fg-muted); }
	.peer-chip[data-state='working'] { background: var(--status-running-bg); color: var(--status-running-fg); }
	.peer-chip[data-state='waiting'], .peer-chip[data-state='failed'], .peer-chip[data-state='exited'], .peer-chip[data-state='unknown'] { background: var(--status-blocked-bg); color: var(--status-blocked-fg); }
	.peer-meta { display: flex; flex-wrap: wrap; gap: 0.25rem 0.75rem; font-size: 0.8rem; color: var(--fg-muted); overflow-wrap: anywhere; }
	.peer-wait { margin: 0; font-size: 0.85rem; color: var(--status-blocked-fg); }
	.peer-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; font-size: 0.8rem; color: var(--fg-muted); }
	.peer-log.is-hidden { display: none; }
	.peer-log { max-height: 26rem; min-height: 8rem; }
	.peer-empty { font-size: 0.85rem; color: var(--fg-faint); }
</style>
