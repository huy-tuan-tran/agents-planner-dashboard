<script lang="ts">
	// The Main session tab (the first tab of a plan page and a project page): the conversation of the plan's main session and a box that reaches it. A terminal session's conversation is
	// read from its transcript and the box types into its terminal; a chat session's comes from its host, and the box adds the mode and model
	// selectors, images pasted or dropped for the next message and `/` hints that only fill the box; /clear and /resume sent there are run by
	// the page (a fresh chat session, a picker of earlier conversations), never sent. Everything the session or the transcript says is untrusted
	// text, so everything here is rendered as {...} text.
	import { onMount, tick } from 'svelte';
	import { addonSections } from '../addons/registry.ts';
	import { S, pageId } from '../lib/state.svelte.ts';
	import { pageRefOf } from '../lib/page-ref.ts';
	import { tabRoute } from '../tabs/route.svelte.ts';
	import { answerAutoConfirm, attachImages, holdImages, chat, chatView, chooseMode, chooseModel, dropImage, jumpToNewest, loadTerminalCommands, retryPending, noteLogScrolled, pressScreenKey, sendDraft, sendKey, sendStatusUpdate, showScreen, interruptTurn } from './chat-state.svelte.ts';
	import AgentView from './AgentView.svelte';
	import { AgentDrill } from './agent-state.svelte.ts';
	import ChatLog from './ChatLog.svelte';
	import ChatStatusRow from './ChatStatusRow.svelte';
	import CollapseButton from './CollapseButton.svelte';
	import { sessionPanels } from './collapse-state.svelte.ts';
	import ChatComposer from './ChatComposer.svelte';
	import HandoffControl from '../handoff/HandoffControl.svelte';
	import { perDashboardKey } from '../lib/base.ts';
	import { MessageHistory, historyKey } from './input-history.ts';
	import ChangesView from '../code-diff/ChangesView.svelte';
	import { chatChanges, closeChatChanges, openChatChanges } from './changes-state.svelte.ts';
	import PromptCard from './PromptCard.svelte';
	import ChipThumb from './ChipThumb.svelte';
	import { imageFilesOf } from './paste-view.ts';
		import { SCREEN_KEY_BUTTONS, backslashNewline, groupRows, isSendKey } from './chat-view.ts';
	import { rowsWithPending } from './pending-rows.ts';
	import { IdleClock } from './idle-clock.svelte.ts';
	import { workingStatus } from './working-status.ts';
	import { AUTO_CONFIRM_TEXT, CONTINUE_IN_TERMINAL, USE_A_TERMINAL, chatSessionCommand, clearUrl, conversationLabel, conversationsUrl, resumeConversationUrl, type ChatConversationsReply, commandHints, hintKindNote, currentModel, filledDraft, modeChoices, modelChoices, reportedModeLabel, runningHost, selectedMode, steppedHint, type CommandHint } from './engine-view.ts';
	import { JSON_HEADERS } from '../lib/post.ts';

	const askAreas = $derived(addonSections('sessions-ask'));
	// A pending row stays until the transcript holds the message: queued while the session works, "not seen" only after it was idle for a while (pending-rows.ts).
	const idle = new IdleClock();
	const workingNow = $derived(
		workingStatus({ rows: chatView.rows, hostWorking: runningHost(chatView.engine) ? ['working', 'starting'].includes(runningHost(chatView.engine)?.state ?? '') : chatView.canSend ? null : false, waiting: runningHost(chatView.engine)?.state === 'waiting', now: Date.now() }) !== null,
	);
	$effect(() => idle.track(workingNow));
	const shownRows = $derived(rowsWithPending(chatView.rows, chatView.pending, { working: workingNow, idleForMs: idle.idleForMs() }));
	const items = $derived(groupRows(shownRows));
	const agentDrill = new AgentDrill();
	const host = $derived(runningHost(chatView.engine));
	const working = $derived({ rows: shownRows, hostWorking: host ? host.state === 'working' || host.state === 'starting' : chatView.canSend ? null : false, waiting: host?.state === 'waiting' });
	const hints = $derived(commandHints(chatView.draft, host ? host.commands : chatView.terminalCommands, !host));
	$effect(() => {
		if (!host && chatView.draft.startsWith('/')) void loadTerminalCommands();
	});
	const model = $derived(host ? currentModel(host) : null);
	const resumeCommand = $derived(chatView.engine?.engine === 'chat' && !host ? chatView.engine.resumeCommand : null);
	// Up and Down in the box recall what the user sent here (the last 50, kept in localStorage per dashboard and page).
	const history = new MessageHistory(typeof localStorage === 'undefined' ? null : localStorage, historyKey(pageId, 'main', perDashboardKey));
	let hintIndex = $state(0);
	// Escape closes the hints until the draft changes.
	let hintsDismissedFor = $state<string | null>(null);
	const hintsOpen = $derived(hints.length > 0 && hintsDismissedFor !== chatView.draft);
	let dragging = $state(false);

	// A hidden log has no height to scroll, so rows that arrived while another tab showed leave it at the top: showing the tab goes to the end.
	const shown = $derived(tabRoute.activeTab === 'main' || Boolean(S.detail));
	$effect(() => {
		if (shown) void tick().then(jumpToNewest);
	});

	onMount(() => {
		chat.setActive(true);
		idle.start();
		return () => {
			idle.stop();
			agentDrill.dispose();
			chat.setActive(false);
			showScreen(false);
		};
	});

	// Opening Show terminal brings it into view (it opens below the fold in a tall tab); closing does nothing, and the focus stays where it was.
	// The screen's lines arrive after the first read and make the details taller, so it scrolls again once when they do.
	let screenScrollPending = false;
	function scrollScreenIntoView(): void {
		const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		document.getElementById('chat-screen-details')?.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
	}
	function toggleScreen(details: HTMLDetailsElement): void {
		showScreen(details.open);
		screenScrollPending = details.open;
		if (details.open) scrollScreenIntoView();
	}
	$effect(() => {
		if (!chatView.screenId || !screenScrollPending) return;
		screenScrollPending = false;
		void tick().then(scrollScreenIntoView);
	});

	// Conversation and Changes both leave a subagent's transcript.
	function showConversation(): void {
		agentDrill.close();
		closeChatChanges();
	}

	function showChanges(): void {
		agentDrill.close();
		openChatChanges(null);
	}

	// /resume's picker: the earlier conversations of the chat session's repo, open until one is picked or it is closed.
	let picker = $state<ChatConversationsReply | null>(null);
	let sessionCommandBusy = $state(false);

	async function postSessionCommand(path: string, body: object = {}): Promise<{ ok: boolean; error: string }> {
		const res = await fetch(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...pageRefOf(pageId), ...body }) });
		const data: { error?: string } = await res.json().catch(() => ({}));
		return { ok: res.ok, error: data.error || `HTTP ${res.status}` };
	}

	/** /clear or /resume typed as the whole message of a running chat session: run by the page. -> whether the draft was one. */
	function runSessionCommand(): boolean {
		const command = host ? chatSessionCommand(chatView.draft) : null;
		if (!command) return false;
		if (!sessionCommandBusy) void (command === 'clear' ? clearSession() : openPicker());
		return true;
	}

	async function clearSession(): Promise<void> {
		sessionCommandBusy = true;
		chatView.sendStatus = 'Starting a fresh chat session...';
		try {
			const result = await postSessionCommand(clearUrl());
			chatView.sendStatus = result.ok ? 'Started a fresh chat session.' : `Not cleared: ${result.error}`;
			if (result.ok) chatView.draft = '';
		} catch {
			chatView.sendStatus = 'Not cleared: could not reach the dashboard server.';
		} finally {
			sessionCommandBusy = false;
		}
	}

	async function openPicker(): Promise<void> {
		sessionCommandBusy = true;
		try {
			const res = await fetch(conversationsUrl(pageId));
			const data: ChatConversationsReply & { error?: string } = await res.json().catch(() => ({ conversations: [], current: null }));
			if (!res.ok) chatView.sendStatus = `No list: ${data.error || `HTTP ${res.status}`}`;
			else {
				picker = { conversations: data.conversations, current: data.current };
				chatView.draft = '';
				chatView.sendStatus = data.conversations.length ? '' : 'No earlier conversations in this repo.';
			}
		} catch {
			chatView.sendStatus = 'No list: could not reach the dashboard server.';
		} finally {
			sessionCommandBusy = false;
		}
	}

	async function resumeConversation(sessionId: string): Promise<void> {
		sessionCommandBusy = true;
		chatView.sendStatus = `Resuming ${sessionId.slice(0, 8)}...`;
		try {
			const result = await postSessionCommand(resumeConversationUrl(), { session: sessionId });
			chatView.sendStatus = result.ok ? `Resumed ${sessionId.slice(0, 8)}.` : `Not resumed: ${result.error}`;
			if (result.ok) picker = null;
		} catch {
			chatView.sendStatus = 'Not resumed: could not reach the dashboard server.';
		} finally {
			sessionCommandBusy = false;
		}
	}

	function onSubmit(event: SubmitEvent): void {
		event.preventDefault();
		history.add(chatView.draft);
		if (runSessionCommand()) return;
		void sendDraft();
	}

	function pickHint(hint: CommandHint | undefined): void {
		if (!hint || hint.terminalOnly) return;
		chatView.draft = filledDraft(hint);
		hintIndex = 0;
		document.getElementById('chat-input')?.focus();
	}

	// With the hints open the arrows move through them and Enter or Tab fills the box: a hint never sends.
	function onInputKeydown(event: KeyboardEvent): void {
		if (hintsOpen) {
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				event.preventDefault();
				hintIndex = steppedHint(hintIndex, event.key === 'ArrowDown' ? 1 : -1, hints.length);
				return;
			}
			if ((event.key === 'Enter' && !event.shiftKey && !event.isComposing) || event.key === 'Tab') {
				event.preventDefault();
				pickHint(hints[Math.min(hintIndex, hints.length - 1)]);
				return;
			}
			if (event.key === 'Escape') {
				event.preventDefault();
				hintsDismissedFor = chatView.draft;
				return;
			}
		}
		const box = event.target instanceof HTMLTextAreaElement ? event.target : null;
		const lined = box ? backslashNewline(event, box.value, box.selectionStart, box.selectionEnd) : null;
		if (box && lined) {
			event.preventDefault();
			chatView.draft = lined.text;
			void tick().then(() => box.setSelectionRange(lined.caret, lined.caret));
			return;
		}
		if (!isSendKey(event)) return;
		event.preventDefault();
		history.add(chatView.draft);
		if (runSessionCommand()) return;
		void sendDraft();
	}

	// A chat session takes an image when it is pasted (uploaded at once); a terminal session's wait in the page for Send.
	const takeImages = (files: File[]): void => void (host ? attachImages(files) : holdImages(files));

	function onPaste(event: ClipboardEvent): void {
		const files = imageFilesOf(event.clipboardData);
		if (files.length === 0) return;
		event.preventDefault();
		takeImages(files);
	}

	function onDragOver(event: DragEvent): void {
		if (!event.dataTransfer?.types.includes('Files')) return;
		event.preventDefault();
		dragging = true;
	}

	function onDrop(event: DragEvent): void {
		dragging = false;
		event.preventDefault();
		takeImages(imageFilesOf(event.dataTransfer));
	}

	function onModeChange(event: Event & { currentTarget: HTMLSelectElement }): void {
		const mode = modeChoices(host ?? { mode: 'default', autoAvailable: false }).find((choice) => choice.value === event.currentTarget.value)?.value;
		// The selector shows the session's mode until the session reports the new one.
		event.currentTarget.value = host ? selectedMode(host) : 'default';
		if (mode && (mode !== host?.mode || host.reportedMode)) chooseMode(mode);
	}

	function onModelChange(event: Event & { currentTarget: HTMLSelectElement }): void {
		const picked = event.currentTarget.value;
		event.currentTarget.value = model ?? '';
		if (picked && picked !== model) void chooseModel(picked);
	}
