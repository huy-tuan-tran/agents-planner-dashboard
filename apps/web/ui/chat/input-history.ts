// Up and Down in a chat box recall the user's own earlier messages (specs/core/terminal-and-chat.md, "Recalling a sent message"). No DOM: ChatComposer.svelte
// feeds it the key and the caret. The list is what the user sent from this box (never a reply of the model): the last 50, per dashboard, page and box, in
// localStorage. The text being typed is kept while the user walks back and is what Down ends on.

export const HISTORY_MAX = 50;
/** A message longer than this is not kept (the boxes take at most this much anyway). */
export const HISTORY_ENTRY_MAX = 20_000;

/** The localStorage key of one box: `box` is `main`, `brainstorm-session` or `brainstorm`; `perDashboardKey` adds the dashboard. */
export const historyKey = (pageId: string, box: string, perDashboardKey: (key: string) => string): string => perDashboardKey(`dashboard.history.${box}.${pageId}`);

/** The stored list: strings only, none blank or too long, at most the last 50; anything else (bad JSON, wrong shape) is an empty list. */
export function parseHistory(raw: string | null): string[] {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '' && entry.length <= HISTORY_ENTRY_MAX).slice(-HISTORY_MAX);
	} catch {
		return [];
	}
}

/** The storage the history uses: `localStorage`, or none (a private window that refuses it: the history then lasts until the page closes). */
export interface HistoryStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

/** Whether the caret sits on the first line (no line break before it) with nothing selected; an empty box counts. */
export const caretOnFirstLine = (text: string, start: number, end: number): boolean => text === '' || (start === end && !text.slice(0, start).includes('\n'));
/** Whether the caret sits on the last line (no line break after it) with nothing selected; an empty box counts. */
export const caretOnLastLine = (text: string, start: number, end: number): boolean => text === '' || (start === end && !text.slice(end).includes('\n'));

export interface RecallKey {
	key: string;
	shiftKey: boolean;
	ctrlKey: boolean;
	altKey: boolean;
	metaKey: boolean;
	isComposing?: boolean;
}

/** The result of a recall: the box's new text and where the caret goes (the start after Up, so Up goes on; the end after Down). */
export interface Recalled {
	text: string;
	caret: 'start' | 'end';
}

export class MessageHistory {
	#list: string[];
	/** Where the walk is: an index into the list, or null while the box holds the user's own draft. */
	#at: number | null = null;
	/** What the box held when the walk began: where Down ends. */
	#draft = '';
	/** The text the walk put in the box, to tell the user's edit of it from it. */
	#shown = '';

	readonly #storage: HistoryStorage | null;
	readonly #key: string;

	constructor(storage: HistoryStorage | null, key: string) {
		this.#storage = storage;
		this.#key = key;
		this.#list = parseHistory(storage?.getItem(key) ?? null);
	}

	get entries(): readonly string[] {
		return this.#list;
	}

	/** Records a message the user sent. Blank text and a repeat of the last message are not kept. Ends any walk. */
	add(text: string): void {
		const message = text.trim();
		this.#at = null;
		if (message === '' || message.length > HISTORY_ENTRY_MAX || this.#list[this.#list.length - 1] === message) return;
		this.#list = [...this.#list, message].slice(-HISTORY_MAX);
		try {
			this.#storage?.setItem(this.#key, JSON.stringify(this.#list));
		} catch {
			// storage full or refused: the list lives on in memory
		}
	}

	/**
	 * What Up (`-1`) or Down (`1`) does with the box's text and caret: the new text, or null when the key keeps its usual meaning (a modifier, an IME composition,
	 * a caret that is not on the first line for Up or the last line for Down, nothing to recall). Up from the user's own draft keeps that draft; Down past the
	 * newest message puts it back. A walk whose text the user then edited is over: the edited text is their draft now.
	 */
	recall(event: RecallKey, text: string, start: number, end: number): Recalled | null {
		const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
		if (step === 0 || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return null;
		if (this.#at !== null && text !== this.#shown) this.#at = null;
		if (step === -1) {
			if (this.#list.length === 0 || !caretOnFirstLine(text, start, end)) return null;
			if (this.#at === null) {
				this.#draft = text;
				this.#at = this.#list.length - 1;
			} else if (this.#at > 0) this.#at -= 1;
			return this.#show('start');
		}
		if (this.#at === null || !caretOnLastLine(text, start, end)) return null;
		if (this.#at < this.#list.length - 1) {
			this.#at += 1;
			return this.#show('end');
		}
		this.#at = null;
		this.#shown = this.#draft;
		return { text: this.#draft, caret: 'end' };
	}

	#show(caret: 'start' | 'end'): Recalled {
		this.#shown = this.#list[this.#at ?? 0] ?? '';
		return { text: this.#shown, caret };
	}
}
