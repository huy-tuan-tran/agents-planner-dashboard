// HTTP plumbing and every guard on it: allowed Host, the same-origin POST guard, bounded JSON bodies, security
// headers, and the explicit map of static files (deliberately not a generic file server).

import { DASHBOARD_NAME_RE } from '@agent-planner/core/storage/dashboard-list.ts';
import { ALLOWED_HOSTS, COMMENT_BODY_MAX_BYTES, PORT, PUBLIC_DIR } from './config.ts';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';

/** A JSON request body once guardedJsonBody accepted it: an object whose fields are still unchecked. */
export type JsonBody = Record<string, unknown>;

/** One file the static map serves, with its content type. */
export interface StaticFile {
	file: string;
	type: string;
	/** The cache-control header; no-cache when unset. */
	cache?: string;
}

const OVERSIZE_DRAIN_MS = 5000;

export function readJsonBody(req: IncomingMessage): Promise<unknown> {
	return new Promise((resolve, reject) => {
		let size = 0;
		const chunks: Buffer[] = [];
		// A request read without an encoding emits Buffers.
		req.on('data', (chunk: Buffer) => {
			size += chunk.length;
			if (size > COMMENT_BODY_MAX_BYTES) {
				chunks.length = 0;
				reject(Object.assign(new Error('body too large'), { status: 413 }));
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => {
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
			} catch {
				reject(new Error('invalid json'));
			}
		});
		req.on('error', reject);
	});
}

// A POST whose body is one image (raw bytes): the same guards as a JSON POST, a bounded body, and the declared type must
// be one of `types` (the bytes themselves are checked by the caller). -> { buffer, type } or null (response sent)
export async function guardedImageBody(req: IncomingMessage, res: ServerResponse, { maxBytes, types }: { maxBytes: number; types: readonly string[] }): Promise<{ buffer: Buffer; type: string } | null | undefined> {
	if (req.headers.origin !== `http://${req.headers.host}`) return void sendJson(res, 403, { error: 'cross-origin request refused' });
	if (!hasDashboardHeader(req)) return void sendJson(res, 403, { error: 'missing x-dashboard header' });
	const type = (String(req.headers['content-type'] || '').split(';')[0] ?? '').trim().toLowerCase();
	if (!types.includes(type)) return void sendJson(res, 415, { error: `content-type must be one of ${types.join(', ')}` });
	const declared = Number(req.headers['content-length']);
	// Answer 413 at once, then read and discard the rest of the body: destroying the request while the client is still sending
	// resets its connection, so it would see a network error instead of the 413. The timer bounds how long a client may keep sending.
	const refuse = () => {
		res.writeHead(413, { 'content-type': 'application/json' });
		res.end(JSON.stringify({ error: 'image too large' }));
		const giveUp = setTimeout(() => req.destroy(), OVERSIZE_DRAIN_MS);
		giveUp.unref();
		req.on('close', () => clearTimeout(giveUp));
		return null;
	};
	if (Number.isFinite(declared) && declared > maxBytes) {
		req.resume();
		return refuse();
	}
	const chunks: Buffer[] = [];
	let size = 0;
	let refused = false;
	try {
		for await (const data of req) {
			// A request read without an encoding yields Buffers.
			const chunk: Buffer = data;
			if (refused) continue;
			size += chunk.length;
			if (size > maxBytes) {
				refused = true;
				chunks.length = 0;
				refuse();
				continue;
			}
			chunks.push(chunk);
		}
	} catch {
		return refused ? null : void sendJson(res, 400, { error: 'could not read the image' });
	}
	if (refused) return null;
	return { buffer: Buffer.concat(chunks), type };
}

export function sendText(res: ServerResponse, status: number, text: string): void {
	res.writeHead(status, { 'content-type': 'text/plain' });
	res.end(text);
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, { 'content-type': 'application/json' });
	res.end(JSON.stringify(body));
}

/** The custom header every POST carries: `1`, or the name of the dashboard it is for (the router refuses a name that is not the path's). */
const hasDashboardHeader = (req: IncomingMessage): boolean => {
	const value = req.headers['x-dashboard'];
	return value === '1' || (typeof value === 'string' && DASHBOARD_NAME_RE.test(value));
};

