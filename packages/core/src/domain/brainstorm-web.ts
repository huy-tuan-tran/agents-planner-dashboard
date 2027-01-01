// The Brainstorm session's web research (the user, 2026-12-10: "allow web research for Brainstorm", then "no need a switch On/off per project, can always on"):
// WebSearch and WebFetch are always allowed to it, and nothing else that reaches the network. These checks are the guard on each call
// (apps/server/src/addons/chat-engine/chat-host/ask-policy.ts): a URL may not reach the dashboard or the LAN, may not carry much (a project's data) out in
// its query string, and a search or URL may not hold a line that looks like a secret. A tripwire like the rest of the policy: it reads the call's text,
// and a fetched page is still untrusted (specs/core/routes-and-security.md, "Processes and network").

export const WEB_URL_MAX = 2048;
export const WEB_QUERY_STRING_MAX = 512;
export const WEB_SEARCH_MAX = 300;
/** The only ports a fetch may use: the dashboard and the workspace's loopback servers are never on them anyway. */
const WEB_PORTS = new Set(['', '80', '443']);

/** The lines of a text that look like a secret: a key block, a known token shape, `name=value` with a secret-like name, or a long unbroken random string. */
const SECRET_LINE_RES: readonly RegExp[] = [
	/-----BEGIN [A-Z ]*(?:PRIVATE KEY|CERTIFICATE|PGP)[A-Z ]*-----/i,
	/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
	/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/,
	/\bsk-[A-Za-z0-9_-]{20,}/,
	/\bxox[abprs]-[A-Za-z0-9-]{10,}/,
	/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/,
	/\b(?:api[_-]?key|secret|token|passwd|password|private[_-]?key|authorization|bearer|credential)s?\b["']?\s*[:=]\s*["']?[^\s"']{6,}/i,
	/^\s*(?:export\s+)?[A-Z][A-Z0-9_]{2,}=\S{8,}/,
	/\b0x[0-9a-fA-F]{64}\b/,
];

/** Whether one unbroken run (no `/`, no dot, no space) of 40 or more letters, digits, `_` and `-` is token-like: hex, or random-looking. A word slug (`pairing-and-device-trust`, `how-to-install-python-3-12`) is not. */
function tokenLikeRun(run: string): boolean {
	if (/^[0-9a-f]+$/i.test(run)) return true;
	const parts = run.split(/[-_]/).filter(Boolean);
	if (parts.length > 1 && parts.every((part) => /^[A-Za-z]+$/.test(part) || /^\d{1,4}$/.test(part))) return false;
	return true;
}

/** Whether any line of the text (and of its URL-decoded form) looks like a secret. */
export function looksLikeSecret(text: string): boolean {
	let decoded = text;
	try {
		decoded = decodeURIComponent(text.replace(/\+/g, ' '));
	} catch {
		// keep the raw text
	}
	return [text, decoded].some((form) => form.split(/\r?\n|&/).some((line) => SECRET_LINE_RES.some((re) => re.test(line)) || (line.match(/[A-Za-z0-9_-]{40,}/g) ?? []).some(tokenLikeRun)));
}

/** Whether a dotted IPv4 address is one the fetch may never reach: this host, private, shared, loopback, link-local, benchmarking, multicast or reserved. */
export function privateIpv4(host: string): boolean {
	const [a = 0, b = 0, c = 0] = host.split('.').map(Number);
	return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19));
}

/**
 * Whether a resolved address (v4 or v6) is one a web call may never reach: loopback, private, link-local, unique-local, an IPv4 address in an IPv6 form (mapped `::ffff:`,
 * compatible `::a.b.c.d`, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`) whatever it embeds, multicast, unspecified.
 */
export function privateAddress(address: string): boolean {
	const ip = address.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
	if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return privateIpv4(ip);
	if (!ip.includes(':')) return true;
	if (ip === '::' || ip === '::1' || ip.startsWith('::')) return true;
	return /^(?:f[cd]|fe[89ab]|ff|64:ff9b:|2002:)/.test(ip);
}

/** Wildcard-DNS services that turn a name into any address, such as `127.0.0.1.nip.io`: a public-looking name that points at the dashboard or the LAN. */
const WILDCARD_DNS_RE = /(?:^|\.)(?:nip\.io|sslip\.io|xip\.io|localtest\.me|lvh\.me|traefik\.me|localhost\.direct|vcap\.me|lacolhost\.com|127-0-0-1\.org\.uk|local\.gd|readme\.localhost)$/;
/** A host label made of an address: `127-0-0-1`, `10-0-0-5`. */
const ADDRESS_LABEL_RE = /(?:^|[.-])\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}(?:[.-]|$)/;
export const WEB_HOST_LABEL_MAX = 30;
export const WEB_HOST_LABELS_MAX = 5;
export const WEB_PATH_MAX = 256;

