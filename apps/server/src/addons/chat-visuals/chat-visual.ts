// What a chat reply shows from its session owner's chat-visuals/ folder (packages/core/src/storage/chat-visuals.ts), and the page that draws
// its mermaid diagrams. A request names only (page, file name), or the fixed mermaid page; everything is read-only. The page is a plan id or
// a project page's `project:<id>` (page-ref.ts), and the folder is the one of the session that page's chat shows (mainSessionFor).
//
//   GET /api/chat-images/<page>/<file>    an image, for an <img> in the page
//   GET /chat-visual/<page>/<file.html>   an HTML visual, for the chat's scripted frame
//   GET /chat-visual/mermaid              the page that draws one mermaid diagram the frame's parent posts to it
//
// The limits, the frame's sandbox and CSP, and the risk the user accepted: specs/addons/chat-visuals.md. The route
// builds script-src from the origin it is served on, which is safe only because the Host header was checked against the allowed hosts first.

import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { chatVisualsDir, resolveChatVisual, type ChatVisualKind } from '@agent-planner/core/storage/chat-visuals.ts';
import { projectScope } from '@agent-planner/core/storage/locations.ts';
import { resolveMainSession } from '@agent-planner/core/storage/sessions.ts';
import { rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import type { MainSessionOwner } from '@agent-planner/core/types/sessions.ts';
import { sendText } from '../../http.ts';
import { pageFromSegment } from '../../page-ref.ts';
import type { DashboardContext } from '../../context.ts';

export const MERMAID_FRAME_PATH = '/chat-visual/mermaid';
/** The frame's parent posts this to the mermaid page; the frames post the other two. */
export const FRAME_MESSAGES = { height: 'chat-visual-height', ready: 'chat-visual-ready', render: 'chat-visual-render' } as const;

export const chatVisualFrameCsp = (origin: string): string => `sandbox allow-scripts; default-src 'none'; script-src ${origin}/vendor/ 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-ancestors ${origin}`;

// The height a frame reports: where its content ends, not the document's scrollHeight, which never drops below the frame's own viewport
// (a small diagram would keep the starting height, shrinking content would leave blank space, and a body with min-height: 100vh plus
// padding would grow on every report up to the clamp). The content is body's children and text (a Range over them), the lowest element
// child with its bottom margin, then body's own bottom padding, border and margin (collapsing as CSS does). A ResizeObserver on body alone
// misses content that shrinks inside a body held tall by min-height, so body's element children are observed too, again when they change.
const MEASURED_REPORT = `const contentHeight = () => {
		const body = document.body;
		if (!body) return 0;
		const range = document.createRange();
		range.selectNodeContents(body);
		let bottom = range.getBoundingClientRect().bottom;
		let childMargin = 0;
		for (const child of body.children) {
			const box = child.getBoundingClientRect();
			if (!(box.width || box.height) || box.bottom < bottom) continue;
			bottom = box.bottom;
			childMargin = parseFloat(getComputedStyle(child).marginBottom) || 0;
		}
		const style = getComputedStyle(body);
		const edge = (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.borderBottomWidth) || 0);
		const bodyMargin = parseFloat(style.marginBottom) || 0;
		// With no bottom padding or border, the last child's margin and body's own collapse into the larger of the two.
		return bottom + scrollY + (edge ? childMargin + edge + bodyMargin : Math.max(childMargin, bodyMargin));
	};
	const report = () => parent.postMessage({ type: '${FRAME_MESSAGES.height}', height: Math.ceil(contentHeight()) }, '*');
	const resized = new ResizeObserver(report);
	const observeAll = () => {
		if (!document.body) return;
		resized.observe(document.body);
		for (const child of document.body.children) resized.observe(child);
	};
	observeAll();
	if (document.body) new MutationObserver(() => { observeAll(); report(); }).observe(document.body, { childList: true });`;

// Appended to every HTML visual: the frame tells the page its height on every change after layout (a measurement right after the content
// is inserted can come out short, Step 0a), rounded up so a fractional height never leaves a scrollbar, and the page sizes the frame to it.
const HEIGHT_REPORTER = `<script>(() => {
	${MEASURED_REPORT}
	addEventListener('load', report);
	report();
})();</script>`;

function mermaidPage(origin: string): string {
	return `<!doctype html>
<html><head><meta charset="utf-8">
<style>:root{color-scheme:light dark}html,body{margin:0;background:transparent}body{padding:8px;font-family:system-ui,sans-serif}#diagram svg{display:block;max-width:100%;height:auto;margin:0 auto}.error{margin:0;color:#b3261e;font:12px ui-monospace,monospace;white-space:pre-wrap}</style>
<script src="${origin}/vendor/mermaid.js"></script>
</head><body><div id="diagram"></div>
<script>(() => {
	const diagram = document.getElementById('diagram');
	${MEASURED_REPORT}
	let drawn = 0;
	addEventListener('message', async (event) => {
		const data = event.data;
		if (event.source !== parent || !data || data.type !== '${FRAME_MESSAGES.render}' || typeof data.text !== 'string') return;
		try {
			// securityLevel strict: no click handlers, no HTML labels; mermaid's own output, drawn inside this sandboxed frame only.
			mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: data.dark === true ? 'dark' : 'default' });
			drawn += 1;
			const { svg } = await mermaid.render('diagram-' + drawn, data.text);
			// The SVG mermaid made (DOMPurify-cleaned in strict mode), inserted only into this sandboxed, null-origin frame.
			diagram.innerHTML = svg;
		} catch (err) {
			const line = document.createElement('p');
			line.className = 'error';
			line.textContent = 'Mermaid could not draw this diagram: ' + String((err && err.message) || err);
			diagram.replaceChildren(line);
		}
		report();
	});
	parent.postMessage({ type: '${FRAME_MESSAGES.ready}' }, '*');
})();</script>
</body></html>`;
}

/**
 * The chat-visuals/ folder of the session a page's chat shows: a project page's main session, a plan page's handler (its root plan's when no
 * session is registered). null for a page the server does not know (the global folder has no chat).
 */
function visualsDirOf(ctx: DashboardContext, pageId: string): string | null {
	const page = pageFromSegment(ctx, pageId);
	if (!page || page.global) return null;
	if (page.project) return chatVisualsDir(page.traceRoot);
	const owner: MainSessionOwner = resolveMainSession(ctx.dataDir, ctx.stateDir, page.id)?.owner ?? { kind: 'plan', id: rootPlanOf(ctx.dataDir, page.id) };
	const runtime = owner.kind === 'project' ? ctx.live.projects.get(projectScope(owner.id)) : ctx.plans.get(owner.id);
	return runtime ? chatVisualsDir(runtime.traceRoot) : null;
}

/** The pieces of /<prefix><page>/<file>, decoded; null for any other shape. */
function pageAndFile(pathname: string, prefix: string): { pageId: string; name: string } | null {
	const parts = pathname.slice(prefix.length).split('/');
	if (parts.length !== 2) return null;
	try {
		const [pageId = '', name = ''] = parts.map((part) => decodeURIComponent(part));
		return { pageId, name };
	} catch {
		return null;
	}
}

async function readVisualFile(ctx: DashboardContext, res: ServerResponse, url: URL, prefix: string, kind: ChatVisualKind): Promise<{ type: string; body: Buffer } | null> {
	const named = pageAndFile(url.pathname, prefix);
	const dir = named && visualsDirOf(ctx, named.pageId);
	if (!named || !dir) {
		sendText(res, 404, 'Not found');
		return null;
	}
	const found = resolveChatVisual(dir, named.name, kind);
	if ('error' in found) {
		sendText(res, found.status, found.error);
		return null;
	}
	return { type: found.type, body: await readFile(found.file) };
}

export async function handleChatImage(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
	const image = await readVisualFile(ctx, res, url, '/api/chat-images/', 'image');
	if (!image) return;
	res.writeHead(200, { 'content-type': image.type, 'content-length': image.body.length, 'cache-control': 'private, max-age=30' });
	res.end(req.method === 'HEAD' ? undefined : image.body);
}

/** A page for the chat's scripted frame: its own CSP replaces the dashboard's, and it may be framed (by the dashboard's page). */
function sendFramePage(req: IncomingMessage, res: ServerResponse, html: string): void {
	const origin = `http://${req.headers.host}`;
	res.removeHeader('x-frame-options');
	res.setHeader('content-security-policy', chatVisualFrameCsp(origin));
	const body = Buffer.from(html);
	res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-cache' });
	res.end(req.method === 'HEAD' ? undefined : body);
}

export async function handleChatVisualFrame(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
	if (url.pathname === MERMAID_FRAME_PATH) return sendFramePage(req, res, mermaidPage(`http://${req.headers.host}`));
	const page = await readVisualFile(ctx, res, url, '/chat-visual/', 'html');
	if (page) sendFramePage(req, res, `${page.body.toString('utf8')}\n${HEIGHT_REPORTER}\n`);
}
