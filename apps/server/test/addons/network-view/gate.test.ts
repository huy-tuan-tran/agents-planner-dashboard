// The network view's gate (apps/server/src/addons/network-view/gate.ts), in process with fake requests: the Host must be the listener's own ip:port, a
// present Origin its own origin, the first visit's ?token= becomes an HttpOnly SameSite=Strict cookie and a redirect to the clean URL, the
// cookie is compared in constant time, a request without it is 401, and an address that keeps guessing the token is 429 for the rest of the
// window, for its token guesses only: a valid cookie is checked first, so a browser behind the same NAT as a guesser is never locked out.
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, test } from 'bun:test';
import { NETWORK_COOKIE, NETWORK_FAILURES_MAX, NETWORK_FAILURE_WINDOW_MS, cookieValue, createNetworkGate, tokenMatches } from '../../../src/addons/network-view/gate.ts';

const TOKEN = 'a'.repeat(64);
const HOST = '192.168.1.20:4174';

interface Answer {
	status: number;
	headers: Record<string, string | number | readonly string[]>;
	body: string;
}

/** A request as the gate reads it, and the response it writes into. */
function exchange(init: { url?: string; method?: string; host?: string; origin?: string; cookie?: string; address?: string }): { req: IncomingMessage; res: ServerResponse; answer: Answer } {
	const headers: Record<string, string> = { host: init.host ?? HOST };
	if (init.origin !== undefined) headers.origin = init.origin;
	if (init.cookie !== undefined) headers.cookie = init.cookie;
	const req = { url: init.url ?? '/', method: init.method ?? 'GET', headers, socket: { remoteAddress: init.address ?? '192.168.1.50' } } as unknown as IncomingMessage;
	const answer: Answer = { status: 0, headers: {}, body: '' };
	const res = {
		setHeader(name: string, value: string) {
			answer.headers[name.toLowerCase()] = value;
		},
		writeHead(status: number, headers: Record<string, string> = {}) {
			answer.status = status;
			for (const [name, value] of Object.entries(headers)) answer.headers[name.toLowerCase()] = value;
		},
		end(body?: string) {
			answer.body = body ?? '';
		},
	} as unknown as ServerResponse;
	return { req, res, answer };
}

const gateAt = (now = () => 0) => createNetworkGate({ host: '192.168.1.20', port: 4174, token: TOKEN, now });
const withCookie = `${NETWORK_COOKIE}=${TOKEN}`;

