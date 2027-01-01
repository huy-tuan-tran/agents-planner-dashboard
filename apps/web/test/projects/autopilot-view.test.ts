// What the autopilot switch says on the project page and on a card it took (apps/web/ui/addons/autopilot/autopilot-view.ts).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { AUTOPILOT_REOPEN_TEXT, AUTOPILOT_STOP_LIST, LAST_HOUR_MS, activePlanId, autopilotBannerText, autopilotLifetimeView, autopilotToggleView, formatTimeLeft, takeRows, takenByAutopilot, TAKES_FOLDED } from '../../ui/addons/autopilot/autopilot-view.ts';
import { ITEM_OUTCOME_LABEL } from '../../ui/lib/outcome.ts';
import type { AutopilotView } from '../../ui/lib/types.ts';

const view = (patch: Partial<AutopilotView> = {}): AutopilotView => ({ enabled: true, on: false, since: '', plan: '', takeCount: 0, takes: [], ...patch });
const take = { item: 'card-1', plan: 'p', task: 't', kind: 'design', option: 'Option A', at: '2026-12-01T09:00:00.000Z' };

test('the toggle turns it on through the confirm step, or off at once; it is disabled while loading or when the switch is off', () => {
	assert.deepEqual([autopilotToggleView(view()).turnsTo, autopilotToggleView(view()).disabled], [true, false]);
	assert.deepEqual([autopilotToggleView(view({ on: true })).turnsTo, autopilotToggleView(view({ on: true })).label], [false, 'Turn autopilot off']);
	assert.equal(autopilotToggleView(undefined).disabled, true);
	assert.equal(autopilotToggleView(view({ enabled: false })).disabled, true);
	assert.match(autopilotToggleView(view({ enabled: false })).title, /DASHBOARD_AUTOPILOT=off/);
});

const NOW = Date.parse('2026-12-08T10:00:00.000Z');
const endingIn = (ms: number): string => new Date(NOW + ms).toISOString();

test('the banner shows while it is on (time left, take count) and after it ended by itself, never for a switch the user turned off', () => {
	assert.equal(autopilotBannerText(view(), NOW), null);
	assert.equal(autopilotBannerText(undefined, NOW), null);
	assert.equal(autopilotBannerText(view({ cause: 'switched-off' }), NOW), null);
	const on = view({ on: true, since: '2026-12-01T09:00:00.000Z', takeCount: 1, endsAt: endingIn(17 * 3600_000 + 12 * 60_000) });
	assert.match(autopilotBannerText(on, NOW) ?? '', /^Autopilot on · 17 h 12 m left · since .+ · 1 choice taken$/);
	assert.match(autopilotBannerText({ ...on, takeCount: 3 }, NOW) ?? '', /3 choices taken$/);
	assert.match(autopilotBannerText(view({ cause: 'expired', endedAt: endingIn(-60_000), takeCount: 2 }), NOW) ?? '', /^Autopilot expired at \d{2}:\d{2} · 2 choices taken$/);
});

test('the time left is to the minute, rounded up, in hours and minutes', () => {
	assert.equal(formatTimeLeft(17 * 3600_000 + 12 * 60_000), '17 h 12 m');
	assert.equal(formatTimeLeft(17 * 3600_000 + 11 * 60_000 + 1), '17 h 12 m');
	assert.equal(formatTimeLeft(60 * 60_000), '1 h 0 m');
	assert.equal(formatTimeLeft(59 * 60_000 + 30_000), '1 h 0 m');
	assert.equal(formatTimeLeft(42 * 60_000), '42 m');
	assert.equal(formatTimeLeft(1000), '1 m', 'never 0 m while it is on');
});

