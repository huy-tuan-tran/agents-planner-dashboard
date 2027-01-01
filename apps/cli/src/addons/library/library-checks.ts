// The checks every library write runs before it saves (context.ts): secrets, duplicates, and the overlap that makes the agent choose
// between --update, --supersedes and --new. Pure functions over text and item lists; context.ts reads the files and prints the refusals.

import { sha256 } from '@agent-planner/core/storage/library.ts';
import type { LibraryItem } from '@agent-planner/core/storage/library.ts';

// Item text is a plain file and is sent to `claude -p`, so a secret must never get in. Each pattern names what it found.
const SECRET_NAME = '[A-Za-z0-9_.-]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)[A-Za-z0-9_.-]*';
const SECRET_PATTERNS: { name: string; pattern: RegExp }[] = [
	{ name: 'a private key block', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
	{ name: 'an AWS access key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
	{ name: 'an API key (sk-...)', pattern: /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/ },
	{ name: 'a Stripe key', pattern: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/ },
	{ name: 'a GitHub token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})/ },
	{ name: 'a GitLab token', pattern: /\bglpat-[A-Za-z0-9_-]{20,}/ },
	{ name: 'a Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}/ },
	{ name: 'an npm token', pattern: /\bnpm_[A-Za-z0-9]{36}\b/ },
	{ name: 'a Slack token', pattern: /\bxox[abp]-[A-Za-z0-9-]{10,}/ },
	{ name: 'a JWT', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
	{ name: 'an Authorization header', pattern: /\bAuthorization\s*:\s*(?:Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/i },
	{ name: 'a password in a URL', pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i },
	{ name: 'a secret in a URL parameter', pattern: /[?&](?:token|key|secret|api_?key|access_token|password)=[^\s&#]{8,}/i },
	// Only names that say they hold a secret, so PATH=/usr/... or a long URL setting passes.
	{ name: 'a secret in a KEY=value line', pattern: new RegExp(`^\\s*(?:export\\s+)?${SECRET_NAME}\\s*[=:]\\s*["']?[^\\s"']{16,}`, 'i') },
	{ name: 'a secret in a quoted key', pattern: new RegExp(`["']${SECRET_NAME}["']\\s*[=:]\\s*["'][^\\s"']{16,}`, 'i') },
];

export interface SecretFinding {
	/** What the text is: `title`, `summary`, `body`, ... */
	field: string;
	line: number;
	what: string;
}

/** The first secret in each named text, with its 1-based line, or [] when there is none. */
export function findSecrets(texts: Record<string, string>): SecretFinding[] {
	const found: SecretFinding[] = [];
	for (const [field, text] of Object.entries(texts)) {
		text.split('\n').forEach((line, index) => {
			const hit = SECRET_PATTERNS.find(({ pattern }) => pattern.test(line));
			if (hit) found.push({ field, line: index + 1, what: hit.name });
		});
	}
	return found;
}

/** The hash two items share when their text is the same: the body, with line ends and outer whitespace normalised. */
export const bodyHash = (body: string): string => sha256(body.replace(/\r\n?/g, '\n').trim());

const TRACKING_PARAM_RE = /^(?:utm_.*|ref)$/i;

/** The URL a link is compared by: lower-case host, no fragment, no trailing slash, no tracking parameters. -> null when not http(s) */
export function normalizeUrl(raw: string): string | null {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		return null;
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
	url.hash = '';
	for (const name of [...url.searchParams.keys()]) if (TRACKING_PARAM_RE.test(name)) url.searchParams.delete(name);
	const text = `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, '')}${url.search}`;
	return text;
}

export const URL_MAX_CHARS = 2048;

/** Why this URL cannot be a link, or null when it can. */
export function linkUrlProblem(raw: string): string | null {
	if (raw.length > URL_MAX_CHARS) return `the URL is longer than ${URL_MAX_CHARS} characters`;
	return normalizeUrl(raw) ? null : 'the URL must be http:// or https://';
}

/** A title's words for comparing: lower case, diacritics removed (đ as d), letters and digits only. */
export function titleWords(title: string): Set<string> {
	const plain = title.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase();
	return new Set(plain.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
}

// The share of words two titles have in common, over the larger title's word count, so a one-word title does not match every longer one.
export function titleOverlap(a: string, b: string): number {
	const [wordsA, wordsB] = [titleWords(a), titleWords(b)];
	const larger = Math.max(wordsA.size, wordsB.size);
	if (!larger) return 0;
	let shared = 0;
	for (const word of wordsA) if (wordsB.has(word)) shared += 1;
	return shared / larger;
}

export const TITLE_OVERLAP_LEVEL = 0.6;
const MAX_SIMILAR = 3;

/** An existing item that looks like the new one. */
export interface SimilarItem {
	id: string;
	title: string;
	score: number;
	edited: string;
}

/** What is being saved, for the overlap check. */
export interface OverlapCandidate {
	kind: LibraryItem['kind'];
	title: string;
	url?: string;
}

/**
 * The keyword-only overlap check (findOverlapsByMeaning is the one used when the embedder runs): a link matches a link with the same normalised URL; a
 * note or doc matches a note or doc with the same title or at least 60% of the title's words. Superseded items and the ids in `skip`
 * (the item itself, --related ids) are never candidates. -> up to 3, the most similar first
 */
export function findOverlaps(candidate: OverlapCandidate, items: readonly LibraryItem[], skip: ReadonlySet<string> = new Set()): SimilarItem[] {
	const similar: SimilarItem[] = [];
	const url = candidate.kind === 'link' && candidate.url ? normalizeUrl(candidate.url) : null;
	for (const item of items) {
		if (skip.has(item.id) || item.supersededBy) continue;
		let score = 0;
		if (candidate.kind === 'link') {
			if (item.kind === 'link' && url && normalizeUrl(item.url) === url) score = 1;
		} else if (item.kind !== 'link') {
			score = titleOverlap(candidate.title, item.title);
		}
		if (score >= TITLE_OVERLAP_LEVEL) similar.push({ id: item.id, title: item.title, score, edited: item.edited || item.created });
	}
	return similar.sort((a, b) => b.score - a.score || b.edited.localeCompare(a.edited)).slice(0, MAX_SIMILAR);
}

// The overlap level by meaning: `context.ts eval` reports how often it fires, so it can be tuned from real numbers.
export const OVERLAP_COSINE_LEVEL = 0.85;

/** One existing item's summary chunk and its cosine to the new item's summary chunk. */
export interface SummaryMatch {
	item: string;
	score: number;
}

/**
 * The overlap check with the embedder, for a note or doc: an existing note or doc whose summary chunk has cosine >= 0.85 to the new one's
 * (title and summary, or the body's start while there is no summary). Superseded items and the ids in `skip` are never candidates.
 * Links are compared by URL only (findOverlaps). -> up to 3, the most similar first
 */
export function findOverlapsByMeaning(matches: readonly SummaryMatch[], items: readonly LibraryItem[], skip: ReadonlySet<string> = new Set()): SimilarItem[] {
	const byId = new Map(items.map((item) => [item.id, item]));
	const best = new Map<string, number>();
	for (const match of matches) {
		const item = byId.get(match.item);
		if (!item || item.kind === 'link' || item.supersededBy || skip.has(item.id) || match.score < OVERLAP_COSINE_LEVEL) continue;
		best.set(item.id, Math.max(best.get(item.id) ?? -1, match.score));
	}
	return [...best.entries()]
		.map(([id, score]) => {
			const item = byId.get(id);
			return { id, title: item?.title ?? id, score, edited: item?.edited || item?.created || '' };
		})
		.sort((a, b) => b.score - a.score || b.edited.localeCompare(a.edited))
		.slice(0, MAX_SIMILAR);
}
