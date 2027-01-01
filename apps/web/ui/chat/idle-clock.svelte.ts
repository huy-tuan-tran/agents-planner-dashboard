// How long a chat's session has been idle, for the pending rows (pending-rows.ts): a message that the transcript never showed turns into the quiet "not seen"
// note only after the session was idle for a while, never just because time passed while it worked. One clock per chat; `track` is fed the session's working state.

const TICK_MS = 2000;

export class IdleClock {
	private idleSince = $state<number | null>(null);
	private now = $state(Date.now());
	private timer: ReturnType<typeof setInterval> | undefined;

	/** Tell the clock whether the session works now: working clears the idle time, idle starts it (once). */
	track(working: boolean): void {
		if (working) this.idleSince = null;
		else this.idleSince ??= Date.now();
	}

	/** Milliseconds idle so far (0 while it works); reads `now`, so a row that uses it redraws as time passes. */
	idleForMs(): number {
		return this.idleSince === null ? 0 : Math.max(0, this.now - this.idleSince);
	}

	start(): void {
		this.timer ??= setInterval(() => (this.now = Date.now()), TICK_MS);
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
	}
}