test('the lifetime view: on with the time left and Extend, amber in the last hour, expired, plan done, idle', () => {
	const on = view({ on: true, endsAt: endingIn(17 * 3600_000 + 12 * 60_000) });
	assert.deepEqual(autopilotLifetimeView(on, NOW), { state: 'on', text: 'Autopilot on · 17 h 12 m left', canExtend: true, canTurnOnAgain: false });
	const last = autopilotLifetimeView({ ...on, endsAt: endingIn(LAST_HOUR_MS) }, NOW);
	assert.deepEqual([last.state, last.text, last.canExtend], ['last-hour', 'Autopilot on · 1 h 0 m left', true]);
	assert.equal(autopilotLifetimeView({ ...on, endsAt: endingIn(LAST_HOUR_MS + 60_000) }, NOW).state, 'on', 'just over an hour is not amber');
	assert.equal(autopilotLifetimeView({ ...on, endsAt: endingIn(42 * 60_000) }, NOW).text, 'Autopilot on · 42 m left');
	const expired = autopilotLifetimeView(view({ cause: 'expired', endedAt: endingIn(-3600_000), reason: 'switched on more than 24 h ago' }), NOW);
	assert.deepEqual([expired.state, expired.canExtend, expired.canTurnOnAgain], ['expired', false, true]);
	assert.match(expired.text, /^Autopilot expired at \d{2}:\d{2}$/);
	const planDone = autopilotLifetimeView(view({ cause: 'plan-done' }), NOW);
	assert.deepEqual([planDone.state, planDone.canExtend, planDone.canTurnOnAgain], ['plan-done', false, true]);
	assert.match(planDone.text, /plan it was turned on for is done/);
	for (const idle of [view(), view({ cause: 'switched-off' }), view({ cause: 'unproven' }), undefined, null]) assert.deepEqual(autopilotLifetimeView(idle, NOW), { state: 'idle', text: '', canExtend: false, canTurnOnAgain: false });
});

test('the page clock passing endsAt reads as expired before the next snapshot, and a disabled dashboard offers neither Extend nor Turn on again', () => {
	const on = view({ on: true, endsAt: endingIn(60_000) });
	assert.equal(autopilotLifetimeView(on, NOW).state, 'last-hour');
	const after = autopilotLifetimeView(on, NOW + 60_000);
	assert.deepEqual([after.state, after.text.startsWith('Autopilot expired at'), after.canExtend], ['expired', true, false]);
	assert.equal(autopilotLifetimeView({ ...on, enabled: false }, NOW).canExtend, false);
	assert.equal(autopilotLifetimeView(view({ cause: 'expired', endedAt: endingIn(-1), enabled: false }), NOW).canTurnOnAgain, false);
});

test('an expired or plan-done switch shows the toggle off, as Turn on again; a plain off one keeps its label', () => {
	assert.equal(autopilotToggleView(view({ cause: 'expired' })).label, 'Turn on again');
	assert.equal(autopilotToggleView(view({ cause: 'plan-done' })).label, 'Turn on again');
	assert.equal(autopilotToggleView(view({ cause: 'expired' })).turnsTo, true);
	assert.equal(autopilotToggleView(view({ cause: 'switched-off' })).label, 'Turn autopilot on');
});

test('the stop list names every kind that always waits', () => {
	for (const kind of ['security', 'destructive', 'outward', 'cap', 'verify', 'ticket', 'merge', 'review']) assert.ok(AUTOPILOT_STOP_LIST.some((entry) => entry.toLowerCase().includes(kind)), kind);
});

test('a take row says what was taken: a kind tag, the card title, the option it picked, when, a link to the card; newest first; a reopened one says so', () => {
	const rows = takeRows(view({ project: 'apd', takes: [{ ...take, title: 'Which layout for the list?' }, { ...take, item: 'card-2', kind: 'naming', option: 'B', reopened: true, title: 'Name of the flag' }] }));
	assert.deepEqual(rows.map((row) => [row.kind, row.title, row.option, row.sha, row.reopened]), [['Naming', 'Name of the flag', 'B', '', true], ['Design', 'Which layout for the list?', 'Option A', '', false]]);
	assert.equal(rows[1]?.href, '/plan/p#review/card-1');
	assert.ok(rows[1]?.time && rows[1].time !== '--');
});

test('a merge take reads as what the merge brought, with a 7-digit sha, never a bare 40-char sha', () => {
	const sha = 'bd4a3832f818c19660337e8bdee9c514633fbd23';
	const merge = { ...take, item: 'm-1', plan: 'apd', kind: 'merge', option: `merge ${sha}`, title: "Merged by autopilot: the Now strip's heading drops the word 'Now' (apd-now-word)" };
	const [row] = takeRows(view({ project: 'apd', takes: [merge] }));
	assert.equal(row?.kind, 'Merge');
	assert.equal(row?.title, "the Now strip's heading drops the word 'Now' (apd-now-word)");
	assert.equal(row?.sha, 'bd4a383');
	assert.equal(row?.option, '', 'the kind tag and the sha already say it was a merge');
	assert.equal(row?.href, '/project/apd#review/m-1', "a take of the project's own card links to the project page");
	for (const value of Object.values(row ?? {})) assert.ok(!String(value).includes(sha), 'no 40-char sha anywhere');
});

