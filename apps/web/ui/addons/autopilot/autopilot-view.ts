// What the autopilot switch says on the page, as plain decisions: the toggle's label, the confirm step with the stop list, the banner on a
// project page while it is on, and how a card taken by autopilot is marked. No DOM and no state. The behaviour is in specs/core/routes-and-security.md,
// "Security notes", and specs/core/data-and-inbox.md.

import { parseAutopilotReason } from '@agent-planner/core/domain/autopilot-wait.ts';
import { url } from '../../lib/base.ts';
import { formatClock, shortShas } from '../../lib/format.ts';
import { ITEM_OUTCOME_LABEL } from '../../lib/outcome.ts';
import type { AutopilotTakeView, AutopilotView, InboxItem, ProjectPlanSummary } from '../../lib/types.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

/** The kinds of question card that always wait for you, switch or not (the stop list in specs/core/data-and-inbox.md, "Autopilot: which question cards it takes"). */
export const AUTOPILOT_STOP_LIST: readonly string[] = [
	'security (tokens, credentials, sandboxes, guards)',
	'destructive (delete, force push, anything that cannot be undone)',
	'outward (publish, deploy, message someone)',
	'caps (raising an eval or verify cap)',
	'verify (unlocking or deciding a verify task)',
	'tickets (approving an improvement ticket)',
	'merge (merging into main)',
	'review cards (acceptance and review items)',
];

/** What turning it on lets a session do, for the confirm step. */
export const AUTOPILOT_ON_TEXT = 'With autopilot on, a session may answer its own question card of a low-risk kind (design, implementation, naming, scope, testing, docs, process) with the option it recommends, and carry on without asking you. These always wait for you:';

/** The reopen note: Move back to review sends nothing to a session. */
export const AUTOPILOT_REOPEN_TEXT = 'Moving it back to review sends nothing to the session: the session sees this on its next prompt and sets the task back to waiting for you itself.';

export interface AutopilotToggleView {
	/** The button's label. */
	label: string;
	/** What the button does: the value the request sends. */
	turnsTo: boolean;
	disabled: boolean;
	title: string;
}

export function autopilotToggleView(view: AutopilotView | null | undefined): AutopilotToggleView {
	if (!view) return { label: 'Autopilot', turnsTo: true, disabled: true, title: 'Loading' };
	if (view.on) return { label: 'Turn autopilot off', turnsTo: false, disabled: false, title: 'Cards that autopilot took stay in the archive; you can move each back to review.' };
	if (!view.enabled) return { label: 'Autopilot is disabled', turnsTo: true, disabled: true, title: 'This dashboard runs with DASHBOARD_AUTOPILOT=off' };
	if (view.cause === 'expired' || view.cause === 'plan-done') return { label: AUTOPILOT_TURN_ON_AGAIN, turnsTo: true, disabled: false, title: 'Lets a session take the recommended option of a low-risk question card itself, for 24 hours from now' };
	return { label: 'Turn autopilot on', turnsTo: true, disabled: false, title: 'Lets a session take the recommended option of a low-risk question card itself' };
}

const choicesText = (count: number): string => `${plural(count, 'choice')} taken`;

/**
 * The banner's one line, from the lifetime view: "Autopilot on · 17 h 12 m left · since 09:10 · 3 choices taken", "Autopilot expired at 06:56 · 3 choices taken";
 * null when there is nothing to say (off by the user's click, never on).
 */
export function autopilotBannerText(view: AutopilotView | null | undefined, now: number): string | null {
	const lifetime = autopilotLifetimeView(view, now);
	if (lifetime.state === 'idle' || !view) return null;
	const since = lifetime.state === 'on' || lifetime.state === 'last-hour' ? ` · since ${formatClock(view.since)}` : '';
	return `${lifetime.text}${since} · ${choicesText(view.takeCount)}`;
}

/** The last hour of the 24: the countdown turns amber and Extend is always offered. */
export const LAST_HOUR_MS = 60 * 60 * 1000;

/** "17 h 12 m", "42 m", "1 m": the time left to the minute, rounded up so it never reads 0 m while it is on. */
export function formatTimeLeft(ms: number): string {
	const minutes = Math.max(1, Math.ceil(ms / 60_000));
	const hours = Math.floor(minutes / 60);
	return hours > 0 ? `${hours} h ${minutes % 60} m` : `${minutes} m`;
}

/** The time of day, 24 h clock: "06:56". */
export function formatHourMinute(iso: string | undefined): string {
	const time = new Date(iso ?? NaN);
	return Number.isNaN(time.getTime()) ? '--' : time.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
}

/**
 * What the switch says about its lifetime, decided from the server's verdict (`on`, `endsAt`, `cause`) and the page's clock, never from the raw file:
 * `on` (time left), `last-hour` (amber, time left), `expired` (24 h ran out, also when the clock passed `endsAt` before the next snapshot), `plan-done`
 * (it turned itself off because its plan is done), or `idle` (off by the user's own click, never on, or no verdict yet: nothing to say).
 */
export interface AutopilotLifetimeView {
	state: 'on' | 'last-hour' | 'expired' | 'plan-done' | 'idle';
	/** The banner and bar text: "Autopilot on · 17 h 12 m left", "Autopilot expired at 06:56", ... ; '' when idle. */
	text: string;
	/** Extend is offered: on and in the last hour, or on at all (the page shows it beside the countdown while on). */
	canExtend: boolean;
	/** Turn it on again is offered instead (expired or plan done). */
	canTurnOnAgain: boolean;
}

