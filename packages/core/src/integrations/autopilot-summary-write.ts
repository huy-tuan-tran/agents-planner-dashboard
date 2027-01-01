// Writes the end-of-autopilot summary cards (the o-1 design doc, section 6): one `review` item per plan with takes not yet listed, into that plan's
// inbox, then marks those takes `summarized` in the switch file. A review card can never be taken by autopilot. A failure throws; the turn-off reports it and still switches off, the plan-done path stops. It never touches `on`, `since`, `nonce` or `plan` of the switch file.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { buildAutopilotSummary } from '../domain/autopilot-summary.ts';
import type { HandedEntry } from '../domain/autopilot-wait.ts';
import type { TakeAftermath } from '../domain/autopilot-summary.ts';
import { appendTraceEvent, newTraceId } from '../domain/trace.ts';
import { withAutopilotLock } from '../storage/autopilot-switch.ts';
import type { AutopilotTake } from '../storage/autopilot-switch.ts';
import { readJsonFile, writeFileAtomic } from '../storage/fs-safe.ts';
import { projectDir, projectRoot } from '../storage/locations.ts';
import { createPendingStore } from '../storage/pending-store.ts';
import { PLAN_ID_RE, extraPlanDir } from '../storage/plans.ts';
import { hasUnreadSummary } from './session-summary-write.ts';

const GIT_TIMEOUT_MS = 15000;
const COMMITS_MAX = 50;
const HEAD_RE = /^[0-9a-f]{40,64}/;

export interface WriteSummariesOptions {
	dataDir: string;
	/** The dashboard's `.runtime/` folder, where `autopilot/<projectId>.json` lives. */
	stateDir: string;
	projectId: string;
	/** Only these plans; every plan with unsummarized takes when left out. */
	plans?: readonly string[];
	/** Why now: 'switch turned off' or 'plan done'. */
	reason: string;
	/** The repo the takes' HEAD is in; the project root when left out. */
	repoRoot?: string;
	/** True when the caller already holds `withAutopilotLock` for this project (the turn-off does): the writer then takes no lock of its own. */
	held?: boolean;
}

export interface SummaryWritten {
	plan: string;
	item: string;
	takes: number;
}

const switchFile = (stateDir: string, projectId: string): string => path.join(stateDir, 'autopilot', `${projectId}.json`);

function isTake(value: unknown): value is AutopilotTake {
	if (typeof value !== 'object' || value === null) return false;
	const take: Record<string, unknown> = { ...value };
	return ['item', 'plan', 'task', 'kind', 'option', 'progress', 'at'].every((field) => typeof take[field] === 'string');
}

/** The raw switch file (every field kept as it is) and its takes, or null when it is missing or not a switch file. */
function readRaw(file: string): { raw: Record<string, unknown>; takes: AutopilotTake[] } | null {
	const parsed = readJsonFile(file);
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
	const raw: Record<string, unknown> = { ...parsed };
	if (raw.v !== 1 || !Array.isArray(raw.takes)) return null;
	return { raw, takes: raw.takes.filter(isTake) };
}

