<script lang="ts">
	// The project page's autopilot switch: the toggle (turning it on goes through a confirm step that prints the stop list), and, while it is
	// on, the banner with the time left, Extend, the take count and each choice taken; after it ended by itself the banner says so and the toggle
	// reads "Turn on again". All text is rendered as text.
	import { live } from '../../lib/live.svelte.ts';
	import { AUTOPILOT_ON_TEXT, AUTOPILOT_STOP_LIST, autopilotLifetimeView, autopilotToggleView } from './autopilot-view.ts';
	import AutopilotBanner from './AutopilotBanner.svelte';
	import { autopilotClock, autopilotSwitch, extendAutopilot, setAutopilot } from './autopilot-state.svelte.ts';

	const view = $derived(live.project?.autopilot);
	const lifetime = $derived(autopilotLifetimeView(view, autopilotClock.now));
	const running = $derived(lifetime.state === 'on' || lifetime.state === 'last-hour');
	// The page's clock can pass `endsAt` before the next snapshot: the toggle then already reads off.
	const toggle = $derived(autopilotToggleView(view && view.on && !running ? { ...view, on: false, cause: 'expired' } : view));

	const clickToggle = (): void => {
		if (toggle.turnsTo) autopilotSwitch.confirming = true;
		else void setAutopilot(false);
	};
</script>

<AutopilotBanner {view} onTurnOff={() => setAutopilot(false)} onExtend={() => extendAutopilot()} busy={autopilotSwitch.busy} />

<div class="autopilot-bar" id="autopilot-bar">
	{#if !running}
		<button type="button" class="filter-btn" id="autopilot-toggle" title={toggle.title} disabled={toggle.disabled || autopilotSwitch.busy} onclick={clickToggle}>{toggle.label}</button>
	{/if}
	{#if autopilotSwitch.confirming && !running}
		<div class="autopilot-confirm" role="group" aria-label="Turn autopilot on">
			<p class="confirm-text">{AUTOPILOT_ON_TEXT}</p>
			<ul>{#each AUTOPILOT_STOP_LIST as entry}<li>{entry}</li>{/each}</ul>
			<p class="confirm-text">It turns itself off when the plan that is active now is done, or after 24 hours. You can undo any choice it took: Move back to review.</p>
			<button type="button" class="comment-send" id="autopilot-confirm" disabled={autopilotSwitch.busy} onclick={() => setAutopilot(true)}>Yes, turn autopilot on</button>
			<button type="button" class="comment-cancel" onclick={() => (autopilotSwitch.confirming = false)}>Cancel</button>
		</div>
	{/if}
	<span class="comment-status" role="alert">{autopilotSwitch.message}</span>
</div>