// Shared guard for every POST: same-origin, custom header, JSON content-type,
// bounded body. Sends the error response itself and returns null on refusal.
export async function guardedJsonBody(req: IncomingMessage, res: ServerResponse): Promise<JsonBody | null | undefined> {
	// Same-origin only: a cross-site page must not be able to write anything.
	const expectedOrigin = `http://${req.headers.host}`;
	if (req.headers.origin !== expectedOrigin) return void sendJson(res, 403, { error: 'cross-origin request refused' });
	if (!hasDashboardHeader(req)) return void sendJson(res, 403, { error: 'missing x-dashboard header' });
	if (!String(req.headers['content-type'] || '').startsWith('application/json')) {
		return void sendJson(res, 415, { error: 'content-type must be application/json' });
	}

	let body: unknown;
	try {
		body = await readJsonBody(req);
	} catch (err) {
		if (objectFields(err)?.status === 413) {
			res.writeHead(413, { 'content-type': 'application/json', connection: 'close' });
			res.end(JSON.stringify({ error: errorMessage(err) }), () => req.destroy());
			return null;
		}
		return void sendJson(res, 400, { error: errorMessage(err) });
	}
	const fields = objectFields(body);
	if (!fields || Array.isArray(body)) return void sendJson(res, 400, { error: 'body must be a JSON object' });
	return fields;
}


// ---------------------------------------------------------------------------
// Static file map. Deliberately not a generic file server: only these
// known files are ever served, so there is no path-traversal surface.
// ---------------------------------------------------------------------------

// The page every /plan/<id> URL serves, and the plan list (also served for every /project/<id> URL). Each shell only loads the page app Vite
// builds (apps/web: bun run build).
export const PLAN_PAGE: StaticFile = { file: path.join(PUBLIC_DIR, 'plan.html'), type: 'text/html; charset=utf-8' };
export const PLANS_PAGE: StaticFile = { file: path.join(PUBLIC_DIR, 'plans.html'), type: 'text/html; charset=utf-8' };
// Vite writes fixed file names (apps/web/vite.config.ts), so the build is two known files and needs no generic route.
const APP_BUNDLE: StaticFile = { file: path.join(PUBLIC_DIR, 'dist', 'app.js'), type: 'text/javascript; charset=utf-8' };
const NOT_BUILT_PAGE: StaticFile = { file: path.join(PUBLIC_DIR, 'not-built.html'), type: 'text/html; charset=utf-8' };

export const STATIC_FILES: Readonly<Record<string, StaticFile>> = {
	'/': PLANS_PAGE,
	'/plan-page.html': PLAN_PAGE,
	'/app.js': APP_BUNDLE,
	'/app.css': { file: path.join(PUBLIC_DIR, 'dist', 'app.css'), type: 'text/css; charset=utf-8' },
	'/style.css': { file: path.join(PUBLIC_DIR, 'style.css'), type: 'text/css; charset=utf-8' },
	// The libraries only the chat's scripted frames load (apps/web/vite.vendor.config.ts); the page app never imports them. They change only
	// with their pinned version, and every frame loads one, so the browser may keep them for an hour.
	'/vendor/mermaid.js': { file: path.join(PUBLIC_DIR, 'dist', 'vendor', 'mermaid.js'), type: 'text/javascript; charset=utf-8', cache: 'private, max-age=3600' },
	'/vendor/chart.js': { file: path.join(PUBLIC_DIR, 'dist', 'vendor', 'chart.js'), type: 'text/javascript; charset=utf-8', cache: 'private, max-age=3600' },
};

/** The bytes to send for a STATIC_FILES entry. A page shell is replaced by the not-built notice while the page app is missing. */
export async function staticBody(entry: StaticFile): Promise<Buffer> {
	const isPage = entry === PLAN_PAGE || entry === PLANS_PAGE;
	return readFile(isPage && !existsSync(APP_BUNDLE.file) ? NOT_BUILT_PAGE.file : entry.file);
}

export function isAllowedHost(req: IncomingMessage): boolean {
	const host = req.headers.host;
	return typeof host === 'string' && ALLOWED_HOSTS.has(host);
}


/** The headers on every reply of a listener whose pages open their WebSocket at `wsOrigins`. */
export const securityHeaders = (wsOrigins: readonly string[]): Readonly<Record<string, string>> => ({
	'x-content-type-options': 'nosniff',
	'x-frame-options': 'DENY',
	'referrer-policy': 'no-referrer',
	'content-security-policy': `default-src 'self'; connect-src 'self' ${wsOrigins.join(' ')}; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'`,
});

/** The loopback listener's headers. */
export const SECURITY_HEADERS = securityHeaders([`ws://127.0.0.1:${PORT}`, `ws://localhost:${PORT}`]);

