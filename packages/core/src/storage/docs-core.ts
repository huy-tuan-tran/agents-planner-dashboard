// Pure helpers for documents: decision docs, reports and explainers are one format. A doc is one markdown file (a small front matter
// block, then the body) or one HTML file (the same fields in a leading `<!--dashboard ... -->` comment, then the page).
//
// Every doc has a target, the thing it follows:
//   plan     the plan as a whole. Always a ROOT plan: a sub plan keeps no plan docs of its own, they live with its root plan.
//   task     one task, written `<plan>:<task>` (the plan may be a sub plan of the plan that stores the doc).
//   global   no single plan: a one-time doc (no related plans) or a doc about several plans (`related`). Stored in the data folder's global/.
//   project  a project as a whole. Stored in projects/<id>/docs/, which also holds the plan and task docs of every plan in the project: there a
//            plan doc names its plan (`plan: <id>`), since the folder no longer says which.
// A file without the block (a doc written before docs had metadata) is a decision doc on its plan (on its project, in a project's folder),
// titled by its file name. A doc a move renamed records `movedFrom: <plan>/<old name>`, so an old deep link still finds it.

import type { Doc, DocFields, DocFormat, DocKind, DocTarget, ParseDocOptions } from '../types/docs.ts';
import { splitFrontMatter, splitHtmlMeta } from './front-matter.ts';
import { slugify } from './pending-core.ts';
import { PLAN_ID_RE, SUBPLAN_TASK_RE } from './plans.ts';
import { parseTaskRef } from './subplans.ts';

export const DOC_KINDS: readonly DocKind[] = ['decision', 'report', 'explainer'];
export const DOC_TARGETS: readonly DocTarget[] = ['plan', 'task', 'global', 'project'];
export const isDocKind = (value: unknown): value is DocKind => DOC_KINDS.some((kind) => kind === value);
export const isDocTarget = (value: unknown): value is DocTarget => DOC_TARGETS.some((target) => target === value);
export const DOC_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(md|html)$/;
export const DOC_MAX_BYTES = 256 * 1024;
// A self-contained HTML page can carry images as data: URIs, so it gets a larger cap.
export const DOC_HTML_MAX_BYTES = 1024 * 1024;
// `movedFrom`: the plan page the doc was on and its name there.
export const MOVED_FROM_RE = /^[a-z0-9][a-z0-9-]{1,39}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(md|html)$/;

export const docFormat = (name: unknown): DocFormat => (String(name).endsWith('.html') ? 'html' : 'md');
export const docStem = (name: unknown): string => String(name).replace(/\.(md|html)$/, '');
export const docMaxBytes = (format: string): number => (format === 'html' ? DOC_HTML_MAX_BYTES : DOC_MAX_BYTES);

export function checkDocName(name: unknown): string | null {
	if (!DOC_NAME_RE.test(String(name))) return 'the doc name must be a plain file name ending in .md or .html (letters, digits, . _ -, starting with a letter or digit), no folders';
	return null;
}

/** <yyyymmdd>-<hhmm>-<slug>: sortable, self-describing, a valid file stem. */
export function makeDocId({ title, now = new Date() }: { title: string | undefined; now?: Date }): string {
	const stamp = now.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
	return `${stamp}-${slugify(title) || 'doc'}`;
}

/** A task written as "<plan>:<task>", or as a bare task id of `plan`. -> "<plan>:<task>" or ''. */
export function normalizeTaskRef(text: unknown, plan = ''): string {
	const value = String(text ?? '').trim();
	if (parseTaskRef(value)) return value;
	return plan && SUBPLAN_TASK_RE.test(value) ? `${plan}:${value}` : '';
}

/** "a, b,a" -> ['a', 'b']: valid plan ids only, in order, once each. */
export function parseRelated(text: unknown): string[] {
	const list = Array.isArray(text) ? text : String(text ?? '').split(',');
	return [...new Set(list.map((entry) => String(entry).trim()).filter((entry) => PLAN_ID_RE.test(entry)))];
}

const oneLine = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();

