// The cards that are live in a plan's or a project's inbox (pending/ and pickup/), read with no side effect: the pending store creates folders and
// migrates the archive, which a read-only check (plan.ts drift, the hooks) must not do. Only what the "waiting on the user" check needs of each card.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parseItem } from './pending-core.ts';

/** A live card as the waiting check sees it: its id, the task it names (`task:`, `<plan>:<task>` or `<task>`; '' when none) and the improvement tasks a ticket asks about. */
export interface LiveCard {
	id: string;
	task: string;
	improves: string[];
}

/** Every card in `<root>/pending/` and `<root>/pickup/`; a missing folder or a file that is not a card adds nothing. */
export function liveCardsOf(root: string): LiveCard[] {
	const cards: LiveCard[] = [];
	for (const folder of ['pending', 'pickup']) {
		let names: string[];
		try {
			names = readdirSync(path.join(root, folder)).filter((name) => name.endsWith('.md'));
		} catch {
			continue;
		}
		for (const name of names) {
			try {
				const item = parseItem(name.slice(0, -3), readFileSync(path.join(root, folder, name), 'utf8'));
				if (item) cards.push({ id: item.id, task: item.task ?? '', improves: item.improves ?? [] });
			} catch {
				// an unreadable file is no card
			}
		}
	}
	return cards;
}
