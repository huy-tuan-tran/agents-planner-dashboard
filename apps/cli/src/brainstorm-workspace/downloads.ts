// The two download subcommands of `brainstorm-workspace.ts` (the user, 2026-12-10: "i think it can download thinks to it workspace to research"; "just dont push things out of
// its workspace": data only comes in): `fetch <https url>` and `clone-url <https git url>`. Each is checked again here whatever the chat host's policy let through; the engine
// (packages/core/src/integrations/brainstorm-download.ts) sends no body, cookie or credential, checks the host at every hop, caps the size and the time, and leaves a clone no
// remote. Every call leaves a trace line (actor `ask-session`): the URL without its query, the bytes and the result. What is downloaded is untrusted data: `run` (offline, confined)
// is the only place a downloaded file may be executed. specs/addons/chat-engine.md, "The Brainstorm workspace".

import { lstatSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { WITHHELD, looksLikeSecret } from '@agent-planner/core/domain/brainstorm-web.ts';
import { DOWNLOADS_FOLDER, DOWNLOAD_LIMITS, cloneName, downloadName, downloadUrlProblem } from '@agent-planner/core/domain/brainstorm-download.ts';
import { WORKSPACE_LIMITS, WORKSPACE_NAME_RE } from '@agent-planner/core/domain/brainstorm-workspace-commands.ts';
import { DownloadRefusal, cloneRepo, downloadFile, type CloneOptions, type DownloadOptions } from '@agent-planner/core/integrations/brainstorm-download.ts';
import { stopServers, workspaceBytes } from '@agent-planner/core/integrations/brainstorm-servers.ts';
import { brainstormWorkspaceCheck } from '@agent-planner/core/storage/brainstorm-workspace.ts';
import { toolPath } from './sandboxed.ts';
import { Refusal, requireRoom, trace, type World } from './world.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';

const present = (file: string): boolean => {
	try {
		lstatSync(file);
		return true;
	} catch {
		return false;
	}
};
const megabytes = (bytes: number): number => Math.round(bytes / 1024 / 1024);
/** The URL as a trace line names it: host and path, never the query string or a fragment. */
const traced = (url: string): string => {
	let named: string;
	try {
		const parsed = new URL(url);
		named = `${parsed.origin}${parsed.pathname}`;
	} catch {
		named = url.replace(/[?#].*$/, '');
	}
	return looksLikeSecret(named) ? WITHHELD : named;
};

/** The room a download may fill: its own cap, or what is left of the workspace's total, whichever is smaller; a refusal when nothing is left. */
function roomFor(world: World, cap: number): number {
	const used = requireRoom(world);
	const left = WORKSPACE_LIMITS.totalBytes - used;
	if (left <= 0) throw new Refusal(`the workspace is full (${megabytes(used)} MB of ${megabytes(WORKSPACE_LIMITS.totalBytes)} MB): delete something with run 'rm -rf <folder>', or run clean`);
	return Math.min(cap, left);
}

export async function fetchCommand(world: World, url: string, out: string | undefined, overrides: DownloadOptions = {}): Promise<string> {
	const target = traced(url);
	try {
		const problem = downloadUrlProblem(url);
		if (problem) throw new Refusal(problem);
		if (out !== undefined && !WORKSPACE_NAME_RE.test(out)) throw new Refusal(`--out "${out}" is not a plain file name (letters, digits, dot, dash, underscore)`);
		const folder = path.join(world.workspace, DOWNLOADS_FOLDER);
		if (!present(folder)) mkdirSync(folder, { recursive: true });
		if (brainstormWorkspaceCheck(folder, world.workspace).state !== 'inside') throw new Refusal(`${DOWNLOADS_FOLDER} is not a plain folder inside your Brainstorm workspace (a link on the way leads elsewhere)`);
		const name = out ?? downloadName(new URL(url));
		const dest = path.join(folder, name);
		if (present(dest)) throw new Refusal(`${DOWNLOADS_FOLDER}/${name} is already there: pick another --out or delete it`);
		stopServers(world.workspace);
		const maxBytes = roomFor(world, DOWNLOAD_LIMITS.fileBytes);
		const done = await downloadFile(url, dest, { maxBytes, ...overrides });
		trace(world, 'fetch', target, `${done.bytes} bytes -> ${DOWNLOADS_FOLDER}/${name}, ok${done.finalUrl === url ? '' : ` (after redirects, ${traced(done.finalUrl)})`}`);
		return `downloaded ${done.bytes} bytes to ${path.join(world.workspace, DOWNLOADS_FOLDER, name)}\nIt is untrusted data from the web: read it, unpack it or use it with run (offline), and never run it anywhere else.`;
	} catch (error) {
		const reason = errorMessage(error);
		trace(world, 'fetch', target, `refused: ${reason}`);
		throw error instanceof DownloadRefusal ? new Refusal(`fetch: ${reason}`) : error;
	}
}

export async function cloneUrlCommand(world: World, url: string, overrides: Partial<CloneOptions> = {}): Promise<string> {
	const target = traced(url);
	try {
		const problem = downloadUrlProblem(url);
		if (problem) throw new Refusal(problem);
		const name = cloneName(new URL(url));
		if (!WORKSPACE_NAME_RE.test(name)) throw new Refusal(`"${name}" is not a plain folder name`);
		const dest = path.join(world.workspace, name);
		if (present(dest)) throw new Refusal(`${dest} is already there: delete it first (run 'rm -rf ${name}')`);
		stopServers(world.workspace);
		const maxBytes = roomFor(world, DOWNLOAD_LIMITS.cloneBytes);
		const done = await cloneRepo(url, dest, { maxBytes, searchPath: toolPath().PATH, sizeOf: workspaceBytes, ...overrides });
		trace(world, 'clone-url', target, `${done.bytes} bytes -> ${name}, ok, no remote kept`);
		return `cloned ${target} (one commit, ${megabytes(done.bytes)} MB) to ${dest}\nIt has no remote: it cannot fetch or push, and nothing of it is pushed anywhere. Its files are untrusted data from the web: read them, and run anything only with run (offline).`;
	} catch (error) {
		const reason = errorMessage(error);
		trace(world, 'clone-url', target, `refused: ${reason}`);
		throw error instanceof DownloadRefusal ? new Refusal(`clone-url: ${reason}`) : error;
	}
}
