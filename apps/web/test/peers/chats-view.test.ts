// The Chats tab's decisions (apps/web/ui/chats/chats-view.ts): the window header's words and links, the deep links, and which window the task
// board's peer label opens.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { chatsRouteOf, countsOf, peerChatUrl, peerCountText, peerName, peerOfTaskWorker, peerStateText, taskLinks, workspaceText } from '../../ui/addons/peers/chats-view.ts';
import type { PeerSummary } from '../../ui/lib/types.ts';

const SESSION = '99999999-aaaa-bbbb-cccc-dddddddddddd';
const peer = (fields: Partial<PeerSummary> = {}): PeerSummary => ({ short: 'ab12cd34', role: 'task-peer', owner: { kind: 'plan', id: 'alpha' }, plan: 'alpha', taskPlan: 'alpha-sub', tasks: ['1-1', '1-2'], worktree: 'current', mode: 'terminal', sessions: [SESSION], state: 'working', reachable: true, lastActivityAt: null, unfinished: true, canShow: true, ...fields });

test('the header: name, state (greyed when Orca is not reachable), workspace and task links', () => {
	assert.equal(peerName(peer()), 'peer ab12cd34');
	assert.equal(peerName(peer({ role: 'plan-session' })), 'plan session ab12cd34');
	assert.equal(peerStateText(peer({ state: 'waiting' })), 'waiting on a prompt');
	assert.equal(peerStateText(peer({ state: 'done', reachable: false })), 'reported done (Orca not reachable)');
	assert.equal(workspaceText('current'), "the main session's worktree");
	assert.equal(workspaceText('alpha-1-ab12'), 'worktree alpha-1-ab12');
	assert.equal(workspaceText('current', 'fe'), 'the checkout of repo fe', 'a peer in another project repo names that repo');
	assert.deepEqual(taskLinks(peer()), [{ text: 'alpha-sub 1-1', href: '/plan/alpha-sub#task-1-1' }, { text: 'alpha-sub 1-2', href: '/plan/alpha-sub#task-1-2' }]);
	assert.deepEqual(taskLinks(peer({ role: 'plan-session', tasks: [] })), [{ text: 'plan alpha', href: '/plan/alpha' }]);
	assert.deepEqual(taskLinks(peer({ owner: { kind: 'project', id: 'apd' }, plan: 'project:apd', taskPlan: 'project:apd', tasks: ['p1'] })), [{ text: 'apd p1', href: '/project/apd#tasks/p1' }], "a project's own tasks link to its Tasks tab");
});

test('the transcript URL names the page and the session; deep links open the tab or one window', () => {
	assert.equal(peerChatUrl('alpha', SESSION, 4, 'e 1'), `/api/chat?plan=alpha&session=${SESSION}&since=4&epoch=e%201`);
	assert.equal(peerChatUrl('project:apd', SESSION, 0, ''), `/api/chat?project=apd&session=${SESSION}&since=0&epoch=`);
	assert.deepEqual(chatsRouteOf('#chats'), { peer: null });
	assert.deepEqual(chatsRouteOf('#chats/ab12cd34'), { peer: 'ab12cd34' });
	assert.equal(chatsRouteOf('#chats/<script>'), null);
	assert.equal(chatsRouteOf('#review/x'), null);
});

test('the task board\'s peer label opens the window of the peer whose session works the task', () => {
	assert.equal(peerOfTaskWorker([peer()], { agent: SESSION, agent_kind: 'peer' })?.short, 'ab12cd34');
	assert.equal(peerOfTaskWorker([peer()], { agent: SESSION, agent_kind: 'subagent' }), null);
	assert.equal(peerOfTaskWorker([peer()], { agent: '11111111-aaaa-bbbb-cccc-dddddddddddd', agent_kind: 'peer' }), null);
});

test('the count: unfinished peers, and how many wait', () => {
	const counts = countsOf([peer({ state: 'waiting' }), peer({ short: 'cd34ef56' }), peer({ short: 'ef56ab12', unfinished: false, state: 'waiting' })]);
	assert.deepEqual(counts, { open: 2, waiting: 1 });
	assert.equal(peerCountText(counts), '2 peers, 1 waiting');
	assert.equal(peerCountText({ open: 1, waiting: 0 }), '1 peer');
	assert.equal(peerCountText(undefined), '');
});
