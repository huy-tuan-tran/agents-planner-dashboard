// CLI for the dashboard's documents (the Docs tab, and the Global docs on the plans page). One command for everything the agent stores for the
// user to read: a decision doc, a finished report, an explainer. (An .html file is a page shown in a sandboxed frame with no scripts; see
// specs/core/data-and-inbox.md.) Every doc has a target, the thing it follows:
//   plan    the plan as a whole (--plan <id>; a sub plan's docs are stored on its root plan)
//   task    one task (--task <plan>:<task>, or a bare task id of --plan); the task may belong to a sub plan
//   global  no single plan (--global): a one-time doc, or with --related a,b a doc about several plans
//   project a project as a whole (--project <id>). A plan in a project keeps all its docs in the project's folder (projects/<id>/docs/): --plan
//           on such a plan reads and writes there, and a new doc follows that plan
//
//   bun $AGENT_PLANNER_HOME/apps/cli/docs.ts add (<file> | --body-file <path> | --body "<markdown>") [--title "<t>"] [--name <doc>.md]
//        [--kind decision|report|explainer] [--task <ref>] [--global [--related a,b]] [--force] [--attach <png|jpg|webp>]... --trace <id|new> [--plan <id>]
//        (<file> keeps its file name; a body gets <yyyymmdd>-<hhmm>-<title slug>. --attach images are shown where the markdown has
//         `![caption](assets/<file>)` on a line of its own)
//   bun $AGENT_PLANNER_HOME/apps/cli/docs.ts edit <doc> [--title ...] [--body-file x | --body ...] [--kind ...] [--related a,b] [--attach <img>]... [--detach <file>]... --trace <id|new>
//        (replace a doc, same id and deep link; the previous version is kept in <id>.history/; only the session that created it can edit it)
//   bun $AGENT_PLANNER_HOME/apps/cli/docs.ts retarget <doc> (--task <ref> | --to-plan <id> | --to-project | --to-global [--related a,b]) --trace <id|new>
//   bun $AGENT_PLANNER_HOME/apps/cli/docs.ts list [--kind <kind>] [--json]      show <doc>      history <doc>      attach <doc> <image>...
//   (list, show) --dashboard <name>: read another dashboard on the machine's list instead (src/dashboard-flag.ts; refused on a command that changes something)
//   bun $AGENT_PLANNER_HOME/apps/cli/docs.ts remove <doc> --trace <id|new>      (outdated or duplicate: moved to docs/archive/, nothing is deleted)
//   bun $AGENT_PLANNER_HOME/apps/cli/docs.ts restore <doc> --trace <id|new>
// <doc> is the file name or the id (the name without .md / .html). Every command that changes something needs a session id and a trace id
// (packages/core/src/domain/trace.ts). `add` never overwrites without --force. Add `--global` to any command to work on the global docs instead of a plan's,
// or `--project <id>` to work on a project's docs.