describe('the network gate', () => {
	test('the cookie holding the token passes; its origin is the listener\'s own', () => {
		const gate = gateAt();
		assert.equal(gate.origin, 'http://192.168.1.20:4174');
		const { req, res } = exchange({ cookie: `other=1; ${withCookie}` });
		assert.equal(gate.admit(req, res), true);
		assert.equal(gate.admit(exchange({ cookie: withCookie, origin: 'http://192.168.1.20:4174', method: 'POST' }).req, exchange({}).res), true);
	});

	test('another Host is 400, before anything else: no DNS rebinding, no other vhost, not the loopback names', () => {
		for (const host of ['localhost:4174', '127.0.0.1:4174', '192.168.1.20:4173', 'evil.example:4174', '192.168.1.20']) {
			const { req, res, answer } = exchange({ host, cookie: withCookie });
			assert.equal(gate().admit(req, res), false, host);
			assert.equal(answer.status, 400, host);
		}
		function gate() {
			return gateAt();
		}
	});

	test('a present Origin that is not its own is 403, also with the cookie', () => {
		for (const origin of ['http://127.0.0.1:4173', 'http://evil.example', 'null', 'https://192.168.1.20:4174']) {
			const { req, res, answer } = exchange({ origin, cookie: withCookie, method: 'POST' });
			assert.equal(gateAt().admit(req, res), false, origin);
			assert.equal(answer.status, 403, origin);
		}
	});

	test('no cookie or a wrong one is 401, and says how to get the link', () => {
		for (const cookie of [undefined, `${NETWORK_COOKIE}=${'b'.repeat(64)}`, `${NETWORK_COOKIE}=`, `x${NETWORK_COOKIE}=${TOKEN}`]) {
			const { req, res, answer } = exchange({ cookie });
			assert.equal(gateAt().admit(req, res), false);
			assert.equal(answer.status, 401);
			assert.match(answer.body, /daemon\.ts network url/);
			assert.ok(!answer.body.includes(TOKEN));
		}
	});

	test('the first visit: ?token= becomes an HttpOnly SameSite=Strict cookie and a redirect to the same URL without it', () => {
		const { req, res, answer } = exchange({ url: `/d/shop/plan/p?tab=docs&token=${TOKEN}` });
		assert.equal(gateAt().admit(req, res), false, 'answered by the gate');
		assert.equal(answer.status, 302);
		assert.equal(answer.headers.location, '/d/shop/plan/p?tab=docs');
		assert.equal(answer.headers['set-cookie'], `${NETWORK_COOKIE}=${TOKEN}; HttpOnly; SameSite=Strict; Path=/`);
		assert.equal(answer.headers['cache-control'], 'no-store');
	});

	test('a wrong ?token=, a token on a POST, or a //host target sets no cookie', () => {
		for (const init of [{ url: `/?token=${'c'.repeat(64)}` }, { url: `/api/comments?token=${TOKEN}`, method: 'POST' }, { url: `//evil.example/?token=${TOKEN}` }]) {
			const { req, res, answer } = exchange(init);
			assert.equal(gateAt().admit(req, res), false);
			assert.equal(answer.status, 401, init.url);
			assert.equal(answer.headers['set-cookie'], undefined);
		}
	});

	/** Sends NETWORK_FAILURES_MAX wrong ?token= guesses from `address`. */
	const guess = (gate: ReturnType<typeof gateAt>, address: string) => {
		for (let attempt = 0; attempt < NETWORK_FAILURES_MAX; attempt += 1) {
			const { req, res, answer } = exchange({ address, url: `/?token=${'c'.repeat(64)}` });
			gate.admit(req, res);
			assert.equal(answer.status, 401);
		}
	};

	test('an address that keeps guessing the token is 429 for its guesses until its window ends; other addresses are not', () => {
		let clock = 1000;
		const gate = gateAt(() => clock);
		guess(gate, '192.168.1.66');
		const locked = exchange({ address: '192.168.1.66', url: `/?token=${'d'.repeat(64)}` });
		assert.equal(gate.admit(locked.req, locked.res), false);
		assert.equal(locked.answer.status, 429);
		assert.equal(locked.answer.headers['retry-after'], '60');
		const rightToken = exchange({ address: '192.168.1.66', url: `/?token=${TOKEN}` });
		gate.admit(rightToken.req, rightToken.res);
		assert.equal(rightToken.answer.status, 429, 'even the right token is no guess that counts while locked out');
		const other = exchange({ address: '192.168.1.67', url: `/?token=${TOKEN}` });
		gate.admit(other.req, other.res);
		assert.equal(other.answer.status, 302);
		clock += NETWORK_FAILURE_WINDOW_MS + 1;
		const later = exchange({ address: '192.168.1.66', url: `/?token=${TOKEN}` });
		gate.admit(later.req, later.res);
		assert.equal(later.answer.status, 302, 'the window ended');
	});

	test('a valid cookie is checked before the lockout: a browser behind the same NAT as a guesser is never 429', () => {
		const gate = gateAt(() => 1000);
		guess(gate, '192.168.1.66');
		const browser = exchange({ address: '192.168.1.66', cookie: withCookie });
		assert.equal(gate.admit(browser.req, browser.res), true);
		assert.deepEqual(gate.admitUpgrade(exchange({ address: '192.168.1.66', cookie: withCookie }).req), { ok: true });
		const wrongCookie = gate.admitUpgrade(exchange({ address: '192.168.1.66', cookie: `${NETWORK_COOKIE}=${'b'.repeat(64)}` }).req);
		assert.equal(wrongCookie.ok ? 0 : wrongCookie.status, 429, 'a wrong cookie is a guess, and locked out');
	});

	test('only a token guess counts: a request with no token and no cookie is 401 and never locks the address out', () => {
		const gate = gateAt(() => 1000);
		for (let attempt = 0; attempt < NETWORK_FAILURES_MAX * 3; attempt += 1) {
			const { req, res, answer } = exchange({ address: '192.168.1.70', url: '/favicon.ico' });
			gate.admit(req, res);
			assert.equal(answer.status, 401);
			assert.equal(gate.admitUpgrade(exchange({ address: '192.168.1.70' }).req).ok ? 0 : 401, 401);
		}
		const first = exchange({ address: '192.168.1.70', url: `/?token=${TOKEN}` });
		gate.admit(first.req, first.res);
		assert.equal(first.answer.status, 302, 'the user\'s first visit still works');
		for (let attempt = 0; attempt < NETWORK_FAILURES_MAX; attempt += 1) gate.admit(exchange({ address: '192.168.1.71', cookie: `${NETWORK_COOKIE}=${'b'.repeat(64)}` }).req, exchange({}).res);
		const afterWrongCookies = exchange({ address: '192.168.1.71', url: `/?token=${TOKEN}` });
		gate.admit(afterWrongCookies.req, afterWrongCookies.res);
		assert.equal(afterWrongCookies.answer.status, 429, 'a wrong cookie counts as a guess');
	});

	test('an upgrade needs the same Host, Origin and cookie, with no redirect', () => {
		const gate = gateAt();
		assert.deepEqual(gate.admitUpgrade(exchange({ cookie: withCookie, origin: 'http://192.168.1.20:4174' }).req), { ok: true });
		assert.equal(gate.admitUpgrade(exchange({ url: `/ws?token=${TOKEN}` }).req).ok, false);
		const wrongHost = gate.admitUpgrade(exchange({ host: 'localhost:4174', cookie: withCookie }).req);
		assert.deepEqual(wrongHost, { ok: false, status: 400, message: 'Invalid host' });
		const wrongOrigin = gate.admitUpgrade(exchange({ cookie: withCookie, origin: 'http://evil.example' }).req);
		assert.equal(wrongOrigin.ok ? 0 : wrongOrigin.status, 403);
	});
});

describe('the helpers', () => {
	test('tokenMatches compares whole tokens of any length', () => {
		assert.equal(tokenMatches(TOKEN, TOKEN), true);
		assert.equal(tokenMatches(TOKEN.slice(0, 63), TOKEN), false);
		assert.equal(tokenMatches(`${TOKEN}a`, TOKEN), false);
		assert.equal(tokenMatches('', TOKEN), false);
	});

	test('cookieValue reads one cookie by its exact name', () => {
		assert.equal(cookieValue('a=1; b=2', 'b'), '2');
		assert.equal(cookieValue('ab=1', 'b'), null);
		assert.equal(cookieValue(undefined, 'b'), null);
	});
});