/** `git log <head>..HEAD --oneline`, read only with fixed argv and no hooks; null when git cannot answer. */
function commitsSince(repoRoot: string, progress: string): string[] | null {
	const head = HEAD_RE.exec(progress)?.[0];
	if (!head) return null;
	const run = spawnSync('git', ['-C', repoRoot, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', 'log', '--oneline', '--no-color', `-n${COMMITS_MAX}`, `${head}..HEAD`], { timeout: GIT_TIMEOUT_MS, maxBuffer: 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
	if (run.status !== 0) return null;
	return run.stdout.toString('utf8').split('\n').filter(Boolean);
}

/** The live cards of a plan that autopilot handed to the user, with the rule and verdict recorded on each. */
function handedOf(planDir: string): HandedEntry[] {
	const store = createPendingStore({ root: planDir, dbPath: '', useDb: false });
	try {
		return store.scan().filter((item) => item.status === 'pending' && item.autopilotWaited).map((item) => ({ item: item.id, title: item.title, rule: item.autopilotWaitedRule ?? '', verdict: item.autopilotWaitedVerdict ?? '', ticket: item.autopilotVerdictTicket ?? '' }));
	} finally {
		store.close();
	}
}

function taskStatuses(planDir: string): Map<string, string> {
	const parsed = readJsonFile(path.join(planDir, 'plan.json'));
	const statuses = new Map<string, string>();
	if (typeof parsed !== 'object' || parsed === null || !('tasks' in parsed) || !Array.isArray(parsed.tasks)) return statuses;
	for (const task of parsed.tasks) {
		if (typeof task === 'object' && task !== null && 'id' in task && 'status' in task && typeof task.id === 'string' && typeof task.status === 'string') statuses.set(task.id, task.status);
	}
	return statuses;
}

/**
 * Writes one summary card per plan that has unsummarized takes and marks those takes `summarized`, one plan at a time (a card is marked right
 * after it is written, so a failure later never repeats an earlier card). It runs under the project's autopilot lock, the one a CLI take holds, so a take cannot race it. Returns what it wrote; a plan whose folder is gone is skipped.
 */
export function writeAutopilotSummaries({ dataDir, stateDir, projectId, plans, reason, repoRoot, held = false }: WriteSummariesOptions): SummaryWritten[] {
	const file = switchFile(stateDir, projectId);
	if (!existsSync(file)) return [];
	const written: SummaryWritten[] = [];
	const root = repoRoot ?? projectRoot();
	const write = (): void => {
		const first = readRaw(file);
		if (!first) return;
		const wanted = new Set(first.takes.filter((take) => !take.summarized && (!plans || plans.includes(take.plan))).map((take) => take.plan));
		for (const plan of wanted) {
			// A take naming something that is not a plan id (the file is writable by sessions) is left unsummarized, never a path and never a reason to skip the others.
			if (!PLAN_ID_RE.test(plan)) continue;
			// A take of the project's own items and tasks (`pending.ts --project`, `improve.ts approve`) carries the project's id: its card goes into the project's own inbox.
			const planDir = plan === projectId ? projectDir(dataDir, projectId) : extraPlanDir(dataDir, plan);
			if (!existsSync(planDir)) continue;
			const current = readRaw(file);
			if (!current) return;
			const mine = current.takes.filter((take) => take.plan === plan);
			const statuses = taskStatuses(planDir);
			const card = buildAutopilotSummary(mine, {
				plan,
				reason,
				handed: handedOf(planDir),
				followed: (take): TakeAftermath => ({ taskStatus: take.task ? (statuses.get(take.task) ?? null) : null, commits: commitsSince(root, take.progress) }),
			});
			if (!card) continue;
			// While a Session summary card is unread its "Autopilot's choices" section lists these choices: no second card, the takes are still marked listed.
			const intoSession = hasUnreadSummary(dataDir, projectId);
			let item = '';
			if (!intoSession) {
				const trace = newTraceId();
				const store = createPendingStore({ root: planDir, dbPath: '', useDb: false });
				item = store.addItem({ kind: 'review', title: card.title, body: card.body, trace });
				appendTraceEvent(planDir, { trace, plan, actor: 'daemon', session: null, action: 'item.add', target: `pending:${item}`, detail: `autopilot summary: ${reason}` });
			}
			const listed = new Set(mine.filter((take) => !take.summarized).map((take) => take.item));
			const takes = (current.raw.takes as unknown[]).map((entry) => (isTake(entry) && entry.plan === plan && listed.has(entry.item) ? { ...entry, summarized: true } : entry));
			writeFileAtomic(file, `${JSON.stringify({ ...current.raw, takes }, null, 2)}\n`);
			if (item) written.push({ plan, item, takes: listed.size });
		}
	};
	if (held) write();
	else withAutopilotLock(stateDir, projectId, write);
	return written;
}
