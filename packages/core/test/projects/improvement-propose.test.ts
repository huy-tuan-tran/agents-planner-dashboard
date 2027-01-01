// The rules of `improve.ts propose`, in-process: the ticket file's headings (and hostile text), the same cause, the per-repo cap and the task ids.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { CHAT_APPROVED_OUTCOME, CHAT_REJECTED_OUTCOME } from '@agent-planner/core/domain/improvement-state.ts';
import {
	MAX_WAITING_PER_REPO,
	checkCause,
	checkSource,
	checkTaskTitles,
	checkTicketText,
	holdingLines,
	improvementRows,
	nextTaskIds,
	normalizeCause,
	sameCause,
	ticketBody,
	ticketTitle,
	waitingTicketsOfRepo,
} from '@agent-planner/core/domain/improvement-propose.ts';
import { TICKET_CHAT_OUTCOMES } from '@agent-planner/core/storage/pending-store.ts';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';
import type { LocatedItem } from '@agent-planner/core/types/review-items.ts';

const CAP = 128 * 1024;
const GOOD = '## What\n\nChange the hook.\n\n## Why\n\nIt repeated.\n\n## How\n\n1. Edit it.\n';
const refusal = (text: string): string => {
	const checked = checkTicketText(text, CAP);
	assert.equal(checked.ok, false, text);
	return checked.ok ? '' : checked.reason;
};

describe('the ticket file', () => {
	test('a file with What, Why and How and text under each passes, and CRLF is normalized', () => {
		assert.equal(checkTicketText(GOOD, CAP).ok, true);
		const crlf = checkTicketText(GOOD.replaceAll('\n', '\r\n'), CAP);
		assert.ok(crlf.ok && !crlf.value.includes('\r'));
	});

	test('the first missing heading is named, and a heading with no text is refused', () => {
		assert.match(refusal('## What\n\nx\n\n## How\n\ny\n'), /no "## Why" heading/);
		assert.match(refusal('## Why\n\nx\n\n## How\n\ny\n'), /no "## What" heading/);
		assert.match(refusal('## What\n\nx\n\n## Why\n\n   \n\n## How\n\ny\n'), /"## Why".*no text/);
		assert.match(refusal('## What\n\nx\n\n## Why\n\ny\n\n## How\n'), /"## How".*no text/);
	});

	test('hostile text: a heading in a code fence, a lookalike heading, a repeated heading, controls, direction overrides and size are all refused', () => {
		assert.match(refusal('## What\n\nx\n\n## Why\n\ny\n\n```\n## How\nnot a heading\n```\n'), /no "## How" heading/);
		assert.match(refusal('## What\n\nx\n\n## Why\n\ny\n\n## Howl\n\nz\n'), /no "## How" heading/);
		assert.match(refusal('### What\n\nx\n\n## Why\n\ny\n\n## How\n\nz\n'), /no "## What" heading/);
		assert.match(refusal(`${GOOD}\n## What\n\nagain\n`), /twice/);
		assert.match(refusal(`${GOOD}\u0000`), /control/);
		assert.match(refusal(`${GOOD}‮evil`), /direction-override/);
		assert.match(refusal('x'.repeat(CAP + 1)), /larger than/);
		// A sub heading belongs to the section above it.
		assert.equal(checkTicketText('## What\n\n### Detail\n\nx\n\n## Why\n\ny\n\n## How\n\nz\n', CAP).ok, true);
	});
});

describe('the flags', () => {
	test('cause, source and tasks are checked lines', () => {
		const cause = checkCause('  one   line ');
		assert.deepEqual(cause, { ok: true, value: 'one line' });
		assert.equal(checkCause('a‮b').ok, false);
		assert.equal(checkCause('x'.repeat(201)).ok, false);
		assert.equal(checkSource('alpha:v-1').ok, true);
		assert.equal(checkSource('../etc').ok, false);
		assert.equal(checkTaskTitles([]).ok, false);
		assert.equal(checkTaskTitles(['a', 'b', 'c', 'd', 'e', 'f']).ok, false);
		assert.equal(checkTaskTitles(['a', 'b']).ok, true);
		assert.equal(checkTaskTitles(['ok', '   ']).ok, false);
	});
});

