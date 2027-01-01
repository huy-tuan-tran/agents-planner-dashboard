// The add-on switch as the server, the CLIs and the hooks read it (specs/addons/README.md, "The switch"): addons.json (storage/addons-file.ts),
// only the entries its trace proves, only known add-on ids, and each add-on's default for the rest. The page never imports this file (it has no
// node:fs): it gets the same answer from GET /api/addons.

import { type AddonsRead, readProvedAddons } from '../storage/addons-file.ts';
import { ADDONS, type AddonId, isAddonId, isAddonOn } from './addons.ts';
import { normalizeWords } from './user-said.ts';

export interface AddonState {
	name: AddonId;
	title: string;
	on: boolean;
	/** `file` when addons.json set it (proved by its trace event), `default` otherwise. */
	source: 'file' | 'default';
}

/** Every add-on's state on this dashboard, in ADDONS order, from what `read` (readProvedAddons) found, and why any part of addons.json was not used. */
export function addonStatesOf({ entries, problems }: AddonsRead): { addons: AddonState[]; problems: string[] } {
	return { addons: ADDONS.map(({ id, title }) => ({ name: id, title, on: isAddonOn(id, entries), source: entries.has(id) ? 'file' : 'default' })), problems };
}

/** Every add-on's state on this dashboard, read from its data folder now. */
export const addonStates = (dataDir: string): { addons: AddonState[]; problems: string[] } => addonStatesOf(readProvedAddons(dataDir, isAddonId));

/** Whether one add-on is on for the dashboard whose data folder is `dataDir`, read now (a CLI or a hook: one short process). */
export const isAddonOnIn = (dataDir: string, id: AddonId): boolean => isAddonOn(id, readProvedAddons(dataDir, isAddonId).entries);

/** How long the long-running server trusts what it read of a dashboard's switch: a flip by `addons.ts` reaches its gates within this. */
export const ADDON_SWITCH_REFRESH_MS = 1000;
const heldReads = new Map<string, { at: number; read: AddonsRead }>();

/**
 * A dashboard's switch as the server holds it: one read per data folder at most every ADDON_SWITCH_REFRESH_MS however many requests ask (never a
 * file read per request). A damaged or missing file reads as every default, as readProvedAddons does.
 */
export function cachedAddonRead(dataDir: string, now: number = Date.now()): AddonsRead {
	const held = heldReads.get(dataDir);
	if (held && now >= held.at && now - held.at < ADDON_SWITCH_REFRESH_MS) return held.read;
	const read = readProvedAddons(dataDir, isAddonId);
	heldReads.set(dataDir, { at: now, read });
	return read;
}

/** Whether one add-on is on for the dashboard at `dataDir`, from the held read; no folder (the machine server's own routes, which belong to no dashboard) is the default. */
export const isAddonOnCached = (id: AddonId, dataDir?: string): boolean => isAddonOn(id, dataDir === undefined ? undefined : cachedAddonRead(dataDir).entries);

/** Drops what was held of a dashboard's switch (every dashboard's without a folder): the next ask reads the file. For tests. */
export function forgetAddonRead(dataDir?: string): void {
	if (dataDir === undefined) heldReads.clear();
	else heldReads.delete(dataDir);
}

// The action words, each form a whole token: "turn math on" and "enable math" are on, "turn math off" and "disable math" are off.
const ON_WORDS = new Set(['on', 'enable', 'enabled', 'enabling', 'activate', 'activated', 'activating']);
const OFF_WORDS = new Set(['off', 'disable', 'disabled', 'disabling', 'deactivate', 'deactivated', 'deactivating']);
/** How many tokens before or after the add-on's name its action word may sit. */
export const ACTION_DISTANCE = 2;

/** The names the user's words may use for an add-on: its id ("network-view") or the id with spaces ("network view"). */
export const addonSpokenNames = (id: AddonId): string[] => [...new Set([id, id.replace(/-/g, ' ')])];

/**
 * The words of a text as the checks below compare them: folded like normalizeWords (NFKC, invisible characters removed, lower case), the curly
 * apostrophe made straight, then split into words and numbers, a hyphen splitting too ("network-view" is network, view). `userSaid` folds the
 * same way, so a prompt it matched is never missed here.
 */
const words = (text: string): string[] => normalizeWords(text).replace(/’/gu, "'").match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) ?? [];

/** Start indexes of each run of the add-on's name in `tokens`. */
function nameStarts(tokens: readonly string[], id: AddonId): number[] {
	const name = id.split('-');
	const starts: number[] = [];
	for (let start = 0; start + name.length <= tokens.length; start++) if (name.every((part, offset) => tokens[start + offset] === part)) starts.push(start);
	return starts;
}

