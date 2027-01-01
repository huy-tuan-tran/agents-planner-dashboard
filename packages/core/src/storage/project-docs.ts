// Moving a plan's docs when it joins or leaves a project (projects.ts add, move, remove, delete, restore). A plan in a project keeps its docs in
// the project's docs/ (docsHomeOf), so every membership change carries them along:
//   into a project   every doc of the plan's own docs/ (archived ones too), except the generated Plan view; a plan doc then names its plan
//   out of one       the docs about the plan: plan docs of it and task docs of it or of its sub plans; the project's own docs stay
// Each doc keeps its images (<stem>.assets/) and its history (<stem>.history/). A name already taken in the destination gets `-<plan id>` and
// records `movedFrom: <plan>/<old name>`, so an old deep link still finds it; a doc moving back out gets its old name again when it is free.
// A doc with an open comment does not move: the move is refused until the comment is answered. Planning checks everything and writes nothing.

import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import type { Doc, ParseDocOptions } from '../types/docs.ts';
import type { DocMove, DocMovePlan } from '../types/projects.ts';
import type { Result } from '../types/results.ts';
import { assetsFolder } from './attachments.ts';
import { foldComments } from './comments-core.ts';
import { PLAN_VIEW_NAME, docFiles, docIsAbout, planDocsDir, projectDocsDir } from './doc-store.ts';
import { buildDoc, checkDocName, docFormat, docStem, parseDoc } from './docs-core.ts';
import { writeFileAtomic } from './fs-safe.ts';
import { projectDir } from './locations.ts';
import { planPaths } from './plans.ts';
import { plansOwnedBy } from './subplans.ts';

const ARCHIVE = 'archive';

const readText = (file: string): string => {
	try {
		return readFileSync(file, 'utf8');
	} catch {
		return '';
	}
};

/** The open comments of a comments file, as the doc names they are on (`report:<id>` counts as the doc of that id). */
function openCommentDocs(file: string): Set<string> {
	return new Set(foldComments(readText(file)).filter((comment) => comment.status === 'open').map((comment) => comment.doc));
}

// DOC_NAME_RE allows a stem of 100 characters at most.
const DOC_STEM_MAX = 100;

/** `<stem>-<plan>.<ext>`, the stem shortened so the name still fits DOC_NAME_RE (a doc the CLIs and the server would otherwise skip). */
const suffixedName = (stem: string, plan: string, ext: string): string => `${stem.slice(0, DOC_STEM_MAX - plan.length - 1)}-${plan}.${ext}`;

/** A stem is taken in a docs folder when a doc of it (md or html), its images or its history exist there or in its archive. */
function stemTaken(dir: string, stem: string, reserved: ReadonlySet<string>): boolean {
	if (reserved.has(stem)) return true;
	return [dir, path.join(dir, ARCHIVE)].some((folder) => ['md', 'html'].some((ext) => existsSync(path.join(folder, `${stem}.${ext}`))) || existsSync(path.join(folder, assetsFolder(stem))) || existsSync(path.join(folder, `${stem}.history`)));
}

/** The docs of a folder (and of its archive), parsed as that folder reads them. */
function docsIn(dir: string, opts: ParseDocOptions): { doc: Doc; archived: boolean }[] {
	return [false, true].flatMap((archived) =>
		docFiles(archived ? path.join(dir, ARCHIVE) : dir).flatMap(({ name, file }) => {
			const doc = parseDoc(name, readText(file), opts);
			return doc ? [{ doc, archived }] : [];
		}),
	);
}

/**
 * Plans moving the docs of root plan `plan` from `fromProject` to `toProject` ('' for the plan's own docs/). Writes nothing. `reserved` holds the
 * stems other plans moving into the same folder in the same change already took (it is added to).
 * -> the plan, or the reasons it is refused (a doc with an open comment, a name taken twice over).
 */