const task = (id: string, cause: string, ticket: string, repo = '/repo', status: ManifestTask['status'] = 'waiting-user'): ManifestTask => ({ id, status, title: id, phase: 'Improvements', kind: 'improvement', improvement: { ticket, cause, source: 's', proposedBy: { session: 'x', trace: 'tr_zzzzzzzz9', repo } } });
const item = (status: LocatedItem['status'], outcome = ''): LocatedItem => ({ id: 't', kind: 'ticket', title: 'T', created: '2026-11-26T00:00:00Z', trace: '', session: '', from: '', follows: '', task: '', group: '', members: [], outcome, reason: '', edited: '', commits: '', worktree: '', improves: [], body: '', status });

describe('what the project holds', () => {
	const tickets: Record<string, LocatedItem> = { w1: item('pending'), a1: item('pickup'), r1: item('done', 'discarded'), x1: item('done', 'withdrawn') };
	const rows = improvementRows([task('imp-1', 'Hook   missing', 'w1'), task('imp-2', 'Rejected one', 'r1'), task('imp-3', 'Approved one', 'a1'), task('imp-4', 'Pulled', 'x1'), task('imp-5', 'Done cause', 'a1', '/repo', 'done')], (id) => tickets[id] ?? null);

	test('the same cause, case folded and whitespace collapsed, matches an open or a rejected improvement only', () => {
		assert.equal(normalizeCause('  The  HOOK '), 'the hook');
		assert.equal(sameCause('hook missing', rows)?.task, 'imp-1');
		assert.equal(sameCause('REJECTED   one', rows)?.task, 'imp-2');
		assert.equal(sameCause('approved one', rows)?.task, 'imp-3');
		assert.equal(sameCause('pulled', rows), null, 'a withdrawn one is neither open nor rejected');
		assert.equal(sameCause('done cause', rows), null, 'a done one is closed');
	});

	test('the listing shows open then rejected improvements', () => {
		const lines = holdingLines(rows);
		assert.equal(lines[0], 'Open improvements (2):');
		assert.ok(lines.includes('Rejected improvements (1):'));
	});

	test('the cap counts tickets of one repo that still wait, once each', () => {
		const many = Array.from({ length: MAX_WAITING_PER_REPO }, (_, index) => task(`imp-${index + 1}`, `c${index}`, `w${index}`));
		const waiting = improvementRows([...many, task('imp-9', 'c9', 'w0'), task('imp-10', 'other', 'w10', '/elsewhere')], () => item('pending'));
		assert.equal(waitingTicketsOfRepo('/repo', waiting).length, MAX_WAITING_PER_REPO);
		assert.equal(waitingTicketsOfRepo('/elsewhere', waiting).length, 1);
		assert.equal(waitingTicketsOfRepo('/repo', rows).length, 1, 'only the waiting one of the first fixture');
	});

	test('task ids continue above the highest imp number', () => {
		assert.deepEqual(nextTaskIds([], 2), ['imp-1', 'imp-2']);
		assert.deepEqual(nextTaskIds(['t1', 'imp-2', 'imp-7', 'imp-x'], 2), ['imp-8', 'imp-9']);
	});
});

describe('the ticket item', () => {
	test('the title shortens the cause at a word; the body adds What is new and a footer naming the tasks and how the user decides', () => {
		assert.equal(ticketTitle('short'), 'Improvement: short');
		const long = ticketTitle(`${'word '.repeat(40)}end`);
		assert.ok(long.length <= 'Improvement: '.length + 80 && long.endsWith('…'));
		const body = ticketBody({ text: GOOD.trim(), taskIds: ['imp-3', 'imp-4'], newEvidence: 'seen again in plan b', session: 's1', repo: '/repo', source: 'alpha' });
		assert.match(body, /## What is new\n\nseen again in plan b/);
		assert.match(body, /Tasks this ticket asks about: imp-3, imp-4/);
		assert.match(body, /"approve imp-3" or "reject imp-3"/);
		assert.doesNotMatch(ticketBody({ text: GOOD.trim(), taskIds: ['imp-1'], session: 's', repo: '/r', source: 'a' }), /What is new/);
	});
});

test('the store and improvement-state name the same chat outcomes', () => {
	assert.deepEqual([...TICKET_CHAT_OUTCOMES], [CHAT_APPROVED_OUTCOME, CHAT_REJECTED_OUTCOME]);
});
