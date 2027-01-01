// What the danger zone says before a plan is deleted (moved to plans/_deleted/, never erased): what the move takes and what blocks it,
// and when the delete button may be pressed. Pure, so it is unit tested; DangerZone.svelte only renders it.

import type { FootprintReply } from '../lib/types.ts';

const MB = 1024 * 1024;

export function formatSize(bytes: number): string {
	return bytes >= MB ? `${(bytes / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export interface DeletePreview {
	text: string;
	blocked: boolean;
}

export function describeDelete({ footprint, blockers }: Pick<FootprintReply, 'footprint' | 'blockers'>): DeletePreview {
	const blocked = blockers.length > 0;
	const holds = `${footprint.archived} archived items, ${footprint.pending + footprint.pickup} live items, ${footprint.comments} comments, ${formatSize(footprint.bytes)}`;
	return { blocked, text: `Deleting moves this plan's folder to plans/_deleted/ (${holds}). Nothing is erased: plans.ts restore brings it back.${blocked ? ` Blocked: ${blockers.join('; ')}.` : ''}` };
}

export const PREVIEW_UNREADABLE: DeletePreview = { blocked: true, text: 'Could not read what this plan holds.' };

/** The plan id must be typed exactly (spaces around it do not count), nothing may block the move, and no delete may be under way. */
export function deleteAllowed({ blocked, typed, planId, deleting }: { blocked: boolean; typed: string; planId: string; deleting: boolean }): boolean {
	return !deleting && !blocked && typed.trim() === planId;
}
