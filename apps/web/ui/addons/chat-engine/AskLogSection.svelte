<script lang="ts">
	// The Brainstorm session's chat in the Sessions tab, under the Main session's (specs/addons/chat-engine.md, "The Brainstorm session"): the same chat UI (ChatLog,
	// AskComposer) over the session's rows. The box is a plain discussion: Enter or Ask sends the text to the session as a chat message (POST /api/ask/chat) and
	// makes no card; Save as card (POST /api/ask/save) makes ONE ask card from the discussion so far, built by the server from the session's own rows.
	// Rows are untrusted text (drawn as {...} text); each ask card's question and answer links to the card.
	import { onMount } from 'svelte';
	import ChatLog from '../../chat/ChatLog.svelte';
	import ChatStatusRow from '../../chat/ChatStatusRow.svelte';
	import CollapseButton from '../../chat/CollapseButton.svelte';
	import { sessionPanels } from '../../chat/collapse-state.svelte.ts';
	import AskComposer from '../../review/AskComposer.svelte';
	import HandoffControl from '../../handoff/HandoffControl.svelte';
	import { groupRows } from '../../chat/chat-view.ts';
	import { rowsWithPending } from '../../chat/pending-rows.ts';
	import { IdleClock } from '../../chat/idle-clock.svelte.ts';
	import { brainstorm, retryChat } from '../../review/brainstorm-state.svelte.ts';
	import { hrefFor } from '../../tabs/tab-route.ts';
	import { ASK_NOTE, askShownRows, askComposerOn, askLogState, askRunning, askSettingsLine, askStatusLine, type AskReply } from './ask-view.ts';
	import { askLog, readAskLog, saveWithTitle, sendChat, startAskLog, stopAskLog } from './ask-log-state.svelte.ts';
	import { askCardLinks } from './ask-view.ts';
	import { ask, compactAsk, restartAsk, saveAskSettings, startAsk, stopAsk } from './ask-state.svelte.ts';

	const links = $derived(askCardLinks(askLog.rows));
	const reply = $derived<AskReply | null>(askLog.reply);
	const word = $derived(askLogState(reply?.status ?? null));
	// The rows of messages just sent stay until the transcript holds them: queued while the session is busy, with the server's queue list as the truth (pending-rows.ts).
	const idle = new IdleClock();
	const busy = $derived(word === 'answering');
	$effect(() => idle.track(busy));
	const shownRows = $derived(rowsWithPending(askShownRows(askLog.rows), brainstorm.pendingChats, { working: busy, idleForMs: idle.idleForMs() }));
	const items = $derived(groupRows(shownRows));
	const running = $derived(askRunning(reply?.status ?? null));
	const canAsk = $derived(askComposerOn(reply));
	const working = $derived({ rows: shownRows, hostWorking: word === 'answering', waiting: reply?.status?.state === 'waiting' });

	onMount(() => {
		startAskLog();
		idle.start();
		return () => {
			idle.stop();
			stopAskLog();
		};
	});

	function cardLink(row: { id: string }): { hash: string; label: string } | null {
		const id = links.get(row.id);
		return id ? { hash: hrefFor('review', id), label: 'ask card' } : null;
	}

	// /clear and /compact, typed by the user in the box: the existing guarded control route, never text to the session.
	async function runCommand(command: 'clear' | 'compact'): Promise<string> {
		await (command === 'clear' ? restartAsk() : compactAsk());
		await readAskLog();
		return ask.message;
	}

	async function control(action: () => Promise<void>): Promise<void> {
		await action();
		await readAskLog();
	}
</script>

{#if askLog.available}
	<section id="ask-log-section" aria-label="Brainstorm session" class:is-collapsed={sessionPanels.collapsed.ask}>
		<div class="section-head is-grouped">
			<CollapseButton panel="ask" title="Brainstorm session" controls="ask-log" />
			<h2>Brainstorm session</h2>
			<span class="comment-status" id="ask-log-status" role="status" data-state={word} title={ASK_NOTE}>{askStatusLine(reply)}</span>
			{#if reply}<span class="comment-status" id="ask-log-settings" title="The Brainstorm session's model and effort for this project (change them with /model and /effort in the chat box)">{askSettingsLine(reply.settings)}</span>{/if}
			{#if sessionPanels.collapsed.ask}<ChatStatusRow compact rows={working.rows} hostWorking={working.hostWorking} waiting={working.waiting} />{/if}
			<span class="head-actions">
				<button type="button" class="filter-btn" id="ask-log-save" title="Make one ask card in Brainstorm from the discussion since the last save" onclick={() => void saveWithTitle()}>Save as card</button>
				{#if running}
					<button type="button" class="filter-btn" id="ask-log-restart" disabled={ask.busy} title="Stop it and start a new session" onclick={() => void control(restartAsk)}>Restart</button>
					<button type="button" class="filter-btn" id="ask-log-stop" disabled={ask.busy} title="End the Brainstorm session; the next ask starts a new one" onclick={() => void control(stopAsk)}>Stop</button>
				{:else}
					<button type="button" class="filter-btn" id="ask-log-start" disabled={ask.busy || !reply?.startable.available} onclick={() => void control(startAsk)}>Start</button>
				{/if}
			</span>
		</div>
		{#if !sessionPanels.collapsed.ask}<HandoffControl kind="brainstorm" idPrefix="ask-log" />{/if}
		<ChatLog id="ask-log" pillId="ask-log-pill" label="Brainstorm session conversation" {items} {working} emptyText={reply ? 'No questions yet.' : 'Loading...'} live={word === 'answering'} speaker="Brainstorm session" promptSpeaker="You" rowLink={cardLink} onretry={(id) => void retryChat(id)} onscroll={() => undefined} onjump={() => undefined} />
		<AskComposer idPrefix="ask-log" box={askLog} oncommand={runCommand} onsetting={saveAskSettings} settings={reply?.settings ?? null} skills={askLog.skills} send={sendChat} placeholder="Discuss with the Brainstorm session (nothing is saved until Save as card)" sendLabel="Send" disabled={!canAsk} onsent={() => void readAskLog()} />
	</section>
{/if}
