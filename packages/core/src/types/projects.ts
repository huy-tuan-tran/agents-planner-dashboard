// A project's files (projects/<id>/: project.json, docs/, pending/, pickup/, done/, history.jsonl, trace.jsonl).
// Membership lives on the plan side only: the optional `project` field of a root plan's plan-meta.json (PlanMeta.project).
// See specs/core/plans-and-sessions.md and packages/core/src/storage/projects.ts.

/** active: in use; done: finished (a record kept in the list). */
export type ProjectStatus = 'active' | 'done';

/** projects/<id>/project.json. `session` and `trace` are those of the command that created it. */
export interface ProjectFile {
	id: string;
	title: string;
	status: ProjectStatus;
	/** ISO time of creation. */
	created: string;
	session: string;
	trace: string;
	/** The one project of the data folder that takes improvement proposals from any session (`projects.ts improvements <id>`). */
	takesImprovements?: boolean;
	/** The git repos the project's code lives in (short name, absolute path); exactly one is the home, the repo that holds this data folder. Absent: the home alone. */
	repos?: ProjectRepo[];
	/** Per repo name, the files (relative to that repo) a session reads first. Only for listed repos. */
	context?: Record<string, string[]>;
}

/** One repo of a project: `name` is how a task or review item names it (`--repo <name>`). */
export interface ProjectRepo {
	name: string;
	path: string;
	home?: true;
}

/** createProject's input. Id and title are validated there (it throws the reason), so they may come from a command line. */
export interface CreateProjectOptions {
	id: string;
	title: string | undefined;
	session: string;
	trace: string;
	now?: Date;
}

/** A project under projects/_deleted/: the folder name `<id>-<14 digit stamp>`, its id and the stamp. */
export interface DeletedProject {
	name: string;
	id: string;
	at: string;
}

/** One doc moving with its plan's membership: its name now and in the destination, whether it is archived, and its rewritten file (or null). */
export interface DocMove {
	name: string;
	toName: string;
	archived: boolean;
	/** What the doc records in the destination: `<plan>/<old name>` after a rename, '' when it has (or got back) its own name. */
	movedFrom: string;
	text: string | null;
}

/** Every doc of one plan moving between two docs folders; a project of '' is the plan's own docs/ (packages/core/src/storage/project-docs.ts). */
export interface DocMovePlan {
	plan: string;
	fromProject: string;
	toProject: string;
	fromDir: string;
	toDir: string;
	moves: DocMove[];
}

/** addPlans(): the plans added, the ones already in the project, and their docs moved in. */
export interface PlansAdded {
	added: string[];
	already: string[];
	docMoves: DocMovePlan[];
}

/** movePlan(): the project the plan left, and its docs moved along. */
export interface PlanMoved {
	from: string;
	docMoves: DocMovePlan;
}

/** removePlans(): the plans taken out, and their docs moved back to their own docs/. */
export interface PlansRemoved {
	removed: string[];
	docMoves: DocMovePlan[];
}

/** deleteProject(): the folder it moved to, the plans it took out of the project (they stay, with no project), and their docs moved back. */
export interface ProjectDeletion {
	movedTo: string;
	plans: string[];
	docMoves: DocMovePlan[];
}

/** restoreProject(): the restored id, the plans put back in it with their docs, and the ones left out with the reason. */
export interface ProjectRestore {
	id: string;
	plans: string[];
	skipped: { plan: string; reason: string }[];
	docMoves: DocMovePlan[];
}

/** One line of a project's history.jsonl, as the store writes it (the CLI adds the session and the trace). */
export interface ProjectHistoryRecord {
	at: string;
	project: string;
	change: 'create' | 'add' | 'move-in' | 'move-out' | 'remove' | 'status' | 'title' | 'delete' | 'restore' | 'improvements' | 'repos';
	plan?: string;
	/** status: the old and new status; move-in / move-out: the other project; repos: the repo names before and after, comma separated. */
	from?: string;
	to?: string;
	/** delete / restore: the plans taken out or put back. improvements: the projects that stopped taking proposals. */
	plans?: string[];
	session: string;
	trace: string;
}