test('a take whose card is gone falls back to its option, shas shortened', () => {
	const sha = 'bd4a3832f818c19660337e8bdee9c514633fbd23';
	const [gone] = takeRows(view({ takes: [{ ...take, kind: 'merge', option: `merge ${sha}` }] }));
	assert.equal(gone?.title, '(its card is gone)');
	assert.equal(gone?.sha, 'bd4a383');
	const [question] = takeRows(view({ takes: [{ ...take, kind: 'cap', option: `raise past ${sha}` }] }));
	assert.equal(question?.title, 'raise past bd4a383');
	assert.equal(question?.kind, 'Cap');
});

test('every kind gets a short tag', () => {
	const tags = ['merge', 'review', 'design', 'cap', 'verify', 'ticket', 'implementation', 'scope'].map((kind) => takeRows(view({ takes: [{ ...take, kind }] }))[0]?.kind);
	assert.deepEqual(tags, ['Merge', 'Review', 'Design', 'Cap', 'Verify', 'Ticket', 'Implementation', 'Scope']);
	assert.ok(TAKES_FOLDED >= 3 && TAKES_FOLDED <= 10);
	assert.deepEqual(takeRows(undefined), []);
});

test('a card with outcome autopilot is marked taken, with the option from its take (else the card reason), as text; any other card is not', () => {
	assert.deepEqual(takenByAutopilot({ id: 'card-1', outcome: 'autopilot', reason: 'old' }, [take])?.option, 'Option A');
	assert.equal(takenByAutopilot({ id: 'card-9', outcome: 'autopilot', reason: 'From reason' }, [take])?.option, 'From reason');
	const hostile = takenByAutopilot({ id: 'x', outcome: 'autopilot', reason: '<img src=x onerror=alert(1)>' });
	assert.equal(hostile?.option, '<img src=x onerror=alert(1)>', 'kept verbatim: the page renders it as text');
	assert.match(takenByAutopilot({ id: 'card-1', outcome: 'autopilot', reason: '' }, [take])?.note ?? '', new RegExp(AUTOPILOT_REOPEN_TEXT.slice(0, 30)));
	assert.equal(takenByAutopilot({ id: 'card-1', outcome: 'resolved', reason: '' }, [take]), null);
});

test('the plan named at turn-on is the project\'s one active plan, else none', () => {
	assert.equal(activePlanId([{ id: 'a', status: 'active' }, { id: 'b', status: 'done' }]), 'a');
	assert.equal(activePlanId([{ id: 'a', status: 'active' }, { id: 'b', status: 'active' }]), '');
	assert.equal(activePlanId([{ id: 'a', status: 'draft' }]), '');
	assert.equal(activePlanId(undefined), '');
});

test('a plan page reads the same banner from its payload, and a plan in no project (null) shows none', () => {
	const planPayload = { autopilot: view({ on: true, since: '2026-12-01T09:00:00.000Z', takeCount: 2, endsAt: endingIn(3600_000 * 5) }) };
	assert.match(autopilotBannerText(planPayload.autopilot, NOW) ?? '', /2 choices taken$/);
	assert.equal(autopilotBannerText(null, NOW), null);
});

test('the tag is the outcome label, and the card reason the CLI writes is not repeated in it', () => {
	assert.equal(ITEM_OUTCOME_LABEL.autopilot, 'taken by autopilot');
	const taken = takenByAutopilot({ id: 'card-9', outcome: 'autopilot', reason: 'taken by autopilot: Use verbNoun' });
	assert.equal(taken?.tag, 'taken by autopilot');
	assert.equal(taken?.option, 'Use verbNoun');
	assert.equal(`${taken?.tag}: ${taken?.option}`.match(/taken by autopilot/g)?.length, 1);
});

test('the on banner has an animated RGB ring that stops under reduced motion', async () => {
	const css = await Bun.file(new URL('../../public/style.css', import.meta.url)).text();
	assert.match(css, /\.attention-banner\[data-autopilot='on'\][^}]*animation: autopilot-spin/);
	assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\.attention-banner\[data-autopilot='on'\] \{ animation: none; \}/);
});
