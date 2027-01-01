// The earlier conversations a chat session's /resume offers: Claude Code's transcripts of one repo folder (`<projects dir>/<folder with every
// character but letters and digits turned into '-'>/<session id>.jsonl`), newest first. The folder is the one the chat host resumes in, never a
// path from a request, and every read is capped: how many files are looked at, how many are listed, how much of each is read.

import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { cleanText } from '@agent-planner/core/domain/slash-commands.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import { readFileCapped } from '@agent-planner/core/storage/fs-safe.ts';
import { SESSION_ID_RE } from '@agent-planner/core/storage/sessions.ts';
import { isInterruptText, userContentText } from '../../../chat-rows.ts';

/** At most this many entries of the folder are looked at, and at most CONVERSATIONS_LISTED are listed. */
export const CONVERSATIONS_SCANNED = 500;
export const CONVERSATIONS_LISTED = 20;
/** Only the start of a transcript is read to find its first prompt. */
export const CONVERSATION_HEAD_BYTES = 256 * 1024;
export const FIRST_PROMPT_MAX = 200;

export interface ChatConversation {
	sessionId: string;
	/** The first message the user typed, cleaned and cut to FIRST_PROMPT_MAX; '' when the start of the transcript has none. Untrusted text. */
	firstPrompt: string;
	/** When the transcript last changed (ISO). */
	at: string;
}

/** Claude Code's folder name for a working folder: every character but a letter or a digit becomes '-'. */
export const projectFolderName = (folder: string): string => folder.replace(/[^a-zA-Z0-9]/g, '-');

/** The transcript folders of a working folder: as given and as its real path (macOS /tmp is /private/tmp, and `claude` records the real one). */
function transcriptFolders(folder: string, projectsDir: string): string[] {
	const names = new Set([projectFolderName(path.resolve(folder))]);
	try {
		names.add(projectFolderName(realpathSync(folder)));
	} catch {
		// a folder that is gone has only the name it was given
	}
	return [...names].map((name) => path.join(projectsDir, name));
}

// Typed by nobody: the lines Claude Code writes for a local command (/clear, /model) and its output.
const LOCAL_COMMAND_RE = /^<(command-|local-command-)/;

/** The first message the user typed in a transcript's head, or ''. Every unknown line shape is skipped. */
export function firstPromptOf(head: string): string {
	for (const line of head.split('\n')) {
		if (!line.trim()) continue;
		let entry: Record<string, unknown> | null;
		try {
			entry = objectFields(JSON.parse(line));
		} catch {
			continue;
		}
		if (entry?.type !== 'user' || entry.isMeta === true || entry.isSidechain === true) continue;
		const text = userContentText(objectFields(entry.message)?.content)?.trim();
		if (!text || isInterruptText(text) || LOCAL_COMMAND_RE.test(text)) continue;
		return cleanText(text).slice(0, FIRST_PROMPT_MAX);
	}
	return '';
}

/** The conversations of a working folder, newest first, at most CONVERSATIONS_LISTED. Symlinks and anything but a regular file are skipped. */
export function listConversations(folder: string, projectsDir: string): ChatConversation[] {
	const found = new Map<string, { file: string; mtimeMs: number }>();
	let scanned = 0;
	for (const dir of transcriptFolders(folder, projectsDir)) {
		let names: string[];
		try {
			names = readdirSync(dir);
		} catch {
			continue;
		}
		for (const name of names) {
			if (scanned >= CONVERSATIONS_SCANNED) break;
			scanned++;
			const sessionId = name.endsWith('.jsonl') ? name.slice(0, -'.jsonl'.length) : '';
			if (!SESSION_ID_RE.test(sessionId) || found.has(sessionId)) continue;
			const file = path.join(dir, name);
			try {
				const stat = lstatSync(file);
				if (stat.isFile()) found.set(sessionId, { file, mtimeMs: stat.mtimeMs });
			} catch {
				// gone between the listing and the stat
			}
		}
	}
	return [...found.entries()]
		.sort((a, b) => b[1].mtimeMs - a[1].mtimeMs)
		.slice(0, CONVERSATIONS_LISTED)
		.map(([sessionId, { file, mtimeMs }]) => {
			const read = readFileCapped(file, CONVERSATION_HEAD_BYTES, { part: 'head' });
			return { sessionId, firstPrompt: read.status === 'read' ? firstPromptOf(read.text) : '', at: new Date(mtimeMs).toISOString() };
		});
}
