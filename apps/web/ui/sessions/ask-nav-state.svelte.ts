// The Brainstorm session's state for the Sessions sidebar: GET /api/ask (status only, read only) every few seconds while the chat-engine add-on is on. The
// entry it adds only navigates (#sessions/ask); nothing here sends anything.

import { pageAddonOn } from '../lib/addon-switch.ts';
import { url } from '../lib/base.ts';
import { everyWhileShown } from '../lib/shown-interval.ts';
import { pageQueryOf } from '../lib/page-ref.ts';
import { pageId } from '../lib/state.svelte.ts';
import type { ChatHostStatus } from '../lib/types.ts';
import { askNavState, type NavState } from './session-nav-view.ts';

const EVERY_MS = 4000;

class AskNav {
	state = $state<NavState | null>(null);
}

export const askNav = new AskNav();
let stop: (() => void) | undefined;

async function read(): Promise<void> {
	if (!pageAddonOn('chat-engine')) {
		askNav.state = null;
		return;
	}
	try {
		const res = await fetch(url(`/api/ask?${pageQueryOf(pageId)}`));
		if (!res.ok) {
			askNav.state = null;
			return;
		}
		const data: { status: ChatHostStatus | null } = await res.json();
		askNav.state = askNavState(data.status);
	} catch {
		// the next read tries again
	}
}

export function startAskNav(): void {
	void read();
	stop ??= everyWhileShown(() => void read(), EVERY_MS);
}

export function stopAskNav(): void {
	stop?.();
	stop = undefined;
}
