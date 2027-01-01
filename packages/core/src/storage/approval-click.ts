// What the user's Complete click is bound to, for `merge.ts --approved`: the owner's storage folder (real path) and a digest of the card's words and commits at the
// click. The server stores both with the click in its memory; merge.ts sends the digest of the card it read, so a card edited after the click, or read from another
// owner, does not match (apps/server/src/routes/pending.ts `handleClickProof`).

import { createHash, randomUUID } from 'node:crypto';
import { realOrResolved } from './fs-safe.ts';

/** The fields a merge approval depends on. */
export interface ApprovalFields {
	kind: string;
	title: string;
	body: string;
	commits: string;
}

/** The owner's folder as the disk names it (symlinks followed), so a plan page, a project page and a CLI's `--plan` flag agree on one key. */
export const realOwnerRoot = realOrResolved;

/** sha256 over the card's kind, title, body and commits and its owner's real folder (JSON, so no field can run into the next). */
export function approvalDigest(fields: ApprovalFields, ownerRoot: string): string {
	return createHash('sha256').update(JSON.stringify([fields.kind, fields.title, fields.body, fields.commits, realOwnerRoot(ownerRoot)])).digest('hex');
}

/** The key of a click in the server's memory: the owner's real folder and the item id, never the page that showed it. */
export const clickKey = (ownerRoot: string, itemId: string): string => `${realOwnerRoot(ownerRoot)}\0${itemId}`;

/** A click in the server's memory: when, the digest of the card at the click, whether a merge spent it, and the lease a merge holds on it while it runs. */
export interface ClickRecord {
	at: string;
	digest: string;
	consumed: boolean;
	lease?: { token: string; until: number };
}

/** How long a merge holds a click before another may ask for it (a merge that dies without releasing it). */
export const CLICK_LEASE_MS = 5 * 60_000;

export interface ClickAnswer {
	clicked: boolean;
	changed?: true;
	used?: true;
	inUse?: true;
	token?: string;
	at?: string;
}

/**
 * The check of `merge.ts --approved`, atomic (the server handles one request at a time on this map): a click that exists, is unspent, matches the card's digest and
 * is not leased gets leased to the caller and returns its token; a second check during the lease is `inUse`, so two merges cannot both see the click.
 */
export function checkClick(record: ClickRecord | undefined, digest: string, now: number, newToken: () => string = randomUUID): ClickAnswer {
	if (!record) return { clicked: false };
	if (record.consumed) return { clicked: false, used: true };
	if (record.digest !== digest) return { clicked: false, changed: true };
	if (record.lease && record.lease.until > now) return { clicked: false, inUse: true };
	const token = newToken();
	record.lease = { token, until: now + CLICK_LEASE_MS };
	return { clicked: true, token, at: record.at };
}

const holds = (record: ClickRecord | undefined, token: string, now: number): record is ClickRecord => record !== undefined && !record.consumed && record.lease?.token === token && record.lease.until > now;

/** Spends the click for the holder of its lease; false for any other token, an expired lease or a click already spent. */
export function spendClick(record: ClickRecord | undefined, token: string, now: number): boolean {
	if (!holds(record, token, now)) return false;
	record.consumed = true;
	delete record.lease;
	return true;
}

/** Gives the lease back (a merge that failed before it committed); false when the token does not hold it. */
export function releaseClick(record: ClickRecord | undefined, token: string, now: number): boolean {
	if (!holds(record, token, now)) return false;
	delete record.lease;
	return true;
}