/** Why a host name is refused beyond being local: a name that carries an address, a long or random-looking label (a name can carry data out), too many labels, a secret-looking line. null when fine. */
function hostNameProblem(host: string): string | null {
	if (WILDCARD_DNS_RE.test(host) || ADDRESS_LABEL_RE.test(host)) return `the host "${host}" is a wildcard-DNS or address-shaped name (it can point at the dashboard or the LAN)`;
	const labels = host.split('.');
	if (labels.length > WEB_HOST_LABELS_MAX) return `the host has ${labels.length} labels: at most ${WEB_HOST_LABELS_MAX}`;
	for (const label of labels) {
		if (label.length > WEB_HOST_LABEL_MAX) return `a host label is ${label.length} characters long: at most ${WEB_HOST_LABEL_MAX}, so no data is carried out in a name`;
		const digits = (label.match(/\d/g) ?? []).length;
		const hex = (label.match(/[0-9a-f]/g) ?? []).length;
		if (label.length >= 10 && (hex / label.length >= 0.85 || digits / label.length >= 0.5)) return `the host label "${label.slice(0, 12)}..." looks like encoded data (a hex or digit run): never put data in a name`;
	}
	if (looksLikeSecret(host)) return 'the host holds text that looks like a secret or a long token';
	return null;
}

/** Why a WebFetch URL may not be fetched, or null. */
export function webFetchProblem(raw: unknown): string | null {
	if (typeof raw !== 'string' || !raw) return 'WebFetch needs a url string';
	if (raw.length > WEB_URL_MAX) return `the URL is ${raw.length} characters long: at most ${WEB_URL_MAX}`;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return 'the URL is not a valid absolute URL';
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return `only http and https URLs may be fetched, not ${url.protocol}`;
	if (url.username || url.password) return 'a URL with a user name or password is refused';
	if (!WEB_PORTS.has(url.port)) return `port ${url.port} is refused: only the default http and https ports`;
	const host = url.hostname.toLowerCase().replace(/\.+$/, '');
	if (!host) return 'the URL has no host';
	if (host.startsWith('[') || host.includes(':')) return 'an IPv6 address is refused: use a public host name';
	// The URL parser turns decimal, hex and octal spellings of an IPv4 address into dotted form; anything left that is all digits and dots is malformed.
	if (/^[0-9.]+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return privateIpv4(host) || !/^\d+\.\d+\.\d+\.\d+$/.test(host) ? 'a loopback, private, link-local or malformed IP address is refused (no reaching the dashboard or the LAN)' : null;
	if (!host.includes('.') || host === 'localhost' || /\.(?:localhost|local|localdomain|internal|lan|home|corp|intranet|home\.arpa)$/.test(host)) return `the host "${host}" is local or private (no reaching the dashboard or the LAN)`;
	const nameProblem = hostNameProblem(host);
	if (nameProblem) return nameProblem;
	if (url.pathname.length > WEB_PATH_MAX) return `the path is ${url.pathname.length} characters long: at most ${WEB_PATH_MAX}`;
	if (url.search.length > WEB_QUERY_STRING_MAX) return `the query string is ${url.search.length} characters long: at most ${WEB_QUERY_STRING_MAX}, so no project data is carried out in a URL`;
	if (looksLikeSecret(`${url.pathname}\n${url.search.slice(1)}\n${url.hash.slice(1)}`)) return 'the URL holds a line that looks like a secret or a long token: never put repo code, secrets or data in a URL';
	return null;
}

/** Why a WebSearch query may not be sent, or null. */
export function webSearchProblem(query: unknown): string | null {
	if (typeof query !== 'string' || !query.trim()) return 'WebSearch needs a query string';
	if (query.length > WEB_SEARCH_MAX) return `the query is ${query.length} characters long: at most ${WEB_SEARCH_MAX}`;
	if (looksLikeSecret(query)) return 'the query holds a line that looks like a secret or a long token: never put repo code, secrets or data in a search';
	return null;
}

export const WITHHELD = '[withheld: looks like a secret]';

/** What a trace line names for a web call: the query, or the host and path of the URL (never a query string); a secret-looking query is withheld. */
export function webTarget(tool: string, input: unknown): string {
	const fields = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
	if (tool === 'WebSearch') {
		const query = typeof fields.query === 'string' ? fields.query : '';
		return looksLikeSecret(query) ? WITHHELD : query.replace(/\s+/g, ' ').slice(0, 200);
	}
	const raw = typeof fields.url === 'string' ? fields.url : '';
	try {
		const url = new URL(raw);
		const named = `${url.hostname}${url.pathname}`;
		return looksLikeSecret(named) ? WITHHELD : named.slice(0, 200);
	} catch {
		const bare = raw.replace(/[?#].*$/, '');
		return looksLikeSecret(bare) ? WITHHELD : bare.slice(0, 120);
	}
}
