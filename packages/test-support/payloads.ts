// Shapes of JSON the product prints that no product module declares as a type, as the tests read them (with parseJson / jsonBody).
// The server's payloads (StatePayload, PlansResponse, ChatReply...) are in apps/server/src/types.ts and the stored files in
// packages/core/src/types/: use those first. The route replies below are bodies the server builds inline.
import type { DeliveryBody } from '../../apps/server/src/types.ts';

/** The Stop hook's answer (apps/hooks/finish-check.ts), the shape Claude Code reads: `decision: 'block'` with a reason, and/or a warning. */
export type StopHookReply = { decision?: 'block'; reason?: string; systemMessage?: string };

/** What the fake orca, tmux and herdr log per call (FAKE_LOG): the argv they were run with, one JSON array per line. */
export type FakeCall = string[];

/** A line of a Claude Code session transcript, as far as the tests read one. */
export type TranscriptLine = { type: string; uuid?: string; message?: { role?: string; content?: unknown } };

/** The fake tmux's own state (FAKE_TMUX_DIR/sessions.json): the sessions it was asked to create, by name, with the identity variables it got. */
export type FakeTmuxSessions = Record<string, { cwd?: string; command: string[]; env?: Record<string, string> }>;

/** Any route's refusal: the reason in `error`. */
export type ErrorReply = { error?: string };

/** POST /api/comment-images: the upload id a comment then names. */
export type UploadReply = { id: string };

/** POST /api/pending/move with `to: 'close'` (the user's Complete): 409 with `openComments` until open comments are confirmed. */
export type CloseItemReply = ErrorReply & { completed?: boolean; notified?: boolean; notifyError?: string; openComments?: number; closedComments?: number };

/** POST /api/chat/send, /api/pickup/nudge and /api/comments/direct: sent with how the delivery went, or refused. */
export type DeliveryReply = ErrorReply & Partial<DeliveryBody> & { sent?: boolean; items?: number; mainSession?: string };

/** GET /api/chat/screen: the main session terminal's last lines. */
export type ScreenReply = ErrorReply & { lines: string[] };