export function planDocMoves(base: string, plan: string, fromProject: string, toProject: string, reserved: Set<string> = new Set()): Result<DocMovePlan> {
	const fromDir = fromProject ? projectDocsDir(base, fromProject) : planDocsDir(base, plan);
	const toDir = toProject ? projectDocsDir(base, toProject) : planDocsDir(base, plan);
	const opts: ParseDocOptions = fromProject ? { project: fromProject } : { plan };
	const family = plansOwnedBy(base, plan);
	const moving = docsIn(fromDir, opts).filter(({ doc, archived }) => (fromProject ? docIsAbout(doc, family) : archived || doc.name !== PLAN_VIEW_NAME));
	// A comment on a plan or task doc is written in the plan's comments file; one made on the project page may be in the project's.
	const open = new Set([...openCommentDocs(planPaths(base, plan).commentsPath), ...[fromProject, toProject].filter(Boolean).flatMap((id) => [...openCommentDocs(path.join(projectDir(base, id), 'comments.jsonl'))])]);
	const errors: string[] = [];
	const moves: DocMove[] = [];
	for (const { doc, archived } of moving) {
		if (open.has(doc.name) || open.has(`report:${doc.id}`)) {
			errors.push(`doc ${doc.name} has an open comment: answer it (close.ts resolve|reject <comment id> --plan ${plan}) before the plan's docs move`);
			continue;
		}
		const ext = docFormat(doc.name);
		// Back out of a project, a renamed doc takes its old name again when that is free, and only a name of its own format: movedFrom is text
		// in the file, and an .md doc must never come back as an .html page.
		const [movedPlan, oldName] = doc.movedFrom.split('/');
		const oldNameFits = Boolean(oldName) && docFormat(oldName) === doc.format && !checkDocName(oldName);
		const wanted = !toProject && movedPlan === plan && oldName && oldNameFits && !stemTaken(toDir, docStem(oldName), reserved) ? oldName : doc.name;
		const toName = stemTaken(toDir, docStem(wanted), reserved) ? suffixedName(docStem(wanted), plan, ext) : wanted;
		if (checkDocName(toName)) {
			errors.push(`doc ${doc.name}: it would be named ${toName}, which is not a valid doc name: rename it first (docs.ts retarget or remove)`);
			continue;
		}
		if (stemTaken(toDir, docStem(toName), reserved)) {
			errors.push(`doc ${doc.name}: both ${doc.name} and ${toName} are taken in the destination: rename one first (docs.ts retarget or remove)`);
			continue;
		}
		reserved.add(docStem(toName));
		// Its old name back: no longer moved. The same name: as it was. A new name: the one the plan page knew it by.
		const movedFrom = wanted !== doc.name ? '' : toName === doc.name ? doc.movedFrom : `${plan}/${doc.name}`;
		// Into a project a plan doc names its plan; a legacy file (no metadata) gets its metadata written once, as a plan doc of this plan.
		const becomesPlanDoc = Boolean(toProject) && (doc.target === 'plan' || doc.legacy);
		const needsText = becomesPlanDoc || movedFrom !== doc.movedFrom;
		const text = needsText
			? buildDoc({ title: doc.title, body: doc.body.trim() || '(empty)', format: doc.format, kind: doc.kind, target: becomesPlanDoc ? 'plan' : doc.target, task: doc.task, related: doc.related, plan: becomesPlanDoc ? plan : toProject && doc.target === 'plan' ? doc.plan : '', movedFrom, created: doc.created || new Date().toISOString(), edited: doc.edited, session: doc.session, trace: doc.trace })
			: null;
		moves.push({ name: doc.name, toName, archived, movedFrom, text });
	}
	if (errors.length) return { ok: false, error: errors.join('\n') };
	return { ok: true, plan, fromProject, toProject, fromDir, toDir, moves };
}

/**
 * Plans moving an umbrella plan's docs into the project it becomes (`projects.ts adopt`): its own docs/ (archived ones too, the Plan view apart).
 * Its plan docs, its own task docs and its legacy files become project docs; a task doc of one of its sub plans stays a task doc of that plan,
 * which joins the project. Each records `movedFrom: <umbrella>/<name>`. Writes nothing; the caller points `fromDir` at the umbrella's docs/ as
 * they are when it applies the plan (the umbrella is moved to plans/_deleted/ first).
 */
