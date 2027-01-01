// The project page's autopilot switch: the confirm step, the request in flight and the last message (ui/addons/autopilot/autopilot-view.ts decides the
// words). The switch itself is the server's: the reply replaces the page's copy at once, the next snapshot confirms it.

import { url } from '../../lib/base.ts';
import { errorMessage } from '../../lib/format.ts';
import { live } from '../../lib/live.svelte.ts';
import { currentProject } from '../../lib/state.svelte.ts';
import type { AutopilotView, ErrorReply } from '../../lib/types.ts';
import { activePlanId } from './autopilot-view.ts';
import { JSON_HEADERS } from '../../lib/post.ts';

class AutopilotSwitch {
	/** The confirm step (with the stop list) is open. */
	confirming = $state(false);
	busy = $state(false);
	message = $state('');
}

export const autopilotSwitch = new AutopilotSwitch();

/** The page's clock for the countdown, to the minute: read by the bar and the banners, moved by `runAutopilotClock` (a timer on the page, no request). */
class AutopilotClock {
	now = $state(Date.now());
}

export const autopilotClock = new AutopilotClock();
const CLOCK_TICK_MS = 15_000;

/** Starts the clock while a component shows the countdown; returns what stops it. */
export function runAutopilotClock(): () => void {
	autopilotClock.now = Date.now();
	const timer = setInterval(() => (autopilotClock.now = Date.now()), CLOCK_TICK_MS);
	return () => clearInterval(timer);
}

/** The Extend click: the 24 hours start again from now (POST /api/autopilot/extend, the same guard as the switch-on click). The reply replaces the page's copy. */
export async function extendAutopilot(): Promise<void> {
	autopilotSwitch.busy = true;
	autopilotSwitch.message = '';
	try {
		const res = await fetch(url('/api/autopilot/extend'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ project: currentProject }) });
		const reply: AutopilotView & ErrorReply = await res.json().catch(() => ({}));
		if (!res.ok) autopilotSwitch.message = reply.error ?? `could not extend autopilot (${res.status})`;
		else if (live.project) live.project = { ...live.project, autopilot: reply };
	} catch (err) {
		autopilotSwitch.message = errorMessage(err);
	}
	autopilotSwitch.busy = false;
}

/** Sends the switch's new value. Turning it on is only ever called from the confirm step's button. */
export async function setAutopilot(on: boolean): Promise<void> {
	autopilotSwitch.busy = true;
	autopilotSwitch.message = '';
	try {
		const res = await fetch(url('/api/autopilot'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ project: currentProject, on, ...(on ? { plan: activePlanId(live.project?.project.plans) } : {}) }) });
		const reply: AutopilotView & ErrorReply = await res.json().catch(() => ({}));
		if (!res.ok) autopilotSwitch.message = reply.error ?? `could not change autopilot (${res.status})`;
		else {
			if (live.project) live.project = { ...live.project, autopilot: reply };
			if (reply.summaryError) autopilotSwitch.message = `Autopilot is off; the summary card could not be written: ${reply.summaryError}`;
		}
		if (res.ok) autopilotSwitch.confirming = false;
	} catch (err) {
		autopilotSwitch.message = errorMessage(err);
	}
	autopilotSwitch.busy = false;
}
