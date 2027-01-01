// After /clear or /resume the registration follows the terminal: the new session id takes the roles of the one registered in its terminal, a
// registered session resumed elsewhere gets its new terminal, and nothing moves on a guess.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { MainSessionEntry, PeerEntry, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { followTerminalSwitch, markDisplaced, placeOfThisProcess, runsIn, sessionStartPlace, type TerminalPlace } from '../../src/terminal-switch.ts';

const OLD = '11111111-aaaa-bbbb-cccc-000000000001';
const NEW = '22222222-aaaa-bbbb-cccc-000000000002';
const PLAN_SESSION = '33333333-aaaa-bbbb-cccc-000000000003';
const NOW = Date.parse('2026-11-30T12:00:00.000Z');

const orca = (pane: string, terminal = `term_${pane}`): TerminalPlace => ({ terminal, pane, tmux: null, herdr: null });
const nowhere: TerminalPlace = { terminal: null, pane: null, tmux: null, herdr: null };
const entry = (sessionId: string, fields: Partial<MainSessionEntry> = {}): MainSessionEntry => ({ sessionId, terminal: null, registeredAt: '2026-11-30T09:00:00.000Z', ...fields });
const registry = (projects: Record<string, MainSessionEntry>, plans: Record<string, MainSessionEntry> = {}): SessionRegistry => ({ plans, projects, workers: [] });

test('after /clear in the registered Orca pane the new session takes the role, keeping its peers, run and repo', () => {
	const before = registry({ apd: entry(OLD, { terminal: 'term_a', pane: 'tab1:leaf1', cwd: '/repo', orcaRun: 'run_1', peers: {} }) }, { alpha: entry(PLAN_SESSION, { pane: 'tab2:leaf1' }) });
	const result = followTerminalSwitch(before, NEW, orca('tab1:leaf1', 'term_b'), NOW);
	assert.deepEqual(result?.moved, [{ owner: { kind: 'project', id: 'apd' }, from: OLD }]);
	assert.deepEqual(result?.registry.projects.apd, { sessionId: NEW, terminal: 'term_b', pane: 'tab1:leaf1', cwd: '/repo', orcaRun: 'run_1', peers: {}, registeredAt: '2026-11-30T12:00:00.000Z', tookOverFrom: OLD });
	assert.deepEqual(result?.registry.plans.alpha, before.plans.alpha, 'a session in another pane keeps its role');
});

