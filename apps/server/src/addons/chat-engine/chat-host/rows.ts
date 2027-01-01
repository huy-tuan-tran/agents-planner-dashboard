// The chat engine's rows. Final rows come from the session transcript through the same decoder as the terminal engine (chat-rows.ts), so
// both engines show one session the same way, hook injections and history included. While a reply streams, the SDK's stream events make
// draft rows, `draft:<message id>:<block index>`, and the transcript record of that block replaces its draft (the row carries `replaces`).
//
// The two sources race: the transcript is read on a poll, the stream through the SDK. So a draft and its final are paired by order, whichever
// comes first: the n-th text (or thinking) draft of a message goes with the n-th text (or thinking) row of that message's records.
// The decoder makes no row of a blank block (whitespace-only text, an empty thinking block), so a blank draft is never shown and is
// forgotten when its block stops: it would take a final's place in that order, or end as a false "interrupted" row.

import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import { ChatRowLog, TEXT_CAP, recordChanges, type ChatRowDraft } from '../../../chat-rows.ts';
import type { ChatRow } from '../../../types.ts';

type DraftKind = 'text' | 'thinking';

interface Draft {
	id: string;
	kind: DraftKind;
	at: string;
	text: string;
	/** The length last stamped into the log; 0 before the first. */
	shown: number;
	/** open: deltas still arrive; interrupted: the turn ended without its final; replaced: its final row took its place. */
	state: 'open' | 'interrupted' | 'replaced';
}

/** One assistant message's drafts (by block index) and final rows, each kind's list in block order. */
interface MessageBlocks {
	drafts: Map<number, Draft>;
	order: Record<DraftKind, number[]>;
	finals: Record<DraftKind, ChatRowDraft[]>;
}

// A draft is stamped again once it grew by 32 characters and by an eighth: a long reply then costs a few dozen pushes, not one per delta.
const DRAFT_STEP_CHARS = 32;
const DRAFT_STEP_RATIO = 0.125;
// Messages whose drafts are tracked; older ones have long been settled.
const MESSAGES_KEPT = 50;

export const draftId = (messageId: string, index: number): string => `draft:${messageId}:${index}`;

const isBlank = (draft: Draft): boolean => draft.text.trim() === '';

export class ChatEngineRows {
	readonly log: ChatRowLog;
	readonly #messages = new Map<string, MessageBlocks>();
	#currentMessage: string | null = null;

	constructor(log: ChatRowLog = new ChatRowLog()) {
		this.log = log;
	}

	/** One SDK `stream_event` of the main thread (the caller drops subagent events). -> the rows it changed. */
	streamEvent(event: unknown, at: string): ChatRow[] {
		const revBefore = this.log.rev;
		const fields = objectFields(event);
		if (fields?.type === 'message_start') {
			const id = objectFields(fields.message)?.id;
			this.#currentMessage = typeof id === 'string' && id ? id : null;
		} else if (fields?.type === 'content_block_start' && this.#currentMessage) {
			const block = objectFields(fields.content_block);
			const kind = block?.type === 'text' || block?.type === 'thinking' ? block.type : null;
			if (kind && typeof fields.index === 'number') this.#openDraft(this.#currentMessage, fields.index, kind, at);
		} else if (fields?.type === 'content_block_delta' && this.#currentMessage && typeof fields.index === 'number') {
			const delta = objectFields(fields.delta);
			const piece = delta?.type === 'text_delta' ? delta.text : delta?.type === 'thinking_delta' ? delta.thinking : null;
			const draft = this.#messages.get(this.#currentMessage)?.drafts.get(fields.index);
			if (draft?.state === 'open' && typeof piece === 'string') {
				draft.text += piece;
				if (draft.text.length - draft.shown >= Math.max(DRAFT_STEP_CHARS, draft.shown * DRAFT_STEP_RATIO) && !isBlank(draft)) this.#stamp(draft);
			}
		} else if (fields?.type === 'content_block_stop' && this.#currentMessage && typeof fields.index === 'number') {
			const blocks = this.#messages.get(this.#currentMessage);
			const draft = blocks?.drafts.get(fields.index);
			if (blocks && draft?.state === 'open' && isBlank(draft)) this.#forget(blocks, fields.index, draft.kind);
		}
		return this.log.since(revBefore);
	}