import './src/dashboard-flag.ts';
import { activePlanDir, activePlanId, activeProjectId, activeRepoRoot } from './src/plan-arg.ts';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { moveToArchive } from './src/archive.ts';
import type { Doc, DocFormat, DocTarget } from '@agent-planner/core/types/docs.ts';
import type { FrontMatterFields } from '@agent-planner/core/storage/front-matter.ts';
import { ASSET_MAX_PER_DOC, assetsFolder, changeImages, copyAssets, embedLine } from '@agent-planner/core/storage/attachments.ts';
import { DOC_KINDS, buildDoc, checkDocName, docFormat, docMaxBytes, docStem, headingTitle, isDocKind, makeDocId, parseRelated, visibleToPlan } from '@agent-planner/core/storage/docs-core.ts';
import { PLAN_VIEW_NAME, docIsAbout, findDoc, globalDocsDir, keepVersion, moveDoc, readDocs, resolveDocTarget, versionsOf, writeNewDoc } from '@agent-planner/core/storage/doc-store.ts';
import { plansOfProject } from '@agent-planner/core/storage/projects.ts';
import { requireCaller } from './src/cli-caller.ts';
import { flagValue, flagValues } from '@agent-planner/core/domain/cli-args.ts';
import { errorMessage, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { GLOBAL_ID } from '@agent-planner/core/storage/plans.ts';
import { splitFrontMatter, splitHtmlMeta } from '@agent-planner/core/storage/front-matter.ts';
import { plansOwnedBy, rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import { appendTraceEvent, parseCaller } from '@agent-planner/core/domain/trace.ts';

const root = activePlanDir;
const base = dataDir();
const isGlobal = activePlanId === GLOBAL_ID;
const project = activeProjectId;
const planId = activePlanId;
// The plan the command runs for ('' for --global and --project).
const activePlan = isGlobal || project ? '' : planId;

const [command, ...rawArgs] = process.argv.slice(2);
const caller = parseCaller(rawArgs);
const args = caller.args;
const flag = (name: string): string | undefined => flagValue(args, name);
const VALUE_FLAGS = ['--name', '--title', '--kind', '--task', '--related', '--attach', '--detach', '--body', '--body-file', '--to-plan'];
const positionals = args.filter((arg, i) => !arg.startsWith('--') && !VALUE_FLAGS.includes(args[i - 1] ?? ''));

function die(message: string, code = 1): never {
	console.error(message);
	process.exit(code);
}

// Where this command's docs are: the plan's root plan's docs/, its project's docs/ while it is in one, a project's docs/, or the global docs/.
const home = resolveDocTarget(base, { activePlan, project, global: isGlobal });
if (!home.ok) die(home.error, 2);
const docsDir = home.dir;
const parseOptions = home.project ? { project: home.project } : { plan: home.storedOn, global: isGlobal };
// A doc in a project's folder names the plan of a plan doc; a plan's own folder says it by itself.
const planField = (target: DocTarget, plan: string): string => (home.project && target === 'plan' ? plan : '');
const homeLabel = isGlobal ? 'the global docs' : home.project ? `project ${home.project}'s docs` : `plan ${home.storedOn}'s docs`;
const relativeToProject = (file: string): string => path.relative(activeRepoRoot, file) || file;

const kindFlag = () => {
	const kind = flag('--kind');
	if (kind !== undefined && !isDocKind(kind)) die(`--kind must be one of ${DOC_KINDS.join(', ')}`, 2);
	return kind;
};

const lookup = (ref: string | undefined, dir = docsDir): Doc => {
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(ref ?? '')) die('give the doc as a file name or an id (letters, digits, . _ -, no folders)', 2);
	const doc = findDoc(dir, ref, parseOptions);
	if (!doc) die(`no doc ${ref ?? ''} in ${homeLabel}${isGlobal ? '' : ' (a global doc needs --global)'}`.replace(/\s+/g, ' ').trim());
	return doc;
};

const imageHint = (format: DocFormat, folder: string, names: string[]): string => (format === 'html' ? `images saved to ${folder}/. Use them in the page as <img src="assets/<file>">:\n${names.join('\n')}` : `images saved to ${folder}/. Put these lines in the doc (a line of their own) to show them:\n${names.map(embedLine).join('\n')}`);

// Where the user finds it.
function whereToLook(target: DocTarget, name: string, storedOn: string, plan = ''): string {
	if (target === 'global') return `dashboard: plans page -> Global docs, and the Docs tab of each related plan -> ${name}`;
	const inProject = storedOn.startsWith('project:') ? storedOn.slice('project:'.length) : '';
	if (inProject) return `dashboard: project "${inProject}" -> Docs -> ${name}${plan ? `, and plan "${plan}" -> Docs tab` : ''}  (stored in projects/${inProject}/docs/)`;
	return `dashboard: plan "${storedOn}" -> Docs tab -> ${name}${!isGlobal && storedOn !== planId && storedOn === rootPlanOf(base, planId) ? `  (stored on root plan ${storedOn}, because ${planId} is a sub plan)` : ''}`;
}

if (command === 'add') {
	const bodyFile = flag('--body-file');
	const source = positionals[0];
	if ([source, bodyFile, flag('--body')].filter((value) => value !== undefined).length !== 1) die('usage: docs.ts add (<file> | --body-file <path> | --body "<markdown>") [--title "<t>"] [--name <doc>.md] [--kind ...] [--task <ref>] [--global [--related a,b]] [--force] [--attach <image>]... --trace <id|new> [--plan <id>]', 2);
	const { session, trace } = requireCaller(caller);
	const kind = kindFlag();
	const destination = resolveDocTarget(base, { activePlan, project, global: isGlobal, task: flag('--task') ?? '', related: flag('--related') ?? '' });
	if (!destination.ok) die(destination.error, 2);

	const file = source ?? bodyFile;
	let text = flag('--body');
	let real = '';
	if (file) {
		try {
			real = realpathSync(file);
			if (!statSync(real).isFile()) die(`"${file}" is not a file`);
			if (statSync(real).size > docMaxBytes(docFormat(file))) die(`"${file}" is larger than ${docMaxBytes(docFormat(file)) / 1024} KB`);
			text = readFileSync(real, 'utf8');
		} catch {
			die(`cannot read "${file}"`);
		}
	}
	const format = file && /\.html?$/i.test(file) ? 'html' : 'md';
	// A file that already has the dashboard's metadata keeps what it says unless a flag overrides it.
	// An empty file name leaves no text, and so no metadata block.
	const parts = text === undefined ? null : format === 'html' ? splitHtmlMeta(text) : splitFrontMatter(text);
	const fields: FrontMatterFields = parts?.fields.title ? parts.fields : {};
	const body = parts?.fields.title ? parts.body : text;
	const title = flag('--title') ?? fields.title ?? (format === 'md' ? headingTitle(body) : '') ?? '';
	const name = flag('--name') ?? (source ? path.basename(source) : `${makeDocId({ title: title || 'doc' })}.${format}`);
	const bad = checkDocName(name);
	if (bad) die(bad);
	if (docFormat(name) !== format) die(`the doc name must end in .${format} to match the file`, 2);
	const target = path.join(destination.dir, name);
	if (real && existsSync(target) && realpathSync(target) === real) {
		console.log(`already in ${relativeToProject(target)}  (trace ${trace})`);
		console.log(whereToLook(destination.target, name, destination.storedOn, destination.plan));
		process.exit(0);
	}
	let content: string;
	try {
		content = buildDoc({ title: title || docStem(name), body, format, kind: kind ?? fields.kind ?? 'decision', target: destination.target, task: destination.task, related: destination.related, plan: destination.plan, session, trace });
	} catch (err) {
		die(errorMessage(err), 2);
	}
	const written = writeNewDoc({ dir: destination.dir, name, text: content, force: args.includes('--force') });
	if (!written.ok) die(written.error);
	const attachments = flagValues(args, '--attach');
	if (attachments.length) {
		const copied = copyAssets({ dir: destination.dir, stem: docStem(name), files: attachments });
		if (!copied.ok) console.error(`${name} was added, but ${copied.error}`);
		else console.log(imageHint(format, `docs/${assetsFolder(docStem(name))}`, copied.names));
	}
	appendTraceEvent(root, { trace, plan: planId, actor: 'agent', session, action: 'doc.add', target: `doc:${name}`, detail: `${title || name}${destination.target === 'task' ? ` (task ${destination.task})` : destination.target === 'global' ? ' (global)' : destination.target === 'project' ? ` (project ${destination.project})` : ''}`.slice(0, 190) });
	console.log(`added to ${relativeToProject(written.target)}  [${format}, ${kind ?? fields.kind ?? 'decision'}, ${destination.target}${destination.plan ? ` ${destination.plan}` : ''}]  (trace ${trace})`);
	console.log(whereToLook(destination.target, name, destination.storedOn, destination.plan));
} else if (command === 'list') {
	const kind = kindFlag();
	const ofKind = (doc: Doc) => !kind || doc.kind === kind;
	// A plan in a project lists the project's docs about it and its tasks, and the project's own; --project lists the whole folder.
	const family = activePlan ? plansOwnedBy(base, rootPlanOf(base, activePlan)) : [];
	const aboutThis = (doc: Doc) => !home.project || !activePlan || doc.target === 'project' || docIsAbout(doc, family);
	const docs = readDocs(docsDir, parseOptions).filter((doc) => ofKind(doc) && doc.name !== PLAN_VIEW_NAME && aboutThis(doc));
	const sees = (related: readonly string[]) => (project ? related.length === 0 || plansOfProject(base, project).some((plan) => related.includes(plan)) : visibleToPlan(related, planId, rootPlanOf(base, planId)));
	const shared = isGlobal ? [] : readDocs(globalDocsDir(base), { global: true }).filter((doc) => ofKind(doc) && sees(doc.related));
	const all = [...docs, ...shared];
	if (args.includes('--json')) console.log(JSON.stringify(all.map(({ body, ...rest }) => rest), null, 2));
	else if (all.length === 0) console.log('No docs.');
	else for (const doc of all) console.log(`${doc.id}  [${doc.format}, ${doc.kind}]  ${doc.target === 'task' ? `task ${doc.task}` : doc.target === 'global' ? `global${doc.related.length ? ` (${doc.related.join(', ')})` : ''}` : doc.target === 'project' ? 'project' : home.project ? `plan ${doc.plan}` : 'plan'}  ${doc.title}`);
} else if (command === 'show') {
	const doc = lookup(positionals[0]);
	console.log(`# ${doc.title}\n\n${doc.body}`);
} else if (command === 'history') {
	const doc = lookup(positionals[0]);
	const versions = versionsOf(docsDir, doc.name);
	console.log(versions.length ? versions.map((name) => `${name}  (docs/${docStem(doc.name)}.history/${name})`).join('\n') : `no earlier versions of ${doc.id}`);
} else if (command === 'attach') {
	const [ref, ...files] = positionals;
	if (!ref || files.length === 0) die('usage: docs.ts attach <doc> <image>...   (png/jpg/webp)', 2);
	const doc = lookup(ref);
	const copied = copyAssets({ dir: docsDir, stem: docStem(doc.name), files });
	if (!copied.ok) die(copied.error);
	console.log(imageHint(doc.format, `docs/${assetsFolder(docStem(doc.name))}`, copied.names));
} else if (command === 'edit') {
	const doc = lookup(positionals[0]);
	const title = flag('--title');
	const bodyFile = flag('--body-file');
	const newBody = bodyFile ? readFileSync(bodyFile, 'utf8') : flag('--body');
	const kind = kindFlag();
	const related = flag('--related');
	const addFiles = flagValues(args, '--attach');
	const dropNames = flagValues(args, '--detach').map((name) => path.basename(name));
	if ([title, newBody, kind, related].every((value) => value === undefined) && addFiles.length === 0 && dropNames.length === 0) die('nothing to change: pass --title, --body-file/--body, --kind, --related, --attach or --detach', 2);
	// An edit keeps the doc's trace: `--trace new` (or none) just means "the doc's own".
	const { session, trace } = requireCaller({ ...caller, trace: caller.trace === 'new' ? undefined : caller.trace }, doc.trace || undefined);
	if (doc.session && doc.session !== session) die('this doc was created by another session: only its creator can edit it');
	if (bodyFile && (/\.html?$/i.test(bodyFile) ? 'html' : 'md') !== doc.format) die(`the doc is ${doc.format}: its format cannot change (add a new doc instead)`, 2);
	if (related !== undefined && doc.target !== 'global') die('--related only applies to a global doc', 2);
	if (newBody !== undefined && Buffer.byteLength(newBody) > docMaxBytes(doc.format)) die(`the doc is larger than ${docMaxBytes(doc.format) / 1024} KB`, 2);
	let images: { added: string[]; removed: string[] } = { added: [], removed: [] };
	if (addFiles.length || dropNames.length) {
		const changed = changeImages({ folder: path.join(docsDir, assetsFolder(docStem(doc.name))), add: addFiles, remove: dropNames, maxCount: ASSET_MAX_PER_DOC });
		if (!changed.ok) die(changed.error, 2);
		images = changed;
	}
	if (title !== undefined || newBody !== undefined || kind !== undefined || related !== undefined) {
		const body = newBody ?? doc.body;
		let next: string;
		try {
			next = buildDoc({ title: title ?? (doc.legacy ? headingTitle(body) || doc.title : doc.title), body, format: doc.format, kind: kind ?? doc.kind, target: doc.target, task: doc.task, related: related !== undefined ? parseRelated(related) : doc.related, plan: planField(doc.target, doc.plan), movedFrom: doc.movedFrom, created: doc.created || new Date().toISOString(), edited: new Date().toISOString(), session: doc.session || session, trace: doc.trace || trace });
		} catch (err) {
			die(errorMessage(err), 2);
		}
		keepVersion(docsDir, doc.name);
		writeFileAtomic(path.join(docsDir, doc.name), next);
	}
	const parts = [title !== undefined ? 'title' : '', newBody !== undefined ? 'body' : '', kind !== undefined ? 'kind' : '', related !== undefined ? 'related' : '', images.added.length ? `+${images.added.length} image(s)` : '', images.removed.length ? `-${images.removed.length} image(s)` : ''].filter(Boolean);
	appendTraceEvent(root, { trace, plan: planId, actor: 'agent', session, action: 'doc.edit', target: `doc:${doc.name}`, detail: parts.join(', ') });
	console.log(`edited doc ${doc.id}  (trace ${trace})  changed: ${parts.join(', ')}  deep link: #docs/${doc.name}`);
} else if (command === 'retarget') {
	const doc = lookup(positionals[0]);
	const { session, trace } = requireCaller(caller);
	const toPlan = flag('--to-plan');
	const toProject = args.includes('--to-project');
	const modes = [flag('--task') !== undefined, toPlan !== undefined, toProject, args.includes('--to-global')].filter(Boolean).length;
	if (modes !== 1) die('usage: docs.ts retarget <doc> (--task <ref> | --to-plan <id> | --to-project | --to-global [--related a,b]) --trace <id|new>', 2);
	if (toProject && !home.project) die('--to-project makes the doc its project\'s own: run it on a plan in a project, or with --project <id>', 2);
	const destination = resolveDocTarget(base, { activePlan: toPlan ?? activePlan, project: toProject ? home.project : '', global: args.includes('--to-global'), task: flag('--task') ?? '', related: flag('--related') ?? '' });
	if (!destination.ok) die(destination.error, 2);
	const moved = moveDoc({ fromDir: docsDir, toDir: destination.dir, name: doc.name });
	if (!moved.ok) die(moved.error);
	const rewritten = buildDoc({ title: doc.title, body: doc.body, format: doc.format, kind: doc.kind, target: destination.target, task: destination.task, related: destination.related, plan: destination.plan, movedFrom: doc.movedFrom, created: doc.created || new Date().toISOString(), edited: new Date().toISOString(), session: doc.session || session, trace: doc.trace || trace });
	writeFileAtomic(path.join(destination.dir, doc.name), rewritten);
	appendTraceEvent(root, { trace, plan: planId, actor: 'agent', session, action: 'doc.retarget', target: `doc:${doc.name}`, detail: `${doc.target} -> ${destination.target}${destination.task ? ` ${destination.task}` : ''}${destination.related.length ? ` (${destination.related.join(', ')})` : ''}`.slice(0, 190) });
	console.log(`moved doc ${doc.id} to ${destination.target}${destination.task ? ` ${destination.task}` : ''}  (trace ${trace}). Comments already made on it stay where they were written.`);
	console.log(whereToLook(destination.target, doc.name, destination.storedOn, destination.plan));
} else if (command === 'remove' || command === 'restore') {
	const ref = positionals[0];
	const { session, trace } = requireCaller(caller);
	const doc = command === 'remove' ? lookup(ref) : lookup(ref, path.join(docsDir, 'archive'));
	// plan-status.md is written by plan.ts: removing it would only be undone by the next `plan.ts set`.
	if (doc.name === PLAN_VIEW_NAME) die('plan-status.md is maintained by plan.ts and cannot be removed', 2);
	const moved = moveToArchive({ dir: docsDir, name: doc.name, direction: command === 'remove' ? 'archive' : 'restore', assetsName: assetsFolder(docStem(doc.name)) });
	if (!moved.ok) die(moved.error, moved.status === 400 ? 2 : 1);
	appendTraceEvent(root, { trace, plan: planId, actor: 'agent', session, action: command === 'remove' ? 'doc.remove' : 'doc.restore', target: `doc:${doc.name}`, detail: command === 'remove' ? 'moved to docs/archive/' : 'restored from docs/archive/' });
	console.log(`${command === 'remove' ? 'removed (archived)' : 'restored'} doc ${doc.name}  (trace ${trace})`);
} else {
	die('usage: docs.ts add (<file> | --body-file <path> | --body "<md>") [--title ..] [--kind ..] [--task <ref>] [--global] | edit <doc> | retarget <doc> | list | show <doc> | history <doc> | attach <doc> <image>... | remove <doc> | restore <doc>', 2);
}
