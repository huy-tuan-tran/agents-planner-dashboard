// The screenshots being attached to one comment (a composer or an editor, told apart by its key): choose files, paste an image from the
// clipboard or drop one on the comment box. Each image uploads as soon as it is added and becomes an upload id the comment then names.
// The draft lives here, not in the component, so closing and opening a composer (or a re-render) does not lose what was attached.

import { errorMessage } from '../lib/format.ts';
import { uploadImage } from './comment-api.ts';
import { acceptsImage, admitImage } from './comment-logic.ts';
import type { ImageState } from './comment-logic.ts';

export interface ImageEntry {
	/** Tells entries apart while they change; the list is keyed by it. */
	uid: number;
	name: string;
	dataUrl: string;
	state: ImageState;
	/** The upload id, once uploaded. */
	id: string;
	error: string;
}

const readDataUrl = (file: File) =>
	new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(file);
	});

export class ImageDraft {
	/** Whose upload folder the images go to; the plan the page shows. */
	plan: string;
	// Entries are replaced, never changed in place (so a component that lists them updates).
	entries = $state.raw<readonly ImageEntry[]>([]);
	private uploads: Promise<void>[] = [];
	private nextUid = 1;

	constructor(plan: string) {
		this.plan = plan;
	}

	get count(): number {
		return this.entries.length;
	}

	addFiles(files: readonly File[]): void {
		for (const file of files) {
			const admission = admitImage(file, this.entries.length);
			if (admission.kind === 'skip') continue;
			if (admission.kind === 'full') break;
			const entry: ImageEntry = { uid: this.nextUid++, name: admission.name, dataUrl: '', state: admission.problem ? 'failed' : 'uploading', id: '', error: admission.problem ?? '' };
			this.entries = [...this.entries, entry];
			this.uploads.push(this.upload(entry.uid, file, admission.problem === null));
		}
	}

	private patch(uid: number, change: Partial<ImageEntry>): void {
		this.entries = this.entries.map((entry) => (entry.uid === uid ? { ...entry, ...change } : entry));
	}

	private async upload(uid: number, file: File, send: boolean): Promise<void> {
		try {
			this.patch(uid, { dataUrl: await readDataUrl(file) });
			if (send) this.patch(uid, { id: await uploadImage(this.plan, file), state: 'ready' });
		} catch (err) {
			this.patch(uid, { state: 'failed', error: errorMessage(err) });
		}
	}

	remove(uid: number): void {
		this.entries = this.entries.filter((entry) => entry.uid !== uid);
	}

	/** Resolves once every image has finished uploading (or failed). */
	async settled(): Promise<void> {
		await Promise.all(this.uploads);
	}

	ids(): string[] {
		return this.entries.filter((entry) => entry.state === 'ready').map((entry) => entry.id);
	}

	failed(): number {
		return this.entries.filter((entry) => entry.state === 'failed').length;
	}

	clear(): void {
		this.entries = [];
		this.uploads = [];
	}

	// Handlers for the comment box. An image on the clipboard becomes an attachment; any text that came with it still pastes.
	onPaste = (event: ClipboardEvent): void => {
		const files = [...(event.clipboardData?.files ?? [])].filter((file) => acceptsImage(file.type));
		if (files.length === 0) return;
		if (!event.clipboardData?.getData('text/plain')) event.preventDefault();
		this.addFiles(files);
	};

	onDragOver = (event: DragEvent): void => {
		if ([...(event.dataTransfer?.items ?? [])].some((item) => item.kind === 'file')) event.preventDefault();
	};

	onDrop = (event: DragEvent): void => {
		const files = [...(event.dataTransfer?.files ?? [])].filter((file) => acceptsImage(file.type));
		if (files.length === 0) return;
		event.preventDefault();
		this.addFiles(files);
	};
}

const drafts = new Map<string, ImageDraft>();

/** The draft of the comment box with this key: the same one on every call, so it survives the box being drawn again. */
export function imageDraft(key: string, plan: string): ImageDraft {
	let draft = drafts.get(key);
	if (!draft) {
		draft = new ImageDraft(plan);
		drafts.set(key, draft);
	}
	draft.plan = plan;
	return draft;
}
