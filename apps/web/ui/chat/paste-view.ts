// Images pasted or dropped into the Main session chat box of a terminal session: which clipboard entries are images, which of them fit the message, and
// the names that go with the send. Pure (no DOM), so the rules are unit tested; chat-state.svelte.ts holds the files and does the uploads.
// The server checks everything again by the bytes (apps/server/src/routes/terminal.ts handleChatImageUpload).

/** A hand copy of packages/core/src/storage/chat-paste.ts CHAT_PASTE_PER_MESSAGE and CHAT_PASTE_MAX_BYTES. */
export const PASTE_MAX_COUNT = 5;
export const PASTE_MAX_BYTES = 5 * 1024 * 1024;
export const PASTE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** The part of a File these rules read. */
export interface PastedFile {
	type: string;
	size: number;
}

/** The part of a ClipboardEvent's or DragEvent's data these rules read (`clipboardData` or `dataTransfer`). */
export interface TransferLike<Item extends PastedFile> {
	files?: Iterable<Item> | null;
	items?: Iterable<{ kind: string; type: string; getAsFile(): Item | null }> | null;
}

/**
 * The image files of a paste or a drop. A screenshot copied to the clipboard comes as a file in `files` in some browsers and only as a file item in
 * others; both are read, files first, and never both for the same paste (a browser that lists the same file twice would attach it twice).
 */
export function imageFilesOf<Item extends PastedFile>(transfer: TransferLike<Item> | null | undefined): Item[] {
	if (!transfer) return [];
	const fromFiles = [...(transfer.files ?? [])].filter((file) => file.type.startsWith('image/'));
	if (fromFiles.length > 0) return fromFiles;
	const fromItems: Item[] = [];
	for (const item of transfer.items ?? []) {
		if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
		const file = item.getAsFile();
		if (file) fromItems.push(file);
	}
	return fromItems;
}

/** Why an image cannot go with the message, or null when it can. `waiting` is how many the message already holds. */
export function pasteRefusal(file: PastedFile, waiting: number): string | null {
	if (!PASTE_TYPES.includes(file.type)) return 'only PNG, JPEG, WebP or GIF images can be attached';
	if (file.size > PASTE_MAX_BYTES) return 'an image can be at most 5 MB';
	if (file.size === 0) return 'the image is empty';
	if (waiting >= PASTE_MAX_COUNT) return `at most ${PASTE_MAX_COUNT} images go with one message`;
	return null;
}

/** The files that fit (in order, up to the cap) and a refusal line for each that did not. */
export function choosePasted<Item extends PastedFile>(files: readonly Item[], waiting: number): { accepted: Item[]; refusals: string[] } {
	const accepted: Item[] = [];
	const refusals: string[] = [];
	for (const file of files) {
		const refusal = pasteRefusal(file, waiting + accepted.length);
		if (refusal) refusals.push(refusal);
		else accepted.push(file);
	}
	return { accepted, refusals: [...new Set(refusals)] };
}

/** The address a chip's thumbnail loads from: only a base64 data: URL of a png, jpeg, webp or gif (what the page read from the file), else null. */
export const previewSrc = (preview: string): string | null => (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(preview) ? preview : null);

/** The stored name an upload's reply gives, or null when it is not one the send may name. */
export const storedNameOf = (reply: { name?: unknown }): string | null => (typeof reply.name === 'string' && /^[0-9a-f]{32}\.(png|jpg|webp|gif)$/.test(reply.name) ? reply.name : null);

/** The send's body part for the images: nothing when there are none. */
export const pastedBody = (names: readonly string[]): { pasted?: string[] } => (names.length ? { pasted: [...names] } : {});
