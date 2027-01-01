// The files of a session's subagents: <transcript folder>/<session id>/subagents/agent-<id>.jsonl (their rows) and agent-<id>.meta.json (what the
// agent is, whether it finished, and `toolUseId`, the id of the parent's Agent call). A path is built only from a name the no-follow listing
// returned and that matches the file pattern, and a symlinked folder or file is never followed.

import { lstatSync } from 'node:fs';
import path from 'node:path';
import { objectFields, textField } from '@agent-planner/core/storage/json-fields.ts';
import { isRealDir, listDirNoFollow, readJsonCapped } from '@agent-planner/core/storage/fs-safe.ts';
import { AGENT_ID_RE } from './chat-rows.ts';

const MAX_LISTED = 4000;
const META_MAX_BYTES = 64 * 1024;
const AGENT_FILE_RE = /^agent-(a[0-9a-f]{16})\.(jsonl|meta\.json)$/;
const DIRS_KEPT = 32;

export interface AgentMeta {
	agentType: string;
	description: string;
	model: string;
	finished: boolean;
}

export interface AgentFile {
	agentId: string;
	file: string;
	meta: AgentMeta;
}

interface DirCache {
	// Which Agent call (by tool_use id) each agent file answers; a meta file's toolUseId never changes, so each is read once.
	byTool: Map<string, string>;
	metasRead: Set<string>;
	// A meta with no toolUseId (a fork's) is read again only when its size or mtime changed.
	unnamedStamps: Map<string, string>;
}

const caches = new Map<string, DirCache>();

function cacheOf(dir: string): DirCache {
	const kept = caches.get(dir);
	caches.delete(dir);
	const cache = kept ?? { byTool: new Map(), metasRead: new Set(), unnamedStamps: new Map() };
	caches.set(dir, cache);
	for (const oldest of caches.keys()) {
		if (caches.size <= DIRS_KEPT) break;
		caches.delete(oldest);
	}
	return cache;
}

function metaOf(raw: unknown): AgentMeta {
	const fields = objectFields(raw);
	return { agentType: textField(fields?.agentType), description: textField(fields?.description), model: textField(fields?.model), finished: fields?.finished === true };
}

/**
 * The subagent a request names: the one whose meta `toolUseId` is `tool` (found while the agent runs), else `agent` when it has a transcript file.
 * Null when the folder is missing or not a real folder, or nothing matches.
 */
export function findAgentFile(transcriptFile: string, sessionId: string, { tool, agent }: { tool: string; agent?: string }): AgentFile | null {
	const sessionDir = path.join(path.dirname(transcriptFile), sessionId);
	const dir = path.join(sessionDir, 'subagents');
	if (!isRealDir(sessionDir) || !isRealDir(dir)) return null;
	const { entries } = listDirNoFollow(dir, MAX_LISTED);
	const jsonl = new Set<string>();
	const metas = new Set<string>();
	for (const entry of entries) {
		const match = entry.kind === 'file' ? AGENT_FILE_RE.exec(entry.name) : null;
		if (match?.[1]) (match[2] === 'jsonl' ? jsonl : metas).add(match[1]);
	}
	const cache = cacheOf(dir);
	// Sorted, and the first agent seen for a tool id keeps it: the directory listing order is arbitrary, and a later file with the same
	// toolUseId must not take the call over from the agent the page already shows.
	for (const agentId of [...metas].sort()) {
		if (cache.metasRead.has(agentId)) continue;
		const metaFile = path.join(dir, `agent-${agentId}.meta.json`);
		const stamp = fileStamp(metaFile);
		const unnamed = stamp ? `${stamp.size}:${stamp.mtimeMs}` : '';
		if (unnamed && cache.unnamedStamps.get(agentId) === unnamed) continue;
		const toolUseId = textField(objectFields(readJsonCapped(metaFile, META_MAX_BYTES).value)?.toolUseId);
		// A meta still being written has no id yet, and a fork's never does: it is read again once its stamp changes.
		if (!toolUseId) {
			if (unnamed) cache.unnamedStamps.set(agentId, unnamed);
			continue;
		}
		cache.metasRead.add(agentId);
		cache.unnamedStamps.delete(agentId);
		if (!cache.byTool.has(toolUseId)) cache.byTool.set(toolUseId, agentId);
	}
	const agentId = cache.byTool.get(tool) ?? (agent && AGENT_ID_RE.test(agent) ? agent : null);
	if (!agentId || !jsonl.has(agentId)) return null;
	// Read again on every request: `finished` flips when the agent ends.
	const meta = metas.has(agentId) ? metaOf(readJsonCapped(path.join(dir, `agent-${agentId}.meta.json`), META_MAX_BYTES).value) : metaOf(null);
	return { agentId, file: path.join(dir, `agent-${agentId}.jsonl`), meta };
}

/** A regular file's inode, size and mtime, or null when it is none (missing, a symlink): what tells the route whether to read it again. */
export function fileStamp(file: string): { ino: number; size: number; mtimeMs: number } | null {
	try {
		const stat = lstatSync(file);
		return stat.isFile() ? { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs } : null;
	} catch {
		return null;
	}
}
