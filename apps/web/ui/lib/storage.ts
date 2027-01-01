// What the browser remembers (localStorage) for the page: reads and writes that never throw when storage is blocked.

export function readStored(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

export function writeStored(key: string, value: string): void {
	try {
		localStorage.setItem(key, value);
	} catch {
		// storage blocked: the choice just won't persist
	}
}
