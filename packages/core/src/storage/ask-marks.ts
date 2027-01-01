// The two small ask facts the pending store writes and reads (a baseline's unknown digest, the transform marker); domain/ask.ts re-exports them.

/** The digest part of a baseline the server could not compute (a timeout listing the files): the ask's first pickup completes it. */
export const BASELINE_STATUS_UNKNOWN = 'unknown';

/** True for a baseline that holds only HEAD (the server could not list the files): `ask.ts answer` waits for the pickup to complete it. */
export const isPartialBaseline = (baseline: string | undefined): boolean => (baseline ?? '').split(' ')[1] === BASELINE_STATUS_UNKNOWN;

/** The baseline of a folder git could not read (no checkout, or a sandbox that hides `.git`): never a real state, so the first pickup replaces it with the state of now. */
export const isUnreadBaseline = (baseline: string | undefined): boolean => baseline === 'none none';

/** The marker `ask.ts transform` stores while it makes its task: `<task id>:<ISO time>`. */
export const askTransformMarker = (task: string, now: Date = new Date()): string => `${task}:${now.toISOString()}`;
