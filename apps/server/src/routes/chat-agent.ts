// GET /api/chat-agent?plan=<id>|project=<id>&tool=<Agent call id>[&agent=<agent id>][&session=<peer session>][&since=<rev>&epoch=<epoch>]: the
// rows of one subagent of the page's chat session (or of a linked peer session), read from the subagent's own transcript file, read only. The
// request names ids, never a path; the file is found by apps/server/src/subagents.ts. It is not one of the chat engine's routes and sends nothing.

import { SESSION_ID_RE, transcriptPath } from '@agent-planner/core/storage/sessions.ts';
import type { DashboardContext } from '../context.ts';
import { sendJson } from '../http.ts';
import { AGENT_ID_RE, ChatRowLog, withImageDataCap } from '../chat-rows.ts';
import { pageFromQuery, unknownPage } from '../page-ref.ts';
import { fileStamp, findAgentFile } from '../subagents.ts';
import { readTranscriptAppended } from '../transcript.ts';
import type { ChatAgentReply } from '../types.ts';
import { sessionIdOf } from '../page-session.ts';
import { peerSessionTranscript } from '../addons/installed.ts';
import type { ServerResponse } from 'node:http';

const TOOL_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const AGENT_LOGS_KEPT = 8;

/** What this server has read of one subagent file. The least recently asked for goes first past the cap. */
export interface AgentLog {
	log: ChatRowLog;
	epoch: string;
	/** Where the next read continues, and the file as last read: a new inode or a smaller size means the file was replaced or truncated. */
	offset: number;
	ino: number | null;
	size: number;
	mtimeMs: number;
	cut: boolean;
}

const SERVER_EPOCH = Math.random().toString(16).slice(2, 10);

function agentLogOf(ctx: DashboardContext, key: string): AgentLog {
	const kept = ctx.agentLogs.logs.get(key);
	ctx.agentLogs.logs.delete(key);
	ctx.agentLogs.created += 1;
	const entry = kept ?? { log: new ChatRowLog(undefined, { sidechain: true }), epoch: `${SERVER_EPOCH}-${ctx.agentLogs.created}`, ino: null, size: 0, mtimeMs: 0, offset: 0, cut: false };
	ctx.agentLogs.logs.set(key, entry);
	for (const oldest of ctx.agentLogs.logs.keys()) {
		if (ctx.agentLogs.logs.size <= AGENT_LOGS_KEPT) break;
		ctx.agentLogs.logs.delete(oldest);
	}
	return entry;
}

export function handleChatAgent(ctx: DashboardContext, res: ServerResponse, url: URL): void {
	const query = url.searchParams;
	const tool = query.get('tool') ?? '';
	const agent = query.get('agent');
	if (!TOOL_ID_RE.test(tool)) return sendJson(res, 400, { error: 'tool must be the id of an Agent call' });
	if (agent !== null && !AGENT_ID_RE.test(agent)) return sendJson(res, 400, { error: 'agent is not a subagent id' });
	const peerSession = query.get('session');
	if (peerSession !== null && !SESSION_ID_RE.test(peerSession)) return sendJson(res, 400, { error: 'session is not a session id' });
	const page = pageFromQuery(ctx, query);
	if (!page) return sendJson(res, 404, { error: unknownPage({ plan: query.get('plan'), project: query.get('project') }) });
	const sessionId = peerSession ?? sessionIdOf(ctx, page.id, page.project);
	const transcript = !sessionId ? null : peerSession ? peerSessionTranscript(page, peerSession) : transcriptPath(sessionId);
	if (!sessionId || !transcript || !SESSION_ID_RE.test(sessionId)) return sendJson(res, 404, { error: 'no transcript for this session' });
	const found = findAgentFile(transcript, sessionId, { tool, ...(agent !== null && { agent }) });
	if (!found) return sendJson(res, 404, { error: 'no transcript for this agent yet' });

	const stamp = fileStamp(found.file);
	if (!stamp) return sendJson(res, 404, { error: 'this agent transcript could not be read' });
	let entry = agentLogOf(ctx, found.file);
	// A replaced or truncated file starts a fresh log and epoch, so the page resets instead of keeping rows the file no longer has.
	if (entry.ino !== null && (entry.ino !== stamp.ino || stamp.size < entry.size)) {
		ctx.agentLogs.logs.delete(found.file);
		entry = agentLogOf(ctx, found.file);
	}
	if (entry.ino === null || stamp.size !== entry.size || stamp.mtimeMs !== entry.mtimeMs) {
		const appended = readTranscriptAppended(found.file, entry.offset);
		// A refused read is tried again on the next request.
		if (appended.refused || appended.missing) return sendJson(res, 404, { error: 'this agent transcript could not be read' });
		for (const line of appended.lines) entry.log.ingestLine(line);
		entry.offset = appended.nextOffset;
		entry.cut ||= appended.cut;
		entry.ino = appended.ino;
		entry.size = appended.size;
		entry.mtimeMs = appended.mtimeMs;
	}
	const since = Number(query.get('since'));
	const reset = (query.get('epoch') ?? '') !== entry.epoch;
	const rows = reset ? entry.log.rows() : entry.log.since(Number.isInteger(since) && since > 0 ? since : 0);
	const reply: ChatAgentReply = { agentId: found.agentId, meta: found.meta, epoch: entry.epoch, reset, rows: withImageDataCap(rows), cut: entry.cut };
	return sendJson(res, 200, reply);
}
