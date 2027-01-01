// Every route the server answers, in the order router.ts tries them. Each entry names its guard and its owner: `core`, or the add-on it
// belongs to (wishlist W8), so a later phase can leave an add-on's routes out. The checks before the table (the Host header, the dashboard
// prefix, the network view's refusal, the 405 and the read guards) and the static fallback stay in router.ts.

import { handleImageUpload } from './routes/comment-images.ts';
import { resolveCommentImage } from './comment-images.ts';
import { PLAN_PAGE, PLANS_PAGE, sendJson, sendText, staticBody } from './http.ts';
import { handleCommentEdit, handleCommentPost } from './routes/comments.ts';
import { handleChatCommands } from './routes/chat-commands.ts';
import { chatPayload, handleChatImageUpload, handleChatKey, handleChatScreen, handleChatSend, handleDirectNote, handlePickupNudge } from './routes/terminal.ts';
import { archiveReply } from './routes/archive.ts';
import { handleDataPrune } from './routes/data.ts';
import { handoffStatusReply } from './routes/handoff-status.ts';
import { taskTrailReply } from './routes/task-trail.ts';
import { handleClickProof, handleCompleteSession, handlePendingMove } from './routes/pending.ts';
import { handleHandoffStart } from './routes/handoff.ts';
import { handleBrainstormAdd, handleBrainstormDelete, handleBrainstormReady, handleBrainstormMove, handleBrainstormTransform } from './routes/brainstorm.ts';
import { handleChatAgent } from './routes/chat-agent.ts';
import { autopilotReply, handleAutopilot, handleAutopilotExtend, handleAskControl, handleAskMain, handleAskRead, handleAskAnswer, handleAskChat, handleAskSave, handleAskStart, handleChatAttach, handleChatClear, handleChatControl, handleChatConversations, handleChatImage, handleChatPrompt, handleChatResumeConversation, handleChatStart, handleChatVisualFrame, handleLibraryItem, handleLibraryList, handleLibrarySearch, handlePeerShow, peerChatPayload } from './addons/installed.ts';
import { CODE_DIFF_ROUTES } from './code-diff/routes.ts';
import { handleVerifyChoice } from './routes/verify-choice.ts';
import { handlePlanDelete, handlePlanStatus, handleSessionControl, planDeletePreview } from './routes/plans.ts';
import { handleProjectManage } from './routes/project-manage.ts';
import { handleProjectSetup, projectsFound } from './routes/project-setup.ts';
import { planFromRequest } from './plans.ts';
import { dashboardsReply } from './dashboards.ts';
import { storageReply } from './storage-usage.ts';
import type { ServerMode } from './dashboard-path.ts';
import type { DashboardRegistry } from './registry.ts';
import { MAX_SSE_CLIENTS } from './config.ts';
import { composePayload, composeProjectPayload, globalDocSummaries, planSummaries, projectSummaries } from './payload.ts';
import { pageFromQuery, pageFromSegment, projectFromRequest } from './page-ref.ts';
import { docsRuntimeOf } from './shared-view.ts';
import { PLAN_ID_RE } from '@agent-planner/core/storage/plans.ts';
import { PROJECT_ID_RE } from '@agent-planner/core/storage/projects.ts';
import { addonStatesOf, cachedAddonRead, isAddonOnCached } from '@agent-planner/core/domain/addon-switch.ts';
import { resolveAsset, resolveAttachment } from '@agent-planner/core/storage/attachments.ts';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DashboardContext } from './context.ts';
import type { Listener, NetworkStatus } from './listener.ts';
import { withoutCardIds } from './state.ts';
import type { SseClient } from './types.ts';

/** The feature a route belongs to: `core`, or an add-on by the W8 proposal's inventory (each an id of packages/core/src/domain/addons.ts). */
export type RouteOwner = 'core' | 'autopilot' | 'chat-engine' | 'chat-visuals' | 'library' | 'network-view' | 'peers';

/** A POST to one dashboard. */
export interface WriteCall {
	registry: DashboardRegistry;
	mode: ServerMode;
	ctx: DashboardContext;
	req: IncomingMessage;
	res: ServerResponse;
	listener: Listener;
}