export function planAdoptionDocMoves(base: string, umbrella: string, project: string, subplans: readonly string[]): Result<DocMovePlan> {
	const fromDir = planDocsDir(base, umbrella);
	const toDir = projectDocsDir(base, project);
	const open = openCommentDocs(planPaths(base, umbrella).commentsPath);
	const errors: string[] = [];
	const moves: DocMove[] = [];
	for (const { doc, archived } of docsIn(fromDir, { plan: umbrella }).filter((entry) => entry.archived || entry.doc.name !== PLAN_VIEW_NAME)) {
		if (open.has(doc.name) || open.has(`report:${doc.id}`)) {
			errors.push(`doc ${doc.name} has an open comment: answer it (close.ts resolve|reject <comment id> --plan ${umbrella}) first`);
			continue;
		}
		const ofSubplan = doc.target === 'task' && subplans.includes(doc.task.split(':')[0] ?? '');
		const text = buildDoc({ title: doc.title, body: doc.body.trim() || '(empty)', format: doc.format, kind: doc.kind, target: ofSubplan ? 'task' : 'project', task: ofSubplan ? doc.task : '', movedFrom: `${umbrella}/${doc.name}`, created: doc.created || new Date().toISOString(), edited: doc.edited, session: doc.session, trace: doc.trace });
		moves.push({ name: doc.name, toName: doc.name, archived, movedFrom: `${umbrella}/${doc.name}`, text });
	}
	if (errors.length) return { ok: false, error: errors.join('\n') };
	return { ok: true, plan: umbrella, fromProject: '', toProject: project, fromDir, toDir, moves };
}

/** A plan of no moves (a sub plan's field, a project folder that is gone). */
export const noDocMoves = (plan: string, fromProject: string, toProject: string): DocMovePlan => ({ plan, fromProject, toProject, fromDir: '', toDir: '', moves: [] });

/** How applyDocMoves renames a file or folder (a test replaces it to make one step fail). */
export type RenameStep = (from: string, to: string) => void;

/**
 * Applies a plan of planDocMoves: each doc with its images and history, then its new metadata. All or nothing: when a step fails, every doc moved
 * so far is put back as it was (its file, images, history and text) before the error is thrown. -> the undo of the whole move, for a caller
 * whose next step fails (writing the membership after the docs moved).
 */
export function applyDocMoves({ fromDir, toDir, moves }: DocMovePlan, { rename = renameSync }: { rename?: RenameStep } = {}): () => void {
	const undo: (() => void)[] = [];
	const rollback = () => {
		for (const step of undo.splice(0).reverse()) {
			try {
				step();
			} catch {
				// best effort: the rest is still put back
			}
		}
	};
	try {
		for (const { name, toName, archived, text } of moves) {
			const from = archived ? path.join(fromDir, ARCHIVE) : fromDir;
			const to = archived ? path.join(toDir, ARCHIVE) : toDir;
			mkdirSync(to, { recursive: true });
			const [stem, toStem] = [docStem(name), docStem(toName)];
			// Planned against the folder as it was: never replace a file that appeared since (a rename would overwrite it).
			if (existsSync(path.join(to, toName))) throw new Error(`docs/${toName} appeared in the destination while the docs moved: move ${name} by hand`);
			rename(path.join(from, name), path.join(to, toName));
			undo.push(() => renameSync(path.join(to, toName), path.join(from, name)));
			// Images sit next to the file (in archive/ for an archived doc); the history stays in the docs folder itself.
			for (const [source, target] of [[path.join(from, assetsFolder(stem)), path.join(to, assetsFolder(toStem))], [path.join(fromDir, `${stem}.history`), path.join(toDir, `${toStem}.history`)]] as const) {
				if (!existsSync(source) || existsSync(target)) continue;
				rename(source, target);
				undo.push(() => renameSync(target, source));
			}
			if (text !== null) {
				const before = readFileSync(path.join(to, toName), 'utf8');
				writeFileAtomic(path.join(to, toName), text);
				undo.push(() => writeFileAtomic(path.join(to, toName), before));
			}
		}
	} catch (err) {
		rollback();
		throw err;
	}
	return rollback;
}
