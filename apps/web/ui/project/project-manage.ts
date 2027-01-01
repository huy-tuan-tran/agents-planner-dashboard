// The project form's logic (POST /api/projects/manage and /api/projects/setup, plan j-one-port j-17), decided without the DOM: the request a
// change sends and where, the repos it may detach or attach, and what the panel shows for a reply. A change is first previewed (the server's dry-run lines and a token), and Confirm sends the
// same change with that token, so only what the user saw is written.

import { plural } from '@agent-planner/core/domain/plural.ts';

export type ManageAction = 'rename' | 'detach' | 'remove' | 'attach' | 'create';

export interface ManageRequest {
	action: ManageAction;
	project: string;
	title?: string;
	repo?: string;
	/** create: the home repo and the other repos, each a found repo's name. */
	home?: string;
	repos?: string[];
}

/** GET /api/projects/found: the repos the form may name and where the server looked for them. */
export interface FoundReply {
	looked: string[];
	repos: { name: string }[];
}

/** Create and attach run init.ts --project's steps (the setup route); rename, detach and remove change the data folder only (the manage route). */
export const endpointFor = (action: ManageAction): 'setup' | 'manage' => (action === 'create' || action === 'attach' ? 'setup' : 'manage');

/** The found repos a project may still take: those not already among its repos. */
export const attachable = (found: readonly { name: string }[], repos: readonly { name: string }[]): string[] => found.map((repo) => repo.name).filter((name) => !repos.some((repo) => repo.name === name));

/** The line that says where the form looked, so a repo it does not offer is explained. */
export const lookedLine = (found: FoundReply | null): string => (found === null ? 'Looking for repos...' : found.looked.length ? `Repos found next to the known ones, in ${found.looked.join(', ')}. A repo elsewhere: set it up once with init.ts --project ... --repo <name>=<dir>.` : 'No folder to look in yet: set a project up once with init.ts --project.');

export interface ManageReply {
	lines?: string[];
	token?: string;
	error?: string;
	refusals?: string[];
}

/** The body of a preview (no token) or of its Confirm (`apply` with the preview's token). */
export const manageBody = (request: ManageRequest, token: string | null): Record<string, unknown> => ({ ...request, ...(token === null ? {} : { apply: true, token }) });

/** The repos a detach may name: every repo but the home, which holds the data folder. */
export const detachable = (repos: readonly { name: string; home: boolean }[]): string[] => repos.filter((repo) => !repo.home).map((repo) => repo.name);

/** A preview's lines with the steps already done folded into one count line, so what would change stands out. */
export function foldUnchanged(lines: readonly string[]): string[] {
	const kept = lines.filter((line) => !/: unchanged$/.test(line));
	const done = lines.length - kept.length;
	return done && kept.length ? [...kept, `(${plural(done, 'step')} already done)`] : [...lines];
}

/** What the panel shows for a reply: the lines to list, whether Confirm may be pressed (a preview that passed), and a status line. */
export function describeManageReply(reply: ManageReply, ok: boolean, applied: boolean): { lines: string[]; canConfirm: boolean; status: string } {
	// A stale Confirm comes back with the new preview and its token: show it, so the next Confirm applies what is shown now.
	if (!ok && reply.token && reply.lines) return { lines: reply.lines, canConfirm: true, status: reply.error ?? 'the preview changed' };
	if (!ok) return { lines: reply.refusals ?? reply.lines ?? [], canConfirm: false, status: reply.error ?? 'refused' };
	if (applied) return { lines: reply.lines ?? [], canConfirm: false, status: 'Done.' };
	const lines = foldUnchanged(reply.lines ?? []);
	const changes = lines.some((line) => / would /.test(line));
	return { lines, canConfirm: changes && Boolean(reply.token), status: changes ? 'Nothing is written until you press Confirm.' : 'Nothing to change.' };
}

/** The label of a change's Confirm button. */
const CONFIRM: Record<ManageAction, string> = { rename: 'Confirm rename', detach: 'Confirm detach', remove: 'Confirm remove (move to _deleted)', attach: 'Confirm attach', create: 'Confirm create' };
export const confirmLabel = (action: ManageAction): string => CONFIRM[action];