/**
 * Whether the quoted words name the add-on (whole words: "map" is not in "mapping") with the action next to it: the wanted action word within
 * ACTION_DISTANCE tokens of the name, and the opposite one nowhere that close ("math on, library off" says on for math, never off). null when
 * they do, else the reason. That the user typed them is checked after, by userSaid, and their sentence by addonPromptProblem.
 */
export function addonWordsProblem(quoted: string, id: AddonId, on: boolean): string | null {
	const tokens = words(quoted);
	const starts = nameStarts(tokens, id);
	if (!starts.length) return `the words do not name the add-on: quote the user's sentence that says ${addonSpokenNames(id).map((name) => `"${name}"`).join(' or ')}`;
	const length = id.split('-').length;
	const near = (start: number): string[] => [...tokens.slice(Math.max(0, start - ACTION_DISTANCE), start), ...tokens.slice(start + length, start + length + ACTION_DISTANCE)];
	const [wanted, opposite] = on ? [ON_WORDS, OFF_WORDS] : [OFF_WORDS, ON_WORDS];
	if (starts.some((start) => near(start).some((token) => opposite.has(token)))) return `the words put "${on ? 'off' : 'on'}" next to ${id}: ask the user to say plainly whether ${id} should be on or off`;
	if (!starts.some((start) => near(start).some((token) => wanted.has(token)))) return `the words do not say ${on ? 'on' : 'off'} next to ${id}: quote the user's sentence that does ("turn ${id} ${on ? 'on' : 'off'}")`;
	return null;
}

/** The longest prompt that may switch an add-on, in words: a short instruction, not a paragraph that happens to hold the words. */
export const MAX_SWITCH_PROMPT_WORDS = 20;
/** With no switch on record for an add-on (no proof line, no entry), the user's words count only from this long ago. */
export const FIRST_SWITCH_WINDOW_MS = 60 * 60 * 1000;
/** Words a sentence may start with that change nothing: "please turn math off", "ok, now turn math off". */
const LEADING_FILLERS = new Set(['please', 'ok', 'okay', 'now']);
/** Words that make a sentence a question, a hypothetical or someone else's words, wherever they sit in it. */
export const NOT_AN_INSTRUCTION = new Set(['should', 'shall', 'would', 'could', 'can', 'if', 'whether', 'why', 'what', 'how', 'when', 'said', 'says', 'asked']);

const withoutFillers = (tokens: readonly string[]): string[] => {
	let start = 0;
	while (start < tokens.length && LEADING_FILLERS.has(tokens[start] ?? '')) start++;
	return tokens.slice(start);
};

/**
 * Whether the prompt the user's words were found in is a plain instruction: at most MAX_SWITCH_PROMPT_WORDS words, the quoted words are one whole
 * sentence of it (punctuation and a leading please, ok or now aside; a sentence ends at . ! ? or a line break), that sentence does not end with ?,
 * and it holds none of NOT_AN_INSTRUCTION ("should I turn math off", "if I turn math off what breaks", "he said turn math off"). null when it is,
 * else the reason. A prompt in which no sentence is the words refuses: the check never passes for want of a match.
 */
export function addonPromptProblem(prompt: string, quoted: string): string | null {
	const count = words(prompt).length;
	if (count > MAX_SWITCH_PROMPT_WORDS) return `the prompt with those words has ${count} words: an add-on is switched only by a short instruction (at most ${MAX_SWITCH_PROMPT_WORDS} words), so ask the user to say it plainly`;
	const wanted = withoutFillers(words(quoted)).join(' ');
	if (!wanted) return 'the words hold no word';
	const folded = prompt.normalize('NFKC').replace(/\p{Cf}/gu, '');
	const sentences = [...folded.matchAll(/[^.!?\n]+([.!?\n]|$)/gu)].map((match) => ({ tokens: withoutFillers(words(match[0])), question: match[1] === '?' }));
	const sentence = sentences.find((candidate) => candidate.tokens.join(' ') === wanted);
	if (!sentence) return "the words are not a whole sentence of the user's prompt: quote the user's whole sentence (a leading please, ok or now may be left out)";
	const marker = sentence.tokens.find((token) => NOT_AN_INSTRUCTION.has(token));
	if (sentence.question || marker) return `the user's sentence is ${marker ? `not an instruction ("${marker}")` : 'a question'}: ask the user to say plainly whether the add-on should be on or off`;
	return null;
}