</script>

<div class="tabpanel" role="tabpanel" id="panel-main" data-panel="main" aria-labelledby="tab-main" hidden>
<section id="chat-section" class:is-idle={chatView.idle} class:is-collapsed={sessionPanels.collapsed.main}>
	<div class="section-head is-grouped">
		<CollapseButton panel="main" title="Main session" controls="chat-log" />
		<h2>Main session</h2>
		<span class="comment-status" id="chat-status" role="status">{chatView.status}</span>
		{#if sessionPanels.collapsed.main}<ChatStatusRow compact rows={working.rows} hostWorking={working.hostWorking} waiting={working.waiting} />{/if}
		<span class="chat-views head-actions" role="group" aria-label="Main session views">
			<button type="button" class="filter-btn" aria-pressed={!chatChanges.open} onclick={showConversation}>Conversation</button>
			<button type="button" class="filter-btn" id="chat-changes-toggle" aria-pressed={chatChanges.open} title="The files this session changed and the commits it made" onclick={showChanges}>Changes</button>
		</span>
		{#if resumeCommand}
			<span class="chat-resume" id="chat-resume">{CONTINUE_IN_TERMINAL} <code class="mono">{resumeCommand}</code></span>
		{/if}
	</div>
	<HandoffControl kind="main" idPrefix="chat" />
	{#if chatChanges.open}
		<div class="chat-changes" id="chat-changes">
			<ChangesView page={pageId} item={null} focusSha={chatChanges.sha} label="Changes made in the main session" />
		</div>
	{/if}
	{#if agentDrill.open && !chatChanges.open}
		<div class="chat-agent" id="chat-agent">
			<AgentView drill={agentDrill} rootLabel="the conversation" />
		</div>
	{/if}
	<ChatLog id="chat-log" pillId="chat-new-pill" onretry={(id) => void retryPending(id)} label="Main session conversation" {items} {working} emptyText={chatView.emptyText} newBelow={chatView.newBelow} hidden={chatChanges.open || agentDrill.open} onscroll={noteLogScrolled} onjump={jumpToNewest} onOpenAgent={(tool) => agentDrill.openAgent(tool)} />
	{#if chatView.prompts.length}
		<div class="chat-prompts" id="chat-prompts">
			{#each chatView.prompts as prompt (prompt.id)}<PromptCard {prompt} />{/each}
		</div>
	{/if}
	{#if picker && host}
		<div class="chat-picker" id="chat-resume-picker" role="dialog" aria-label="Resume an earlier conversation">
			<div class="chat-picker-head">
				<span>Resume an earlier conversation of this repo</span>
				<button type="button" class="filter-btn" onclick={() => (picker = null)}>Close</button>
			</div>
			{#if picker.conversations.length}
				<ul class="chat-picker-list">
					{#each picker.conversations as conversation (conversation.sessionId)}
						<li>
							<button type="button" class="chat-picker-btn" data-session={conversation.sessionId} disabled={sessionCommandBusy || conversation.sessionId === picker.current} onclick={() => resumeConversation(conversation.sessionId)}>{conversationLabel(conversation, picker.current)}</button>
						</li>
					{/each}
				</ul>
			{:else}
				<div class="empty-state">No earlier conversations in this repo.</div>
			{/if}
		</div>
	{/if}
	<ChatComposer
		formId="chat-form"
		inputId="chat-input"
		sendId="chat-send"
		statusId="chat-send-status"
		label="Message to the main session"
		placeholder={host ? 'Message the chat session (/ for commands, paste or drop images)' : 'Message the main session (Enter sends, Shift+Enter or \\ then Enter adds a line, paste or drop images)'}
		bind:draft={chatView.draft}
		maxlength={host ? 20000 : 4000}
		disabled={!chatView.canSend}
		sendDisabled={chatView.busy}
		stopTitle={host ? "Interrupt the chat session's current turn" : "Stop the main session's current turn (Ctrl-C)"}
		status={chatView.sendStatus}
		{dragging}
		ariaControls={hintsOpen ? 'chat-hints' : undefined}
		onsubmit={onSubmit}
		onkeydown={onInputKeydown}
		{history}
		historyOff={hintsOpen}
		oninput={() => (hintIndex = 0)}
		onpaste={onPaste}
		ondragover={onDragOver}
		ondragleave={() => (dragging = false)}
		ondrop={onDrop}
		onstop={interruptTurn}
		onstatusupdate={() => void sendStatusUpdate()}
	>
		{#snippet aboveInput()}
			{#if hintsOpen}
				<ul class="chat-hints" id="chat-hints" role="listbox" aria-label="Commands">
					{#each hints as hint, index (hint.command)}
						<li role="option" aria-selected={index === hintIndex} aria-disabled={hint.terminalOnly} class="chat-hint" class:is-active={index === hintIndex} class:is-terminal-only={hint.terminalOnly}>
							<button type="button" class="chat-hint-btn" tabindex="-1" disabled={hint.terminalOnly} onmousedown={(event) => event.preventDefault()} onclick={() => pickHint(hint)}>
								<span class="mono">{hint.command}{hint.argumentHint ? ` ${hint.argumentHint}` : ''}</span>
								<span class="chat-hint-note">{hint.terminalOnly ? USE_A_TERMINAL : hint.description}{hintKindNote(hint) ? ` (${hintKindNote(hint)})` : ''}</span>
							</button>
						</li>
					{/each}
				</ul>
			{/if}
		{/snippet}
		{#snippet extras()}
			{#if chatView.images.length}
				<div class="chat-images" id="chat-images">
					{#each chatView.images as image (image.id)}
						<span class="chat-image-chip" class:has-thumb={image.preview}>{#if image.preview}<ChipThumb preview={image.preview} />{/if}{image.label}<button type="button" class="chat-image-remove" aria-label="Remove {image.label}" title="Do not send this image" onclick={() => dropImage(image.id)}>×</button></span>
					{/each}
				</div>
			{/if}
			{#if host && chatView.confirmAuto}
				<div class="chat-confirm" id="chat-auto-confirm" role="alertdialog" aria-label="Switch to auto mode">
					<span>{AUTO_CONFIRM_TEXT}</span>
					<button type="button" class="filter-btn" onclick={() => answerAutoConfirm(true)}>Switch to auto</button>
					<button type="button" class="filter-btn" onclick={() => answerAutoConfirm(false)}>Cancel</button>
				</div>
			{/if}
		{/snippet}
		{#snippet controls()}
			{#if host}
				<label class="chat-select">
					<span class="visually-hidden">Permission mode</span>
					<select id="chat-mode" title="Permission mode" value={selectedMode(host)} onchange={onModeChange}>
						{#if host.reportedMode}<option value="" disabled>{reportedModeLabel(host.reportedMode)}</option>{/if}
						{#each modeChoices(host) as choice (choice.value)}<option value={choice.value}>{choice.label}</option>{/each}
					</select>
				</label>
				{#if host.models.length || model}
					<label class="chat-select">
						<span class="visually-hidden">Model</span>
						<select id="chat-model" title="Model" value={model ?? ''} onchange={onModelChange}>
							{#if !model}<option value="">Default model</option>{/if}
							{#each modelChoices(host) as choice (choice.value)}<option value={choice.value}>{choice.label}</option>{/each}
						</select>
					</label>
				{/if}
			{:else}
				<button type="button" class="filter-btn" data-key="escape" disabled={!chatView.canSend} title="Press Esc in its terminal (close a menu, cancel)" onclick={() => sendKey('escape')}>Esc</button>
			{/if}
		{/snippet}
	</ChatComposer>
	{#if chatView.engine?.engine !== 'chat'}
		<details class="chat-screen-details" id="chat-screen-details" ontoggle={(event) => toggleScreen(event.currentTarget)}>
			<summary>Show terminal</summary>
			<!-- Focused, it presses the arrows, Space, Enter and 1 to 9 in the terminal (chat-view.ts keyFromKeyboard); the lines are only text. -->
			<div class="chat-screen mono" id="chat-screen" role="textbox" aria-readonly="true" aria-multiline="true" tabindex="0" aria-label="Terminal screen: keys go to the terminal while this is focused" onkeydown={pressScreenKey}>{chatView.screen}</div>
			<p class="chat-screen-focus" id="chat-screen-focus">Click the screen to focus it: its arrow keys, Space, Enter and 1-9 then go to the terminal.</p>
			<div class="chat-screen-keys" id="chat-screen-keys" role="group" aria-label="Keys for the terminal">
				{#each SCREEN_KEY_BUTTONS as button (button.key)}
					<button type="button" class="filter-btn" data-key={button.key} disabled={!chatView.screenId} onclick={() => sendKey(button.key)}>{button.label}</button>
				{/each}
			</div>
		</details>
	{/if}
</section>
{#each askAreas as AskArea, index (index)}<AskArea />{/each}
</div>

<style>
	.chat-screen:focus-visible { outline: 2px solid var(--accent, currentColor); outline-offset: 2px; }
	.chat-screen:focus-visible::before { content: "keys go to the terminal"; display: block; font-weight: 600; margin-bottom: 0.25rem; }
	.chat-screen-focus { margin: 0.35rem 0 0; font-size: 0.8rem; color: var(--fg-muted); }
	.chat-screen-keys { display: flex; flex-wrap: wrap; gap: 0.3rem; margin-top: 0.4rem; }
	.chat-views { display: inline-flex; gap: 0.35rem; }
	.chat-views [aria-pressed="true"] { background: var(--bg-sunken); color: var(--fg); font-weight: 600; }
	.chat-changes { flex: 1; min-height: 0; overflow-y: auto; }
	.chat-agent { flex: 1; display: flex; flex-direction: column; min-height: 0; }
	.chat-picker { border: 1px solid var(--border); border-radius: 6px; padding: 0.5rem; margin: 0.5rem 0; max-height: 16rem; overflow-y: auto; }
	.chat-picker-head { display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; margin-bottom: 0.35rem; }
	.chat-picker-list { list-style: none; margin: 0; padding: 0; }
	.chat-picker-btn { width: 100%; text-align: left; background: none; border: 0; padding: 0.3rem 0.4rem; color: var(--fg); cursor: pointer; overflow-wrap: anywhere; }
	.chat-picker-btn:hover:not(:disabled) { background: var(--bg-sunken); }
	.chat-picker-btn:disabled { opacity: 0.6; cursor: default; }
</style>
