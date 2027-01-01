// Documents (decision docs, reports and explainers are one format: a markdown file with front matter, or an HTML page with the same fields in
// a leading `<!--dashboard ... -->` comment) and the images next to them and to review items. See specs/core/data-and-inbox.md.

import type { HttpError, Result } from './results.ts';

export type DocKind = 'decision' | 'report' | 'explainer';

/**
 * What a doc follows: the plan as a whole, one task (`<plan>:<task>`), no single plan (stored in the data folder's global/), or a project as a
 * whole (stored in projects/<id>/docs/, where the docs of every plan in the project live too).
 */
export type DocTarget = 'plan' | 'task' | 'global' | 'project';

export type DocFormat = 'md' | 'html';

/** A doc as parseDoc reads it. Every field is present ('' or [] when absent). */
export interface Doc {
	/** The file name (`<id>.md` or `<id>.html`). */
	name: string;
	/** The file name without its extension. */
	id: string;
	format: DocFormat;
	title: string;
	kind: DocKind;
	target: DocTarget;
	/** `<plan>:<task>` for a task doc, else ''. */
	task: string;
	/** The plans a global doc is about ([] = every plan); always [] for a plan or task doc. */
	related: string[];
	/** The plan a plan doc follows ('' for any other target). In a plan's own docs/ it is that plan; in a project's docs/ the doc names it. */
	plan: string;
	/** `<plan>/<old name>` when a move into or out of a project renamed the doc, so an old deep link still finds it; else ''. */
	movedFrom: string;
	created: string;
	edited: string;
	session: string;
	trace: string;
	body: string;
	/** A file without the metadata block (written before docs had one): a decision doc on its plan, titled by its id. */
	legacy: boolean;
}

/**
 * How parseDoc reads a file: `plan` is the plan whose folder holds it (a bare `task: <id>` is a task of it), `global` that it is in global/docs,
 * `project` the project whose docs/ holds it (a doc there without a valid target is a project doc).
 */
export interface ParseDocOptions {
	plan?: string;
	global?: boolean;
	project?: string;
}

/** What buildDoc writes. Title, body, kind, target and the task are validated there (it throws the reason). */
export interface DocFields {
	title: string | undefined;
	body: string | undefined;
	format?: DocFormat;
	kind?: string;
	target?: string;
	/** `<plan>:<task>`; needed for target `task`. */
	task?: string;
	/** Plan ids, as a list or "a, b" (global docs only). */
	related?: string | readonly string[];
	/** The plan a plan doc follows, written only for a doc stored in a project's docs/. */
	plan?: string;
	/** `<plan>/<old name>`: the name the doc had before a move renamed it. */
	movedFrom?: string;
	created?: string;
	edited?: string;
	session?: string;
	trace?: string;
}

/** A doc file directly in a docs folder. */
export interface DocFile {
	name: string;
	file: string;
}

/**
 * Where a doc goes (resolveDocTarget): its folder, its normalized task and related plans, the plan a plan doc follows when that must be written
 * in the doc (a project folder holds the docs of several plans), the project whose docs/ holds it ('' otherwise), and `storedOn`: the plan or
 * the project scope (`project:<id>`) whose docs/ holds it ('' for global).
 */
export type DocDestination = Result<{ target: DocTarget; dir: string; task: string; related: string[]; plan: string; project: string; storedOn: string }>;

/** Where the docs of a plan live (docsHomeOf): its project's docs/ while it is in one, else its root plan's own docs/. */
export interface DocsHome {
	dir: string;
	/** The project id, or '' for a plan in no project. */
	project: string;
	/** The root plan id, or the project scope `project:<id>`. */
	storedOn: string;
}

/** What resolveDocTarget is asked: the plan the command runs for (or the project, with `project`), and the target flags as given. */
export interface DocTargetRequest {
	activePlan?: string;
	/** A project id: the doc goes to that project's docs/ (target `project` unless a task is named). */
	project?: string;
	global?: boolean;
	/** `<plan>:<task>`, or a task id of `activePlan`. */
	task?: string;
	related?: string | readonly string[];
}

// --- images ----------------------------------------------------------------------------------------------------------------

/** One image of a review item, as the sidebar's Review lists it. */
export interface AttachmentInfo {
	name: string;
	/** "before-old-pills.png" -> "before: old pills". */
	label: string;
	size: number;
}

/** listAttachments(): item id -> its images (before first, then after, then the rest). */
export type AttachmentListing = Record<string, AttachmentInfo[]>;

/** An image that may be served: its path, MIME type and size. */
export interface ResolvedImage {
	file: string;
	/** The MIME type for its extension (undefined only for an extension outside the allowed image types). */
	type: string | undefined;
	size: number;
}

/** An image lookup: the file, or the HTTP status and message to answer with. */
export type ImageLookup = ResolvedImage | HttpError;

/** Where doc images live: `doc` is a plan's docs folder, `global` the global docs folder (empty when there is none). */
export type AssetKind = 'doc' | 'global';

export type AssetRoots = Partial<Record<AssetKind, string>>;

/** A body image embedLocalImages decided to copy into the item's folder, under `name`. */
export interface EmbeddedCopy {
	from: string;
	name: string;
}

/** embedLocalImages(): the rewritten body, the copies to make and every image name the body now shows. */
export type EmbedResult = Result<{ body: string; copies: EmbeddedCopy[]; referenced: string[] }>;