export function buildDoc({ title, body, format = 'md', kind = 'decision', target = 'plan', task = '', related = [], plan = '', movedFrom = '', created = new Date().toISOString(), edited = '', session = '', trace = '' }: DocFields): string {
	const cleanTitle = oneLine(title).slice(0, 200);
	if (!cleanTitle) throw new Error('title is required');
	const text = String(body ?? '').trim();
	if (!text) throw new Error('body is empty');
	if (!isDocKind(kind)) throw new Error(`kind must be one of ${DOC_KINDS.join(', ')}`);
	if (!isDocTarget(target)) throw new Error(`target must be one of ${DOC_TARGETS.join(', ')}`);
	if (target === 'task' && !parseTaskRef(task)) throw new Error('a task doc needs its task as <plan>:<task>');
	if (plan && (target !== 'plan' || !PLAN_ID_RE.test(plan))) throw new Error('only a plan doc names its plan, as a plan id');
	if (movedFrom && !MOVED_FROM_RE.test(movedFrom)) throw new Error('movedFrom must be <plan>/<doc name>');
	const relatedList = target === 'global' ? parseRelated(related) : [];
	const fields = [
		`title: ${cleanTitle}`,
		`kind: ${kind}`,
		`target: ${target}`,
		plan ? `plan: ${plan}` : '',
		target === 'task' ? `task: ${task}` : '',
		relatedList.length ? `related: ${relatedList.join(', ')}` : '',
		movedFrom ? `movedFrom: ${movedFrom}` : '',
		`created: ${created}`,
		edited ? `edited: ${edited}` : '',
		session ? `session: ${oneLine(session)}` : '',
		trace ? `trace: ${oneLine(trace)}` : '',
	].filter(Boolean).join('\n');
	// `--` inside an HTML comment would end it early.
	if (format === 'html') return `<!--dashboard\n${fields.replace(/-{2,}/g, '-')}\n-->\n${text}\n`;
	return `---\n${fields}\n---\n\n${text}\n`;
}

/**
 * name + file text -> the doc, or null for a name that is not a doc file.
 *   plan     the plan whose folder holds the file: a bare `task: <id>` (the old report field) is read as a task of it, and a plan doc follows it
 *   global   the file is in the global docs folder: a doc without a target there is a global doc
 *   project  the project whose folder holds the file: a doc without a target there, or a plan doc that names no plan, is a project doc
 * A `project` target outside a project's folder reads as a plan doc of the folder's plan.
 */
export function parseDoc(name: string, raw: string, { plan = '', global = false, project = '' }: ParseDocOptions = {}): Doc | null {
	if (checkDocName(name)) return null;
	const format = docFormat(name);
	const id = docStem(name);
	const parts = format === 'html' ? splitHtmlMeta(String(raw)) : splitFrontMatter(String(raw));
	const title = parts?.fields.title;
	const folderTarget: DocTarget = global ? 'global' : project ? 'project' : 'plan';
	if (!parts || !title) {
		return { name, id, format, title: id, kind: 'decision', target: folderTarget, task: '', related: [], plan: folderTarget === 'plan' ? plan : '', movedFrom: '', created: '', edited: '', session: '', trace: '', body: String(raw), legacy: true };
	}
	const { fields, body } = parts;
	const task = normalizeTaskRef(fields.task, plan);
	let target: DocTarget = isDocTarget(fields.target) ? fields.target : task ? 'task' : folderTarget;
	if (target === 'task' && !task) target = folderTarget;
	if (target === 'project' && !project) target = folderTarget;
	// In a project's folder a plan doc names its plan; anywhere else it follows the folder's plan.
	const namedPlan = typeof fields.plan === 'string' && PLAN_ID_RE.test(fields.plan) ? fields.plan : '';
	const docPlan = target === 'plan' ? (project ? namedPlan : plan || namedPlan) : '';
	if (target === 'plan' && project && !docPlan) target = 'project';
	return {
		name,
		id,
		format,
		title,
		kind: isDocKind(fields.kind) ? fields.kind : 'decision',
		target,
		task: target === 'task' ? task : '',
		related: target === 'global' ? parseRelated(fields.related) : [],
		plan: docPlan,
		movedFrom: typeof fields.movedFrom === 'string' && MOVED_FROM_RE.test(fields.movedFrom) ? fields.movedFrom : '',
		created: fields.created || '',
		edited: fields.edited || '',
		session: fields.session || '',
		trace: fields.trace || '',
		body,
		legacy: false,
	};
}

/** Is a global doc (or the shared review item of one) meant for this plan? No related plans means every plan; a sub plan also sees its root plan's. */
export const visibleToPlan = (related: readonly string[], planId: string, rootId: string = planId): boolean => related.length === 0 || related.includes(planId) || related.includes(rootId);

/** A doc's title from its markdown: the first `# heading`, else ''. */
export function headingTitle(markdown: unknown): string {
	return /^#\s+(.+)$/m.exec(String(markdown))?.[1]?.trim().slice(0, 200) ?? '';
}