export function autopilotLifetimeView(view: AutopilotView | null | undefined, now: number): AutopilotLifetimeView {
	const idle: AutopilotLifetimeView = { state: 'idle', text: '', canExtend: false, canTurnOnAgain: false };
	if (!view) return idle;
	const endsAt = view.endsAt ? Date.parse(view.endsAt) : Number.NaN;
	if (view.on && !Number.isNaN(endsAt)) {
		const left = endsAt - now;
		if (left <= 0) return { state: 'expired', text: `Autopilot expired at ${formatHourMinute(view.endsAt)}`, canExtend: false, canTurnOnAgain: view.enabled };
		const lastHour = left <= LAST_HOUR_MS;
		return { state: lastHour ? 'last-hour' : 'on', text: `Autopilot on · ${formatTimeLeft(left)} left`, canExtend: view.enabled, canTurnOnAgain: false };
	}
	if (view.on) return { state: 'on', text: 'Autopilot on', canExtend: false, canTurnOnAgain: false };
	if (view.cause === 'expired') return { state: 'expired', text: `Autopilot expired at ${formatHourMinute(view.endedAt)}`, canExtend: false, canTurnOnAgain: view.enabled };
	if (view.cause === 'plan-done') return { state: 'plan-done', text: 'Autopilot is off: the plan it was turned on for is done', canExtend: false, canTurnOnAgain: view.enabled };
	return idle;
}

/** The toggle's label next to an expired or plan-done notice: the switch is off, and turning it on goes through the confirm step. */
export const AUTOPILOT_TURN_ON_AGAIN = 'Turn on again';

/** How many takes the banner's list shows before its "Show all". */
export const TAKES_FOLDED = 5;

/** One line of the banner's "What it took": every field is text the page renders as text. */
export interface TakeRow {
	key: string;
	/** The short kind tag: Merge, Review, Design, Cap, Verify, Ticket... */
	kind: string;
	/** The card's title (a merge's without its "Merged by autopilot:" prefix), or the option when the card is gone. */
	title: string;
	/** The option it picked, for a question card; '' for a merge or review, or when the title already is the option. */
	option: string;
	/** A merge's commit, 7 digits; '' otherwise. */
	sha: string;
	time: string;
	/** The archived card's page: the project page for the project's own card, else its plan's page. */
	href: string;
	reopened: boolean;
}

const MERGED_PREFIX_RE = /^merged by autopilot:\s*/i;
const SHA_RE = /\b[0-9a-f]{40}\b|\b[0-9a-f]{64}\b/i;
const kindTag = (kind: string): string => (kind ? kind[0]!.toUpperCase() + kind.slice(1) : 'Choice');

/** A row per take, newest first, for the banner's list (specs/core/data-and-inbox.md, "Autopilot: the banner"). */
export function takeRows(view: AutopilotView | null | undefined): TakeRow[] {
	const project = view?.project ?? '';
	return [...(view?.takes ?? [])].reverse().map((take): TakeRow => {
		const merge = take.kind === 'merge';
		const sha = merge ? (SHA_RE.exec(take.option)?.[0] ?? '').slice(0, 7) : '';
		const fallback = merge ? shortShas(take.option).replace(/^merge\s+[0-9a-f]{7}\s*/i, '').trim() || '(its card is gone)' : shortShas(take.option);
		const title = take.title ? take.title.replace(MERGED_PREFIX_RE, '') : fallback;
		const option = merge || take.kind === 'review' || !take.title ? '' : shortShas(take.option);
		const card = `#review/${encodeURIComponent(take.item)}`;
		const href = take.plan && take.plan === project ? url(`/project/${encodeURIComponent(project)}${card}`) : url(`/plan/${encodeURIComponent(take.plan)}${card}`);
		return { key: `${take.plan}:${take.item}:${take.at}`, kind: kindTag(take.kind), title, option, sha, time: formatClock(take.at), href, reopened: take.reopened === true };
	});
}

/** The take of a card, or undefined. */
export const takeOf = (takes: readonly AutopilotTakeView[] | undefined, itemId: string): AutopilotTakeView | undefined => takes?.find((take) => take.item === itemId);

/**
 * How an archived card autopilot took is marked: the tag, and the option it picked (from the switch file's take, else the card's own reason).
 * null for any other card. Both are shown as text.
 */
export function takenByAutopilot(item: Pick<InboxItem, 'id' | 'outcome' | 'reason'>, takes?: readonly AutopilotTakeView[]): { tag: string; option: string; note: string } | null {
	if (item.outcome !== 'autopilot') return null;
	// The CLI archives the card with the reason `takenReason(option)`; any other reason is shown whole.
	const said = parseAutopilotReason(item.reason);
	const label = ITEM_OUTCOME_LABEL.autopilot ?? 'taken by autopilot';
	const option = shortShas(takeOf(takes, item.id)?.option || (said?.kind === 'taken' ? said.option : item.reason));
	return { tag: label, option, note: `Taken by autopilot${option ? `: option "${option}"` : ''}. Move it back to review to undo it. ${AUTOPILOT_REOPEN_TEXT}` };
}

/**
 * The plan whose end turns autopilot off again: the project's one active plan, else '' (then only the 24 hours end it). Sub plans are not listed
 * in `plans` as roots, and a draft or done plan is not active.
 */
export function activePlanId(plans: readonly Pick<ProjectPlanSummary, 'id' | 'status'>[] | undefined): string {
	const active = (plans ?? []).filter((plan) => plan.status === 'active');
	return active.length === 1 ? (active[0]?.id ?? '') : '';
}
