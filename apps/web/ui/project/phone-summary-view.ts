// The one line that stands for the project page's three left rows (Now strip, Sessions, Storage) on a phone (width 700px or less):
// "Nothing runs now · 1 session active · 73 MB". As plain decisions, no DOM; PhoneSummary.svelte draws it. Behaviour: specs/core/overview.md, "Phone".

import { plural } from '@agent-planner/core/domain/plural.ts';

export interface PhoneSummaryInput {
	/** The Now strip's heading, "Nothing runs now." or "2 tasks run now.". */
	runningText: string;
	/** The Sessions sidebar's count. */
	sessions: { listed: number; waiting: number };
	/** The Storage card's total line, "Dashboard 73 MB · 1 project", or "Measuring…" before the first answer. */
	storageTotal: string;
}

/** The running text without its closing full stop. */
function trimStop(text: string): string {
	return text.replace(/\.$/, '');
}

/** The dashboard's size alone ("73 MB") out of the Storage card's total line; '' while it is still measuring. */
export function storageSize(totalLine: string): string {
	const first = totalLine.split(' · ')[0] ?? '';
	return first.startsWith('Dashboard ') ? first.slice('Dashboard '.length) : '';
}

/** The summary line: what runs, how many sessions are active (and how many wait on you), and the data folder's size. */
export function phoneSummary(input: PhoneSummaryInput): string {
	const { listed, waiting } = input.sessions;
	const sessions = `${plural(listed, 'session')} active${waiting ? `, ${waiting} waiting on you` : ''}`;
	return [trimStop(input.runningText), sessions, storageSize(input.storageTotal)].filter(Boolean).join(' · ');
}