	/** One transcript line: its rows, each final text or thinking row replacing the draft it pairs with. -> the rows it changed. */
	transcriptLine(line: string): ChatRow[] {
		let record: unknown;
		try {
			record = JSON.parse(line);
		} catch {
			return [];
		}
		const revBefore = this.log.rev;
		this.log.ingestRecord(record);
		const entry = objectFields(record);
		const messageId = objectFields(entry?.message)?.id;
		if (entry?.type === 'assistant' && entry.isSidechain !== true && typeof messageId === 'string' && messageId) {
			const blocks = this.#blocksOf(messageId);
			for (const change of recordChanges(record)) {
				if (change.type !== 'row' || (change.row.kind !== 'text' && change.row.kind !== 'thinking')) continue;
				blocks.finals[change.row.kind].push(change.row);
				this.#pair(blocks, change.row.kind);
			}
		}
		return this.log.since(revBefore);
	}

	/**
	 * The turn ended (its result arrived and the transcript was read once more). A draft no final row took the place of was cut short by an
	 * interrupt: it stays, as an "interrupted" status row holding the text that had streamed; a blank one, never shown, is forgotten.
	 * -> the rows it changed.
	 */
	closeDrafts(): ChatRow[] {
		const revBefore = this.log.rev;
		for (const blocks of this.#messages.values()) {
			for (const [index, draft] of blocks.drafts) {
				if (draft.state !== 'open') continue;
				if (isBlank(draft)) {
					this.#forget(blocks, index, draft.kind);
					continue;
				}
				draft.state = 'interrupted';
				this.log.put({ kind: 'status', id: draft.id, at: draft.at, status: 'interrupted', text: draft.text.slice(0, TEXT_CAP), clipped: draft.text.length > TEXT_CAP });
			}
		}
		this.#currentMessage = null;
		return this.log.since(revBefore);
	}

	#blocksOf(messageId: string): MessageBlocks {
		let blocks = this.#messages.get(messageId);
		if (!blocks) {
			blocks = { drafts: new Map(), order: { text: [], thinking: [] }, finals: { text: [], thinking: [] } };
			this.#messages.set(messageId, blocks);
			for (const oldest of this.#messages.keys()) {
				if (this.#messages.size <= MESSAGES_KEPT) break;
				this.#messages.delete(oldest);
			}
		}
		return blocks;
	}

	#openDraft(messageId: string, index: number, kind: DraftKind, at: string): void {
		const blocks = this.#blocksOf(messageId);
		if (blocks.drafts.has(index)) return;
		blocks.drafts.set(index, { id: draftId(messageId, index), kind, at, text: '', shown: 0, state: 'open' });
		blocks.order[kind].push(index);
		this.#pair(blocks, kind);
	}

	// Pairs every draft and final of one kind that both exist. The final is stamped again with `replaces`, which drops the draft from the log
	// and tells a page to drop its copy; a draft whose final came first is replaced before it ever shows, and its later deltas are ignored.
	#pair(blocks: MessageBlocks, kind: DraftKind): void {
		const pairs = Math.min(blocks.order[kind].length, blocks.finals[kind].length);
		for (let at = 0; at < pairs; at += 1) {
			const draftIndex = blocks.order[kind][at];
			const draft = draftIndex === undefined ? undefined : blocks.drafts.get(draftIndex);
			const final = blocks.finals[kind][at];
			if (!draft || !final || draft.state === 'replaced') continue;
			draft.state = 'replaced';
			this.log.put(final, { replaces: draft.id });
		}
	}

	// Only an open draft, which no final has taken: every later draft of its kind is open too, so the pairs made so far keep their places.
	#forget(blocks: MessageBlocks, index: number, kind: DraftKind): void {
		blocks.drafts.delete(index);
		blocks.order[kind] = blocks.order[kind].filter((drafted) => drafted !== index);
		this.#pair(blocks, kind);
	}

	#stamp(draft: Draft): void {
		const text = draft.text.slice(0, TEXT_CAP);
		const clipped = draft.text.length > TEXT_CAP;
		if (draft.kind === 'text') this.log.put({ kind: 'text', id: draft.id, at: draft.at, role: 'assistant', text, clipped, images: [] });
		else this.log.put({ kind: 'thinking', id: draft.id, at: draft.at, text, clipped });
		draft.shown = draft.text.length;
	}
}