test('nothing moves on a guess: another pane, no terminal, two sessions in the pane, a chat session, or a peer', () => {
	const here = registry({ apd: entry(OLD, { pane: 'tab1:leaf1' }) });
	assert.equal(followTerminalSwitch(here, NEW, orca('tab9:leaf9'), NOW), null);
	assert.equal(followTerminalSwitch(here, NEW, nowhere, NOW), null);
	assert.equal(followTerminalSwitch(registry({ apd: entry(OLD, { pane: 'tab1:leaf1' }) }, { alpha: entry(PLAN_SESSION, { pane: 'tab1:leaf1' }) }), NEW, orca('tab1:leaf1'), NOW), null);
	assert.equal(followTerminalSwitch(registry({ apd: entry(OLD, { engine: 'chat', hostPid: 42, pane: 'tab1:leaf1' }) }), NEW, orca('tab1:leaf1'), NOW), null);
	const peer: PeerEntry = { key: 'k1', owner: { kind: 'project', id: 'apd' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['1'], dispatchIds: [], worktree: 'current', mode: 'terminal', openedBy: OLD, openedAt: '', trace: 'tr_x', state: 'opened', sessionIds: [NEW], transcriptPaths: [] };
	const withPeer = registry({ apd: entry(OLD, { pane: 'tab1:leaf1', peers: { k1: peer } }) });
	assert.equal(followTerminalSwitch(withPeer, NEW, orca('tab1:leaf1'), NOW), null, 'a peer never becomes a main session');
});

test('a registered session resumed in a new terminal gets it, and an entry still naming that terminal loses it', () => {
	const before = registry({ apd: entry(OLD, { terminal: 'term_old', pane: 'tab1:leaf1' }) }, { alpha: entry(PLAN_SESSION, { terminal: 'term_new', pane: 'tab5:leaf1' }) });
	const result = followTerminalSwitch(before, OLD, orca('tab5:leaf1', 'term_new'), NOW);
	assert.deepEqual(result?.placed, [{ kind: 'project', id: 'apd' }]);
	assert.deepEqual(result?.moved, []);
	assert.equal(result?.registry.projects.apd?.pane, 'tab5:leaf1');
	assert.equal(result?.registry.projects.apd?.sessionId, OLD);
	assert.deepEqual(result?.registry.plans.alpha, { sessionId: PLAN_SESSION, terminal: null, registeredAt: '2026-11-30T09:00:00.000Z' });
	assert.equal(followTerminalSwitch(result?.registry ?? before, OLD, orca('tab5:leaf1', 'term_new'), NOW), null, 'already there: no change');
});

test('/resume of another conversation in the main session\'s terminal hands it the role, like /clear', () => {
	const before = registry({ apd: entry(NEW, { pane: 'tab1:leaf1', tookOverFrom: OLD }) });
	const result = followTerminalSwitch(before, OLD, orca('tab1:leaf1'), NOW);
	assert.equal(result?.registry.projects.apd?.sessionId, OLD);
	assert.equal(result?.registry.projects.apd?.tookOverFrom, NEW);
});

test('the most stable handle decides: the pane over the terminal handle; tmux and herdr panes match on their own', () => {
	assert.equal(runsIn(entry(OLD, { terminal: 'term_a', pane: 'tab1:leaf1' }), orca('tab2:leaf1', 'term_a')), false, 'same handle, another pane');
	assert.equal(runsIn(entry(OLD, { terminal: 'term_a' }), orca('tab2:leaf1', 'term_a')), true, 'no pane recorded: the handle decides');
	assert.equal(runsIn(entry(OLD, { tmux: { target: '%3', socket: '/tmp/s' } }), { ...nowhere, tmux: { target: '%3', socket: '/tmp/s' } }), true);
	assert.equal(runsIn(entry(OLD, { tmux: { target: '%3' } }), { ...nowhere, tmux: { target: '%3', socket: '/tmp/other' } }), false);
	assert.equal(runsIn(entry(OLD, { herdr: { pane: 'w1:p2' } }), { ...nowhere, herdr: { pane: 'w1:p2' } }), true);
	assert.equal(runsIn(entry(OLD), nowhere), false);
});

test('the place is read from the session\'s environment, and a malformed tmux or herdr pane is no place', () => {
	assert.deepEqual(placeOfThisProcess({ ORCA_TERMINAL_HANDLE: 'term_a', ORCA_AGENT_PANE: 'tab1:leaf1' }), { terminal: 'term_a', pane: 'tab1:leaf1', tmux: null, herdr: null });
	assert.deepEqual(placeOfThisProcess({ TMUX_PANE: '%7', TMUX: '/tmp/tmux-501/default,123,0' }).tmux, { target: '%7', socket: '/tmp/tmux-501/default' });
	assert.equal(placeOfThisProcess({ TMUX_PANE: 'bad' }).tmux, null);
	assert.deepEqual(placeOfThisProcess({ HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p2' }).herdr, { pane: 'w1:p2' });
	assert.equal(placeOfThisProcess({ HERDR_PANE_ID: 'w1:p2' }).herdr, null);
	assert.deepEqual(placeOfThisProcess({ ORCA_TERMINAL_HANDLE: '' }), nowhere);
});

test('a session that starts in a registered terminal marks every other session registered there displaced; its own and other places are unchanged', () => {
	const before = registry({ terrarium: entry(OLD, { terminal: 'term_b', pane: 'tab1:leaf1' }), elsewhere: entry(PLAN_SESSION, { pane: 'tab2:leaf1' }), chat: entry(PLAN_SESSION, { engine: 'chat', hostPid: 42, pane: 'tab1:leaf1' }) }, { mine: entry(NEW, { pane: 'tab1:leaf1' }) });
	const after = markDisplaced(before, NEW, orca('tab1:leaf1', 'term_b'), NOW);
	assert.deepEqual(after?.projects.terrarium, { ...before.projects.terrarium, displacedBy: NEW, displacedAt: '2026-11-30T12:00:00.000Z' }, 'its place is kept, the mark says who runs there now');
	assert.deepEqual(after?.projects.elsewhere, before.projects.elsewhere, 'another pane');
	assert.deepEqual(after?.projects.chat, before.projects.chat, 'a chat session runs in no terminal');
	assert.deepEqual(after?.plans.mine, before.plans.mine, 'its own registration in that terminal is unchanged');
	assert.equal(markDisplaced(after ?? before, NEW, orca('tab1:leaf1', 'term_b'), NOW), null, 'already marked: no change');
	assert.equal(markDisplaced(before, NEW, nowhere, NOW), null, 'no place: no guess');
	assert.equal(markDisplaced(registry({ apd: entry(NEW, { pane: 'tab1:leaf1' }) }), NEW, orca('tab1:leaf1'), NOW), null, 'its own session still runs there');
});

test('a registered session resumed in its own pane gets the new Orca handle and loses a displaced mark', () => {
	const before = registry({ apd: entry(OLD, { terminal: 'term_old', pane: 'tab1:leaf1', displacedBy: NEW, displacedAt: '2026-11-30T11:00:00.000Z' }) });
	const result = followTerminalSwitch(before, OLD, orca('tab1:leaf1', 'term_new'), NOW);
	assert.deepEqual(result?.placed, [{ kind: 'project', id: 'apd' }]);
	assert.deepEqual(result?.registry.projects.apd, { sessionId: OLD, terminal: 'term_new', pane: 'tab1:leaf1', registeredAt: '2026-11-30T09:00:00.000Z' });
});

test('inside tmux SessionStart records the tmux pane alone: Orca and herdr variables the tmux server inherited name another terminal', () => {
	// The 2026-12-02 case: the page's Resume started claude in tmux dashboard-project_terrarium with apd's Orca pane in its environment.
	const inherited = { ORCA_TERMINAL_HANDLE: 'term_b8b4a7d6', ORCA_AGENT_PANE: 'tab1:leaf1', HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p2', TMUX_PANE: '%3', TMUX: '/tmp/tmux-501/default,123,0' };
	const place = sessionStartPlace(inherited);
	assert.deepEqual(place, { terminal: null, pane: null, tmux: { target: '%3', socket: '/tmp/tmux-501/default' }, herdr: null });
	const before = registry({ apd: entry(OLD, { terminal: 'term_b8b4a7d6', pane: 'tab1:leaf1' }) }, { herdrPlan: entry(PLAN_SESSION, { herdr: { pane: 'w1:p2' } }) });
	assert.equal(markDisplaced(before, NEW, place, NOW), null, 'apd\'s registration in that Orca pane is not marked');
	assert.equal(followTerminalSwitch(before, NEW, place, NOW), null, 'and no role moves to the new session');
	const resumed = followTerminalSwitch(registry({ ...before.projects, terrarium: entry(NEW, { tmux: { target: 'dashboard-project_terrarium' } }) }), NEW, place, NOW);
	assert.deepEqual(resumed?.registry.projects.terrarium, { sessionId: NEW, terminal: null, tmux: { target: '%3', socket: '/tmp/tmux-501/default' }, registeredAt: '2026-11-30T09:00:00.000Z' }, 'its own registration names the tmux pane, no Orca pane');
	assert.deepEqual(resumed?.registry.projects.apd, before.projects.apd, 'apd keeps its terminal');
	assert.deepEqual(sessionStartPlace({ ORCA_TERMINAL_HANDLE: 'term_a', ORCA_AGENT_PANE: 'tab1:leaf1' }), placeOfThisProcess({ ORCA_TERMINAL_HANDLE: 'term_a', ORCA_AGENT_PANE: 'tab1:leaf1' }), 'outside tmux: unchanged');
});
