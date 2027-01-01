// The message "Send to agent now" types into the main session: the user's own note, preceded by where it was written and how to look at that place,
// so the main session does not have to guess. Every piece comes from a target the server recognised (isKnownTarget) and is cleaned to one line;
// titles and quotes are shortened. Pure: the server passes the plan's (or the project's) data in.
import { PLAN_TARGET_RE } from '@agent-planner/core/storage/comments-core.ts';
import { projectOfScope } from '@agent-planner/core/storage/locations.ts';
import { cleanChatText } from './main-session-io.ts';
import type { Finding, StateTask } from '@agent-planner/core/types/plans.ts';
import type { InboxItem, ListedDoc, PlanDocFile } from './types.ts';

/** The parts of a plan runtime (or a project's: `project` is then its id) a note's place is described from. */
export interface NotePlan {
	id: string;
	project?: string;
	planDoc?: Pick<PlanDocFile, 'path' | 'content'> | null;
	pending: readonly Pick<InboxItem, 'id' | 'status' | 'title'>[];
	state: { tasks: readonly Pick<StateTask, 'id' | 'title'>[]; findings: readonly Pick<Finding, 'title'>[] };
	docs: readonly (Pick<ListedDoc, 'id' | 'name' | 'kind' | 'title'> & Partial<Pick<ListedDoc, 'storedOn'>>)[];
}

/** -> { label, where } for a known `doc` target of this plan. */
export function placeOf(doc: string, plan: NotePlan): { label: string; where: string } {
	const planId = plan.id;
	const folder = plan.project ? `projects/${plan.project}` : `plans/${planId}`;
	const scopeFlag = plan.project ? `--project ${plan.project}` : `--plan ${planId}`;
	// The plan document's targets: plan:file (the whole document), plan:L<n> and plan:L<n>-<m> (its source lines).
	const lines = PLAN_TARGET_RE.exec(doc);
	if (lines) {
		const file = plan.planDoc?.path ?? 'the plan markdown';
		if (lines[1]) return { label: 'the whole plan document', where: file };
		const start = Number(lines[2]);
		const end = lines[3] ? Number(lines[3]) : start;
		const first = plan.planDoc?.content.split('\n')[start - 1]?.trim();
		return { label: `plan line${end > start ? `s ${start}-${end}` : ` ${start}`}${first ? ` ("${cleanChatText(first, 100)}")` : ''}`, where: `${file}, line${end > start ? `s ${start}-${end}` : ` ${start}`}` };
	}
	if (doc.startsWith('pending:')) {
		const id = doc.slice('pending:'.length);
		const item = plan.pending.find((entry) => entry.id === id);
		const dir = item?.status === 'done' ? 'done' : item?.status === 'pickup' ? 'pickup' : 'pending';
		return { label: `review item ${id}${item?.title ? ` ("${cleanChatText(item.title, 100)}")` : ''}${item ? `, now in ${item.status === 'done' ? 'Archived' : item.status === 'pickup' ? 'Ready for pickup' : 'Pending review'}` : ''}`, where: `pending.ts ${scopeFlag} list  (file ${folder}/${dir}/${id}.md)${item?.status === 'pending' ? `. It is still in Pending review: change it in place with pending.ts ${scopeFlag} edit ${id} --body-file <path> --trace new (the same item: it keeps its id, link and comments)` : ''}` };
	}
	const task = /^state:tasks:(.+)$/.exec(doc);
	if (task) {
		const found = plan.state.tasks.find((entry) => String(entry.id) === task[1]);
		return { label: `task ${task[1]}${found?.title ? ` ("${cleanChatText(found.title, 100)}")` : ''}`, where: `plan.ts ${scopeFlag} show ${task[1]}  (the Task board row, ${folder}/state.json)` };
	}
	const finding = /^state:findings:(\d+)$/.exec(doc);
	if (finding) {
		const found = plan.state.findings[Number(finding[1])];
		return { label: `finding #${finding[1]}${found?.title ? ` ("${cleanChatText(found.title, 100)}")` : ''}`, where: `${folder}/state.json, findings[${finding[1]}]` };
	}
	// `report:<id>` is how a comment named a report before reports became docs.
	const name = doc.startsWith('report:') ? (plan.docs.find((entry) => entry.id === doc.slice('report:'.length))?.name ?? doc.slice('report:'.length)) : doc;
	const found = plan.docs.find((entry) => entry.name === name);
	// A plan in a project keeps its docs in the project's folder.
	const storedOnProject = plan.project || projectOfScope(found?.storedOn);
	const where = storedOnProject ? `docs.ts --project ${storedOnProject} show ${name}  (file projects/${storedOnProject}/docs/${name})` : `docs.ts --plan ${planId} show ${name}  (file ${folder}/docs/${name})`;
	return { label: `${found?.kind === 'report' ? 'report' : 'doc'} ${name}${found?.title ? ` ("${cleanChatText(found.title, 100)}")` : ''}`, where };
}

/** The one-line message. `block`/`row` are integers or null; `quote` is already cleaned and short. */
export function directNoteMessage({ plan, doc, block, row, whole, quote, text, nonce, commentId }: { plan: NotePlan; doc: string; block: number | null; row: number | null | undefined; whole: boolean; quote: string; text: string; nonce: string; commentId?: string }): string {
	const { label, where } = placeOf(doc, plan);
	const scopeFlag = plan.project ? `--project ${plan.project}` : `--plan ${plan.id}`;
	// The note is saved as a comment (kind direct), and the answer belongs under it: `comments.ts reply` threads it there, so the user reads it below the note.
	const answer = commentId ? ` Comment ${commentId}: answer it by running comments.ts ${scopeFlag} reply ${commentId} "<your answer>" --session <your session id> (the user reads the reply under their note; keep it short).` : '';
	const spot = whole ? 'the whole thing' : [block !== null && !/^(state|plan):/.test(doc) ? `block ${block}` : '', row !== null && row !== undefined ? `row ${row}` : ''].filter(Boolean).join(', ');
	return `Direct note from the user (${plan.project ? `project ${plan.project}` : `plan ${plan.id}`}) on ${label}. Look at: ${where}.${spot ? ` Place: ${spot}.` : ''}${quote ? ` Selected text: "${quote}".` : ''} ${text ? `Note: ${text}` : 'The user sent it without a note: look at it and act on what it asks.'}${answer} ${nonce}`;
}