/** A GET or HEAD to one dashboard, past the read guards. `params` holds a `pattern` route's captures. */
export interface ReadCall extends WriteCall {
	url: URL;
	base: string;
	params: RegExpExecArray | null;
}

/** An unprefixed GET or HEAD on the machine server. */
export interface MachineCall {
	registry: DashboardRegistry;
	req: IncomingMessage;
	res: ServerResponse;
	listener: Listener;
}

/**
 * A POST matches `req.url` as sent (`exact`, or `prefix` for the two uploads, whose prefix ends in `?`).
 * A read matches the decoded URL's pathname: `exact` (with `query`, only when that search parameter is present), `prefix`, or `pattern`.
 * `guard` names what checks a request before its route acts. `json-body` and `image-body` are http.ts's guardedJsonBody and guardedImageBody
 * (same Origin, the x-dashboard header, the content type, a bounded body), run first by the handler; `read` is the router's check of every GET
 * and HEAD (no foreign Origin, an origin-form target whose path decodes) before the table's reads are tried.
 */
export type WriteRoute = { method: 'POST'; match: 'exact' | 'prefix'; path: string; guard: 'json-body' | 'image-body'; owner: RouteOwner; handle: (call: WriteCall) => Promise<void> };
export type ReadRoute = { method: 'GET'; path: string; guard: 'read'; owner: RouteOwner; handle: (call: ReadCall) => Promise<void> | void } & ({ match: 'exact'; query?: string } | { match: 'prefix' } | { match: 'pattern'; pattern: RegExp });
export type DashboardRoute = WriteRoute | ReadRoute;
export type MachineRoute = { method: 'GET'; match: 'exact'; path: string; guard: 'read'; owner: RouteOwner; handle: (call: MachineCall) => void };

