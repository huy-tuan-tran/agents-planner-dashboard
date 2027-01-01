// A poll that costs the server work and changes only what is on screen: it skips while the browser tab is hidden and runs once when it shows again.

export function everyWhileShown(run: () => void, ms: number): () => void {
	const tick = () => {
		if (!document.hidden) run();
	};
	const timer = setInterval(tick, ms);
	document.addEventListener('visibilitychange', tick);
	return () => {
		clearInterval(timer);
		document.removeEventListener('visibilitychange', tick);
	};
}
