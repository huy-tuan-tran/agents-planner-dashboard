// When the live connection needs the state fetched again (ui/lib/connection.ts calls these; no DOM, no state).
// A server that restarts (a reverted merge, `daemon.ts restart`) sends a first snapshot built before its own scans have finished, and pushes the next one
// only when something changes: the page asks for the state again once the connection is back, so the lists (the sidebar's Pending review) never wait for a reload.

/** The EventSource readyState of a stream the browser gave up on (a refused answer, not a dropped connection): it never reconnects by itself. */
export const EVENT_SOURCE_CLOSED = 2;

export class ResyncWatch {
	private dropped = false;

	/** The socket closed or the stream failed: the next open needs a fresh fetch. */
	markDropped(): void {
		this.dropped = true;
	}

	/** A connection opened: true once after a drop (fetch the state again), false for the first open and for any open that follows a fetch. */
	takeResync(): boolean {
		const needed = this.dropped;
		this.dropped = false;
		return needed;
	}
}

/** Whether a failed event stream is dead for good and must be replaced by a new one. */
export const streamIsDead = (readyState: number): boolean => readyState === EVENT_SOURCE_CLOSED;
