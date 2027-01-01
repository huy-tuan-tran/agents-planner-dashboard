<script lang="ts">
	// The autopilot banner under a plan page's header (read only): the plan's project's switch, as the plan payload carries it.
	import { live } from '../../lib/live.svelte.ts';
	import AutopilotBanner from './AutopilotBanner.svelte';
</script>

<AutopilotBanner view={live.payload?.autopilot} />