/** One dashboard's routes: every POST first, then every read. */
export const DASHBOARD_ROUTES: readonly DashboardRoute[] = [
	{ method: 'POST', match: 'exact', path: '/api/comments/direct', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleDirectNote(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/comments', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleCommentPost(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/comments/edit', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleCommentEdit(ctx, req, res) },
	{ method: 'POST', match: 'prefix', path: '/api/comment-images?', guard: 'image-body', owner: 'core', handle: ({ ctx, req, res }) => handleImageUpload(ctx, req, res, new URL(req.url ?? '', `http://${req.headers.host}`)) },
	{ method: 'POST', match: 'exact', path: '/api/pickup/nudge', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handlePickupNudge(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/chat/send', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleChatSend(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/chat/key', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleChatKey(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/chat/prompt', guard: 'json-body', owner: 'chat-engine', handle: ({ ctx, req, res }) => handleChatPrompt(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/chat/start', guard: 'json-body', owner: 'chat-engine', handle: ({ ctx, req, res }) => handleChatStart(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/chat/control', guard: 'json-body', owner: 'chat-engine', handle: ({ ctx, req, res }) => handleChatControl(ctx, req, res) },
	{ method: 'POST', match: 'prefix', path: '/api/chat/image?', guard: 'image-body', owner: 'core', handle: ({ ctx, req, res }) => handleChatImageUpload(ctx, req, res, new URL(req.url ?? '', `http://${req.headers.host}`)) },
	{ method: 'POST', match: 'prefix', path: '/api/chat/attach?', guard: 'image-body', owner: 'chat-engine', handle: ({ ctx, req, res }) => handleChatAttach(ctx, req, res, new URL(req.url ?? '', `http://${req.headers.host}`)) },
	// A running chat session's /clear and the pick of its /resume list (routes/chat-host.ts): the user's own send or click.
	{ method: 'POST', match: 'exact', path: '/api/chat/clear', guard: 'json-body', owner: 'chat-engine', handle: ({ ctx, req, res }) => handleChatClear(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/chat/resume-conversation', guard: 'json-body', owner: 'chat-engine', handle: ({ ctx, req, res }) => handleChatResumeConversation(ctx, req, res) },
	// The project's Brainstorm session (routes/ask.ts): the user's Start, question and Stop; read only, never a main session, refused on the network view.
	{ method: 'POST', match: 'exact', path: '/api/ask/start', guard: 'json-body', owner: 'chat-engine', handle: ({ ctx, req, res }) => handleAskStart(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/ask/answer', guard: 'json-body', owner: 'chat-engine', handle: ({ ctx, req, res }) => handleAskAnswer(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/ask/chat', guard: 'json-body', owner: 'chat-engine', handle: ({ ctx, req, res }) => handleAskChat(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/ask/save', guard: 'json-body', owner: 'chat-engine', handle: ({ ctx, req, res }) => handleAskSave(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/ask/control', guard: 'json-body', owner: 'chat-engine', handle: ({ ctx, req, res }) => handleAskControl(ctx, req, res) },
	// The project's registered main session drives its Brainstorm session (apps/cli/brainstorm.ts): loopback only, never the user's words.
	{ method: 'POST', match: 'exact', path: '/api/ask/main', guard: 'json-body', owner: 'chat-engine', handle: ({ ctx, req, res }) => handleAskMain(ctx, req, res) },
	// Show in Orca: switches Orca to a peer session's terminal, on the user's click (addons/peers/routes.ts).
	{ method: 'POST', match: 'exact', path: '/api/peers/show', guard: 'json-body', owner: 'peers', handle: ({ ctx, req, res }) => handlePeerShow(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/pending/move', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res, listener }) => handlePendingMove(ctx, req, res, listener) },
	{ method: 'POST', match: 'exact', path: '/api/handoff/start', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleHandoffStart(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/pending/click-proof', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleClickProof(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/pending/complete-session', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleCompleteSession(ctx, req, res) },
	// The user's Prune on the project page (routes/data.ts): deletes history older than N months after a preview; loopback only, no message to any session.
	{ method: 'POST', match: 'exact', path: '/api/data/prune', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleDataPrune(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/brainstorm/add', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleBrainstormAdd(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/brainstorm/move', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleBrainstormMove(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/brainstorm/transform', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleBrainstormTransform(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/brainstorm/delete', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleBrainstormDelete(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/brainstorm/ready', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleBrainstormReady(ctx, req, res) },
	// The user's autopilot switch for a project (addons/autopilot/routes.ts): writes the switch file and a trace event, sends nothing to a terminal.
	{ method: 'POST', match: 'exact', path: '/api/autopilot', guard: 'json-body', owner: 'autopilot', handle: ({ ctx, req, res }) => handleAutopilot(ctx, req, res) },
	// The user's Extend click (addons/autopilot/routes.ts): 24 h again from now; the same guard and writes as the switch-on click.
	{ method: 'POST', match: 'exact', path: '/api/autopilot/extend', guard: 'json-body', owner: 'autopilot', handle: ({ ctx, req, res }) => handleAutopilotExtend(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/plans/status', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handlePlanStatus(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/plans/verify-choice', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleVerifyChoice(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/plans/delete', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handlePlanDelete(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/projects/setup', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleProjectSetup(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/projects/manage', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleProjectManage(ctx, req, res) },
	{ method: 'POST', match: 'exact', path: '/api/session/start', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleSessionControl(ctx, req, res, 'start') },
	{ method: 'POST', match: 'exact', path: '/api/session/stop', guard: 'json-body', owner: 'core', handle: ({ ctx, req, res }) => handleSessionControl(ctx, req, res, 'stop') },

	// Page map: / is the list of plans, /plan/<id> is one plan. The old /?plan=<id> and /index.html redirect.
	{ method: 'GET', match: 'exact', path: '/', query: 'plan', guard: 'read', owner: 'core', handle: ({ res, url, base }) => {
		const id = url.searchParams.get('plan') ?? '';
		res.writeHead(302, { location: PLAN_ID_RE.test(id) ? `${base}/plan/${id}${url.hash}` : `${base}/` });
		res.end();
	} },
	{ method: 'GET', match: 'exact', path: '/index.html', guard: 'read', owner: 'core', handle: ({ res, base }) => {
		res.writeHead(302, { location: `${base}/` });
		res.end();
	} },
	{ method: 'GET', match: 'pattern', path: '/plan/<id>', pattern: /^\/plan\/([^/]+)\/?$/, guard: 'read', owner: 'core', handle: async ({ req, res, params }) => {
		if (!PLAN_ID_RE.test(params?.[1] ?? '')) return sendText(res, 404, 'Not found');
		const body = await staticBody(PLAN_PAGE);
		res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
		res.end(req.method === 'HEAD' ? undefined : body);
	} },
	// /project/<id> is one project: the plans shell, whose app picks the project page by the path (as the library's /library). The id is only pattern-checked
	// here; the page asks GET /api/project, which answers 404 for a project the server does not know.
	{ method: 'GET', match: 'pattern', path: '/project/<id>', pattern: /^\/project\/([^/]+)\/?$/, guard: 'read', owner: 'core', handle: async ({ req, res, params }) => {
		if (!PROJECT_ID_RE.test(params?.[1] ?? '')) return sendText(res, 404, 'Not found');
		const body = await staticBody(PLANS_PAGE);
		res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
		res.end(req.method === 'HEAD' ? undefined : body);
	} },
	// Plan-less liveness check for the daemon and the setup guide (there is no default plan, so /api/state cannot answer it).
	// `id` tells this repo's server from another repo's on the same port (dashboardId: a hash of the data folder's real path, no path itself).
	{ method: 'GET', match: 'exact', path: '/api/health', guard: 'read', owner: 'core', handle: ({ ctx, res }) => sendJson(res, 200, { ok: true, id: ctx.id }) },
	// Which add-ons are on for this dashboard (its addons.json, each add-on's default for the rest), read only: specs/addons/README.md, "The switch".
	{ method: 'GET', match: 'exact', path: '/api/addons', guard: 'read', owner: 'core', handle: ({ ctx, res }) => sendJson(res, 200, { addons: addonStatesOf(cachedAddonRead(ctx.dataDir)).addons.map(({ name, title, on }) => ({ name, title, on })) }) },
	{ method: 'GET', match: 'exact', path: '/api/network-view', guard: 'read', owner: 'network-view', handle: ({ res, listener }) => sendJson(res, 200, networkViewReply(listener)) },
	// Every other dashboard this machine server serves, read from its folder on the request (apps/server/src/dashboards.ts); none in single mode.
	{ method: 'GET', match: 'exact', path: '/api/dashboards', guard: 'read', owner: 'core', handle: ({ registry, mode, ctx, res }) => sendJson(res, 200, dashboardsReply(ctx.name, mode === 'machine' ? loadedNames(registry) : null)) },
	// Storage use of the data folder, each project and its repos: the cached measurement at once, a walk in the background (?refresh=1 asks for a new one); no path in the reply.
	{ method: 'GET', match: 'exact', path: '/api/storage', guard: 'read', owner: 'core', handle: ({ ctx, res, url, mode }) => sendJson(res, 200, storageReply(ctx, { refresh: url.searchParams.get('refresh') === '1', withOthers: mode === 'machine' })) },
	// The repos the project form may name (by name, never a path) and where they were looked for (plan j-one-port, j-17).
	{ method: 'GET', match: 'exact', path: '/api/projects/found', guard: 'read', owner: 'core', handle: ({ ctx, res }) => sendJson(res, 200, projectsFound(ctx)) },
	{ method: 'GET', match: 'exact', path: '/api/plans', guard: 'read', owner: 'core', handle: ({ ctx, res }) => sendJson(res, 200, { plans: planSummaries(ctx), projects: projectSummaries(ctx), globalDocs: globalDocSummaries(ctx) }) },
	// The projects, read only: a summary each (GET /api/projects), and one project's snapshot by its pattern-checked id (GET /api/project?id=).
	{ method: 'GET', match: 'exact', path: '/api/projects', guard: 'read', owner: 'core', handle: ({ ctx, res }) => sendJson(res, 200, { projects: projectSummaries(ctx) }) },
	{ method: 'GET', match: 'exact', path: '/api/project', guard: 'read', owner: 'core', handle: ({ ctx, res, url }) => {
		const project = projectFromRequest(ctx, url.searchParams.get('id'));
		if (!project) return sendText(res, 404, 'Unknown project');
		return sendJson(res, 200, composeProjectPayload(project));
	} },
	{ method: 'GET', match: 'exact', path: '/api/autopilot', guard: 'read', owner: 'autopilot', handle: ({ ctx, res, url }) => {
		const reply = autopilotReply(ctx, url.searchParams.get('project'));
		return sendJson(res, reply.status, reply.body);
	} },
	// The Archived list a page at a time, with a text search over the archive index (routes/archive.ts): read only, a page and an item id or a text.
	{ method: 'GET', match: 'exact', path: '/api/archive', guard: 'read', owner: 'core', handle: ({ ctx, res, url }) => {
		const reply = archiveReply(ctx, url.searchParams);
		return sendJson(res, reply.status, reply.body);
	} },
	// Refresh and handoff: what the page's button and confirm need (routes/handoff-status.ts), read only.
	{ method: 'GET', match: 'exact', path: '/api/handoff', guard: 'read', owner: 'core', handle: async ({ ctx, res, url }) => {
		const reply = await handoffStatusReply(ctx, url.searchParams);
		return sendJson(res, reply.status, reply.body);
	} },
	// One task's autopilot trail (routes/task-trail.ts): read only, a page and a task id.
	{ method: 'GET', match: 'exact', path: '/api/task-trail', guard: 'read', owner: 'autopilot', handle: async ({ ctx, res, url }) => {
		const reply = await taskTrailReply(ctx, url.searchParams);
		return sendJson(res, reply.status, reply.body);
	} },
	{ method: 'GET', match: 'exact', path: '/api/plans/footprint', guard: 'read', owner: 'core', handle: ({ ctx, res, url }) => {
		const plan = planFromRequest(ctx, url.searchParams.get('plan'));
		if (!plan) return sendText(res, 404, 'Unknown plan');
		return sendJson(res, 200, planDeletePreview(plan));
	} },
	// /events?plan=<id> streams a plan page's snapshots (`data:`), /events?project=<id> a project page's (`event: project`).
	{ method: 'GET', match: 'exact', path: '/events', guard: 'read', owner: 'core', handle: ({ ctx, req, res, url, listener }) => {
		const plan = pageFromQuery(ctx, url.searchParams);
		if (!plan) return sendText(res, 404, url.searchParams.has('project') ? 'Unknown project' : 'Unknown plan');
		if (ctx.sseClients.size >= MAX_SSE_CLIENTS) {
			res.writeHead(503, { 'content-type': 'text/plain', 'retry-after': '5' });
			res.end('Too many event streams');
			return;
		}
		res.writeHead(200, {
			'content-type': 'text/event-stream',
			'cache-control': 'no-cache',
			connection: 'keep-alive',
		});
		const client: SseClient = Object.assign(res, { planId: plan.id, readOnly: isReadOnly(listener) });
		client.write(plan.project ? `event: project\ndata: ${JSON.stringify(composeProjectPayload(plan))}\n\n` : `data: ${JSON.stringify(composePayload(plan))}\n\n`);
		ctx.sseClients.add(client);
		req.on('close', () => ctx.sseClients.delete(client));
	} },
	{ method: 'GET', match: 'exact', path: '/favicon.ico', guard: 'read', owner: 'core', handle: ({ res }) => {
		res.writeHead(204);
		res.end();
	} },
	{ method: 'GET', match: 'exact', path: '/api/state', guard: 'read', owner: 'core', handle: ({ ctx, res, url }) => {
		const plan = planFromRequest(ctx, url.searchParams.get('plan'));
		if (!plan) return sendText(res, 404, 'Unknown plan');
		return sendJson(res, 200, composePayload(plan));
	} },
	// GET /api/attachments/<plan | project:<id>>/<item id>/<file name>: one image, found only by those three
	// pattern-checked names (see packages/core/src/storage/attachments.ts); read-only, same security headers.
	{ method: 'GET', match: 'prefix', path: '/api/attachments/', guard: 'read', owner: 'core', handle: async ({ ctx, req, res, url }) => {
		const [planId, itemId, fileName, ...extra] = url.pathname.slice('/api/attachments/'.length).split('/').map((part) => decodeURIComponent(part));
		const plan = pageFromSegment(ctx, planId);
		if (!plan || extra.length > 0) return sendText(res, 404, 'Not found');
		const found = resolveAttachment(plan.attachRoot, itemId, fileName);
		if ('error' in found) return sendText(res, found.status, found.error);
		res.writeHead(200, { 'content-type': found.type, 'content-length': found.size, 'cache-control': 'private, max-age=30' });
		res.end(req.method === 'HEAD' ? undefined : await readFile(found.file));
	} },
	// GET /api/comment-images/<plan | project:<id>>/<comment id>/<file>: a screenshot attached to a comment (generated names only).
	{ method: 'GET', match: 'prefix', path: '/api/comment-images/', guard: 'read', owner: 'core', handle: async ({ ctx, req, res, url }) => {
		const [planId, commentId, fileName, ...extra] = url.pathname.slice('/api/comment-images/'.length).split('/').map((part) => decodeURIComponent(part));
		const plan = pageFromSegment(ctx, planId);
		if (!plan || extra.length > 0) return sendText(res, 404, 'Not found');
		const found = resolveCommentImage(plan.commentImagesDir, commentId, fileName);
		if ('error' in found) return sendText(res, found.status, found.error);
		res.writeHead(200, { 'content-type': found.type, 'content-length': found.size, 'cache-control': 'private, max-age=30' });
		res.end(req.method === 'HEAD' ? undefined : await readFile(found.file));
	} },
	// GET /api/assets/<plan | project:<id>>/<doc|global>/<stem>/<file name>: an image a doc shows. Same rules as
	// attachments: four pattern-checked names, a regular file under the size cap inside the fixed folder, read-only. A plan in a project keeps its
	// doc images in the project's folder: `doc` on such a plan reads there, never in the plan's own docs/.
	{ method: 'GET', match: 'prefix', path: '/api/assets/', guard: 'read', owner: 'core', handle: async ({ ctx, req, res, url }) => {
		const [planId, kind, stem, fileName, ...extra] = url.pathname.slice('/api/assets/'.length).split('/').map((part) => decodeURIComponent(part));
		const plan = pageFromSegment(ctx, planId);
		if (!plan || extra.length > 0) return sendText(res, 404, 'Not found');
		// A plan whose project this server holds no runtime for yet has no doc folder to serve from (docsRuntimeOf): only global images.
		const docsHome = docsRuntimeOf(plan);
		const found = resolveAsset({ doc: docsHome ? docsHome.assetRoots.doc : '', global: plan.assetRoots.global }, kind, stem, fileName);
		if ('error' in found) return sendText(res, found.status, found.error);
		res.writeHead(200, { 'content-type': found.type, 'content-length': found.size, 'cache-control': 'private, max-age=30' });
		res.end(req.method === 'HEAD' ? undefined : await readFile(found.file));
	} },
	// GET /api/chat-images/<plan>/<file>: an image a chat reply shows with a `::visual` line, from the root plan's chat-visuals/ folder.
	{ method: 'GET', match: 'prefix', path: '/api/chat-images/', guard: 'read', owner: 'chat-visuals', handle: ({ ctx, req, res, url }) => handleChatImage(ctx, req, res, url) },
	// GET /chat-visual/<plan>/<file.html> and /chat-visual/mermaid: the pages of the chat's scripted frames, with their own CSP.
	{ method: 'GET', match: 'prefix', path: '/chat-visual/', guard: 'read', owner: 'chat-visuals', handle: ({ ctx, req, res, url }) => handleChatVisualFrame(ctx, req, res, url) },
	// GET /api/chat?plan=<id> (the session that handles the plan) or ?project=<id> (the project's main session); with &session=<id>, a peer's.
	{ method: 'GET', match: 'exact', path: '/api/chat', guard: 'read', owner: 'core', handle: ({ ctx, res, url, listener }) => {
		const plan = pageFromQuery(ctx, url.searchParams);
		if (!plan) return sendText(res, 404, url.searchParams.has('project') ? 'Unknown project' : 'Unknown plan');
		const since = Number(url.searchParams.get('since'));
		const read = { since: Number.isInteger(since) && since > 0 ? since : 0, epoch: String(url.searchParams.get('epoch') ?? '') };
		// &session=<id>: a linked peer session of a peer this page shows, read only; any other id is refused.
		if (url.searchParams.has('session')) {
			const peerChat = peerChatPayload(plan, String(url.searchParams.get('session')), read);
			return peerChat ? sendJson(res, 200, peerChat) : sendText(res, 404, 'No peer session of this page has that id');
		}
		const chat = chatPayload(plan, read);
		return sendJson(res, 200, isReadOnly(listener) ? { ...chat, prompts: withoutCardIds(chat.prompts) } : chat);
	} },
	// The git viewer's, core routes: the code a review item links to, one commit and what the page's chat changed (code-diff/routes.ts).
	...CODE_DIFF_ROUTES,
	// One subagent of the chat session, from its own transcript file (GET /api/chat-agent?plan|project=<id>&tool=<id>[&agent=<id>][&session=<peer>]): read only.
	{ method: 'GET', match: 'exact', path: '/api/chat-agent', guard: 'read', owner: 'core', handle: ({ ctx, res, url }) => handleChatAgent(ctx, res, url) },
	// The project's Brainstorm session, its status and rows (GET /api/ask?project=<id>[&since=<rev>&epoch=<epoch>]): read only, refused on the network view.
	{ method: 'GET', match: 'exact', path: '/api/ask', guard: 'read', owner: 'chat-engine', handle: ({ ctx, res, url }) => handleAskRead(ctx, res, url) },
	// What a `/` offers a terminal main session (GET /api/chat/commands?plan|project=<id>): skills, commands, plugins and the built-in list, read only.
	{ method: 'GET', match: 'exact', path: '/api/chat/commands', guard: 'read', owner: 'core', handle: ({ ctx, res, url }) => handleChatCommands(ctx, res, url) },
	// The earlier conversations a chat session's /resume offers (GET /api/chat/conversations?plan|project=<id>): its repo folder's transcripts, read only.
	{ method: 'GET', match: 'exact', path: '/api/chat/conversations', guard: 'read', owner: 'chat-engine', handle: ({ ctx, res, url }) => handleChatConversations(ctx, res, url) },
	{ method: 'GET', match: 'exact', path: '/api/chat/screen', guard: 'read', owner: 'core', handle: ({ ctx, req, res, url }) => handleChatScreen(ctx, req, res, url) },
	// The context library, read only: the index opened read-only, an embedder used only when one already runs (addons/library/routes.ts).
	// /library is its page: the plans shell again (two shells only), whose app picks the page by the path.
	{ method: 'GET', match: 'exact', path: '/library', guard: 'read', owner: 'library', handle: async ({ req, res }) => {
		const body = await staticBody(PLANS_PAGE);
		res.writeHead(200, { 'content-type': PLANS_PAGE.type, 'cache-control': 'no-cache' });
		res.end(req.method === 'HEAD' ? undefined : body);
	} },
	{ method: 'GET', match: 'exact', path: '/api/library', guard: 'read', owner: 'library', handle: ({ ctx, res }) => handleLibraryList(ctx, res) },
	{ method: 'GET', match: 'exact', path: '/api/library/item', guard: 'read', owner: 'library', handle: ({ ctx, res, url }) => handleLibraryItem(ctx, res, url) },
	{ method: 'GET', match: 'exact', path: '/api/library/search', guard: 'read', owner: 'library', handle: ({ ctx, res, url }) => handleLibrarySearch(ctx, res, url) },
];

/**
 * The machine server's own unprefixed routes, reads only (everything a dashboard has is under /d/<name>/); the shared static files and the
 * home page come after them (router.ts).
 */
export const MACHINE_ROUTES: readonly MachineRoute[] = [
	// The machine server's own liveness: no id (each dashboard answers its own at /d/<name>/api/health), `machine` so a probe tells it from a
	// server of one data folder.
	{ method: 'GET', match: 'exact', path: '/api/health', guard: 'read', owner: 'core', handle: ({ res }) => sendJson(res, 200, { ok: true, machine: true }) },
	{ method: 'GET', match: 'exact', path: '/api/network-view', guard: 'read', owner: 'network-view', handle: ({ res, listener }) => sendJson(res, 200, networkViewReply(listener)) },
	// The all-dashboards home: every listed dashboard (the page draws no dashboard's own lists there).
	{ method: 'GET', match: 'exact', path: '/api/dashboards', guard: 'read', owner: 'core', handle: ({ registry, res }) => sendJson(res, 200, dashboardsReply(null, loadedNames(registry))) },
	{ method: 'GET', match: 'exact', path: '/api/plans', guard: 'read', owner: 'core', handle: ({ res }) => sendJson(res, 200, { plans: [], projects: [], globalDocs: [] }) },
	{ method: 'GET', match: 'exact', path: '/api/library', guard: 'read', owner: 'library', handle: ({ res }) => sendJson(res, 200, { library: false, notice: 'Each dashboard keeps its own library: open one from its section' }) },
	{ method: 'GET', match: 'exact', path: '/favicon.ico', guard: 'read', owner: 'core', handle: ({ res }) => {
		res.writeHead(204);
		res.end();
	} },
];

/** Whether a route is served: a core route always, an add-on's only while the add-on is on (specs/addons/README.md, "The server's and the CLI's
 * gateways"). Off, its URL falls to the router's plain 404 whatever the method (offAddonRouteAt). */
const routeOn = (entry: { owner: RouteOwner }, dataDir?: string): boolean => entry.owner === 'core' || isAddonOnCached(entry.owner, dataDir);

/** The POST route `target` (the request's raw `req.url`) names, if any. */
export const writeRouteFor = (routes: readonly DashboardRoute[], target: string | undefined, dataDir?: string): WriteRoute | undefined =>
	routes.find((entry): entry is WriteRoute => entry.method === 'POST' && routeOn(entry, dataDir) && writeMatches(entry, target));

/** The machine server's own route at `pathname`, if any. */
export const machineRouteFor = (routes: readonly MachineRoute[], pathname: string): MachineRoute | undefined => routes.find((entry) => entry.path === pathname && routeOn(entry));

const writeMatches = (entry: WriteRoute, target: string | undefined): boolean => (entry.match === 'exact' ? target === entry.path : target?.startsWith(entry.path) === true);

/** Whether a read route matches `url`: null when not, else a `pattern` route's captures (or no captures, for the other kinds). */
function readMatch(entry: ReadRoute, url: URL): { params: RegExpExecArray | null } | null {
	if (entry.match === 'pattern') {
		const params = entry.pattern.exec(url.pathname);
		return params ? { params } : null;
	}
	const matches = entry.match === 'prefix' ? url.pathname.startsWith(entry.path) : url.pathname === entry.path && (entry.query === undefined || url.searchParams.has(entry.query));
	return matches ? { params: null } : null;
}

/** The first read route that matches `url`, with a `pattern` route's captures. */
export function readRouteFor(routes: readonly DashboardRoute[], url: URL, dataDir?: string): { entry: ReadRoute; params: RegExpExecArray | null } | undefined {
	for (const entry of routes) {
		if (entry.method !== 'GET' || !routeOn(entry, dataDir)) continue;
		const match = readMatch(entry, url);
		if (match) return { entry, params: match.params };
	}
	return undefined;
}

/**
 * Whether `target` (the request's raw `req.url`) names a route of an add-on that is off, by any method: the router answers it with the
 * plain 404 as an unknown path, never a 405, so a page cannot tell an add-on that is off from one that is absent.
 */
export function offAddonRouteAt(routes: readonly DashboardRoute[], target: string | undefined, dataDir?: string): boolean {
	let url: URL | null = null;
	try {
		url = new URL(target ?? '', 'http://dashboard.invalid');
	} catch {
		url = null;
	}
	return routes.some((entry) => !routeOn(entry, dataDir) && (entry.method === 'POST' ? writeMatches(entry, target) : url !== null && readMatch(entry, url) !== null));
}

const loadedNames = (registry: DashboardRegistry): Set<string> => new Set(registry.list().map((ctx) => ctx.name));

const isReadOnly = (listener: Listener): boolean => listener.kind === 'network' && listener.mode === 'read-only';

/** GET /api/network-view: which listener answered (`view`, its `mode` there), and on loopback the network view's state, for daemon.ts status. */
export interface NetworkViewReply {
	view: 'local' | 'network';
	mode: 'full' | 'read-only' | null;
	network: NetworkStatus | null;
}

const networkViewReply = (listener: Listener): NetworkViewReply => (listener.kind === 'network' ? { view: 'network', mode: listener.mode, network: null } : { view: 'local', mode: null, network: listener.networkStatus() });
