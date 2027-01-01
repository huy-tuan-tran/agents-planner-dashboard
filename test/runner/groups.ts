// The test suite by FEATURE and by KIND, so a finished task runs only the unit tests that protect what it changed (`bun run test:changed`) and a
// finished major change runs the whole e2e regression (`bun run test:e2e`). The rules for an agent are in test/AGENTS.md.
//
// Folder = membership: a test file belongs to the feature named by its folder, and its place says its kind.
//   unit  packages/<package>/test/<feature>/   apps/<app>/test/<feature>/   test/<feature>/   (in-process: imports modules and calls them;
//         an add-on's own tests: apps/<app>/test/addons/<id>/, feature <id>)
//   e2e   e2e/<feature>/                                                                    (spawns the server, a CLI or a hook)
//   chat-engine  e2e/<feature>/<topic>.chat-engine.ts   (drives the real, optional Agent SDK: only `bun run test:chat-engine` runs it; the name is
//                                                         not one `bun test` finds by itself, so `bun run test` and test:e2e pass without the SDK)
// Each feature here keeps only what a folder cannot say: its description, and the source paths whose change runs its unit tests.
//
// It lives in test/runner/, a folder of no feature: `bun test` loads only *.test.ts files, and the walk below collects only those, so these
// three modules are never taken for tests.
import { readdirSync } from 'node:fs';
import path from 'node:path';

export type Feature = {
	description: string;
	/** Path prefixes (relative to the repo root) whose change runs this feature's unit tests; a prefix ending in `/` claims a whole folder. */
	sources: string[];
};

export type TestKind = 'unit' | 'e2e' | 'chat-engine';

export const FEATURES: Record<string, Feature> = {
	board: {
		description: 'plan.ts and the task board: structural edits, scope, set/start/finish, drift, concurrent writers',
		sources: ['apps/cli/plan.ts', 'apps/cli/src/plan-edit.ts', 'apps/cli/src/plan-rework.ts', 'packages/core/src/domain/plan-rework.ts', 'packages/core/src/domain/session-lessons.ts', 'apps/cli/src/spec-import.ts', 'apps/cli/src/plan-scope.ts', 'apps/cli/src/plan-store.ts', 'packages/core/src/domain/plan-drift.ts', 'packages/core/src/domain/waiting-cards.ts', 'packages/core/src/storage/live-cards.ts', 'apps/cli/src/plan-arg.ts', 'apps/cli/src/task-link.ts', 'apps/cli/src/addons/improvement/gate.ts', 'apps/cli/src/addons/autopilot/reopened-gate.ts', 'apps/server/src/plan-runtime.ts', 'apps/web/ui/header/', 'apps/web/ui/task-board/', 'apps/web/ui/overview/', 'apps/web/ui/plan-doc/'],
	},
	verify: {
		description: "verify cards: a task of kind 'verify' that a fresh subagent checks (plan.ts start <card>, spec <card>, verify <card>), its gate list, the loop limit that stops it and asks the user, the code fingerprint, and the user's answer",
		sources: ['packages/core/src/domain/verify-cards.ts', 'apps/cli/src/verify-fingerprint.ts', 'packages/core/src/storage/verify-choice.ts', 'packages/core/src/domain/verify-board.ts', 'apps/server/src/routes/verify-choice.ts', 'apps/web/ui/task-board/verify-view.ts'],
	},
	plans: {
		description: 'plans as a whole: the plan list and pages, creating/finishing/deleting plans, sub plans, the session registry, init',
		sources: ['packages/core/src/storage/plans.ts', 'packages/core/src/domain/plan-cap.ts', 'packages/core/src/domain/cap-markers.ts', 'apps/cli/src/answered-question.ts', 'packages/core/src/storage/subplans.ts', 'packages/core/src/domain/plan-delete.ts', 'packages/core/src/storage/sessions.ts', 'packages/core/src/storage/locations.ts', 'apps/cli/plans.ts', 'apps/cli/init.ts', 'apps/cli/src/init-project.ts', 'packages/core/src/integrations/repo-settings.ts', 'packages/core/src/integrations/project-setup.ts', 'apps/server/src/plans.ts', 'apps/server/src/routes/plans.ts', 'apps/server/src/payload.ts', 'apps/server/src/plan-runtime.ts', 'apps/web/public/plans.html', 'apps/web/public/plan.html', 'apps/web/ui/pages/PlansPage.svelte', 'apps/web/ui/plans/', 'apps/web/ui/danger/'],
	},
	projects: {
		description: "projects: the project store (projects/<id>/), plan membership (the project field of plan-meta.json), projects.ts, the project's main session and plan sessions in the registry, and who handles a plan (mainSessionFor)",
		sources: ['packages/core/src/storage/projects.ts', 'packages/core/src/integrations/project-manage.ts', 'packages/core/src/integrations/project-transfer.ts', 'apps/server/src/routes/project-manage.ts', 'apps/server/src/routes/project-setup.ts', 'packages/core/src/integrations/found-repos.ts', 'apps/cli/projects.ts', 'apps/cli/improve.ts', 'apps/cli/src/addons/improvement/', 'packages/core/src/domain/improvement-propose.ts', 'apps/cli/src/session-label.ts', 'apps/server/src/projects.ts', 'apps/server/src/page-ref.ts', 'apps/server/src/history-file.ts', 'packages/core/src/storage/membership.ts', 'packages/core/src/storage/project-docs.ts', 'packages/core/src/storage/project-repos.ts', 'packages/core/src/storage/repo-checkout.ts', 'packages/core/src/storage/project-adopt.ts', 'apps/server/src/doc-owner.ts', 'apps/hooks/src/scope.ts', 'apps/hooks/src/project-lines.ts', 'packages/core/src/domain/project-context-lines.ts', 'packages/core/src/domain/project-doc-lines.ts', 'packages/core/src/domain/user-said.ts', 'packages/core/src/domain/improvement-state.ts', 'apps/web/ui/project/', 'apps/server/src/storage-usage.ts', 'apps/web/ui/storage/', 'apps/web/ui/plans/ProjectCard.svelte', 'apps/web/ui/pages/ProjectPage.svelte', 'apps/web/ui/lib/page-ref.ts'],
	},
	'review-items': {
		description: "the review inbox: pending.ts, edit/withdraw/follows/review, pickup and stuck, images in items, the user's Complete, close.ts",
		sources: ['apps/cli/pending.ts', 'apps/cli/close.ts', 'apps/cli/handoff.ts', 'packages/core/src/domain/handoff.ts', 'packages/core/src/integrations/handoff-write.ts', 'packages/core/src/integrations/handoff-facts.ts', 'packages/core/src/storage/handoff-fields.ts', 'packages/core/src/storage/board-facts.ts', 'packages/core/src/storage/resume-note.ts', 'packages/core/src/storage/pending-core.ts', 'packages/core/src/storage/pending-store.ts', 'packages/core/src/storage/archive.ts', 'packages/core/src/storage/archive-policy.ts', 'packages/core/src/storage/archive-index.ts', 'packages/core/src/storage/board-archive.ts', 'apps/cli/archive.ts', 'apps/cli/src/comment-close.ts', 'apps/cli/src/pending-answered.ts', 'packages/core/src/storage/attachments.ts', 'packages/core/src/domain/working.ts', 'packages/core/src/domain/question-card.ts', 'packages/core/src/storage/autopilot-switch.ts', 'apps/cli/merge.ts', 'apps/cli/src/addons/autopilot/', 'apps/hooks/src/addons/autopilot/', 'apps/server/src/addons/autopilot/', 'apps/web/ui/addons/autopilot/', 'apps/server/src/routes/pending.ts', 'apps/server/src/routes/terminal.ts', 'apps/web/ui/lib/outcome.ts', 'apps/web/ui/review/', 'apps/web/ui/detail/', 'apps/web/ui/code-diff/', 'apps/server/src/code-diff/', 'apps/cli/src/review-code-link.ts', 'packages/core/src/domain/autopilot-summary.ts', 'packages/core/src/integrations/autopilot-summary-write.ts', 'packages/core/src/domain/session-summary.ts', 'packages/core/src/integrations/session-summary-write.ts', 'packages/core/src/domain/commit-refs.ts'],
	},
	comments: {
		description: 'comments: adding, batches, editing, screenshots, listing/resolving, and Send to agent now',
		sources: ['apps/cli/comments.ts', 'packages/core/src/storage/comments-core.ts', 'packages/core/src/domain/comment-groups.ts', 'apps/server/src/comment-images.ts', 'apps/server/src/direct-note.ts', 'apps/server/src/routes/comments.ts', 'apps/server/src/routes/terminal.ts', 'apps/web/ui/comments/'],
	},
	addons: {
		description: "add-ons: the list and switch (packages/core/src/domain/addons.ts, addons.json read by domain/addon-switch.ts, written only by addons.ts on the user's words, GET /api/addons), the page's registry, the server's and the CLI's gateways and each add-on's code (math, the Map; the library's is its own feature)",
		sources: ['packages/core/src/domain/addons.ts', 'packages/core/src/domain/addon-switch.ts', 'packages/core/src/storage/addons-file.ts', 'apps/cli/addons.ts', 'apps/web/ui/addons/', 'apps/server/src/addons/', 'apps/cli/src/addons/installed.ts', 'apps/cli/src/addon-switch.ts', 'apps/web/ui/lib/addon-switch.ts', 'apps/web/ui/lib/addon-boot.ts', 'packages/test-support/addon-flip.ts'],
	},
	docs: {
		description: 'docs: one format and CLI for decision docs, reports and explainers, each following a plan, a task or nothing (global); markdown and HTML, images, archive, migration, the global review item',
		sources: ['apps/cli/docs.ts', 'apps/cli/reports.ts', 'apps/cli/migrate-docs.ts', 'packages/core/src/storage/docs-core.ts', 'packages/core/src/storage/doc-store.ts', 'apps/cli/src/docs-import.ts', 'apps/hooks/src/global-items.ts', 'apps/cli/src/archive.ts', 'apps/server/src/shared-view.ts', 'apps/server/src/global.ts', 'apps/web/ui/lib/markdown.ts', 'packages/core/src/domain/markdown.ts', 'apps/web/ui/docs/'],
	},
	'main-session': {
		description: 'reaching the main session: transports, the pick-up nudge, chat, the daemon, and the hooks',
		sources: ['apps/server/src/context-size.ts', 'apps/server/src/routes/handoff-status.ts', 'apps/web/ui/handoff/', 'apps/server/src/routes/terminal.ts', 'apps/server/src/handoff/', 'apps/server/src/routes/handoff.ts', 'packages/core/src/domain/screen-state.ts', 'packages/core/src/integrations/transports.ts', 'apps/server/src/main-session-io.ts', 'apps/server/src/transcript.ts', 'apps/server/src/chat-rows.ts', 'packages/core/src/integrations/daemon.ts', 'packages/core/src/integrations/claude-env.ts', 'packages/core/src/storage/session-holders.ts', 'apps/cli/daemon.ts', 'apps/cli/session.ts', 'packages/core/src/storage/resume-folder.ts', 'apps/hooks/', 'apps/web/ui/header/', 'apps/web/ui/review/nudge-view.ts', 'apps/web/ui/review/review-state.svelte.ts', 'apps/web/ui/chat/', 'apps/server/src/page-session.ts', 'apps/server/src/routes/chat-commands.ts', 'apps/server/src/slash-commands.ts', 'packages/core/src/domain/slash-commands.ts', 'apps/server/src/routes/chat-agent.ts', 'apps/server/src/subagents.ts', 'apps/server/src/addons/chat-engine/', 'apps/web/ui/addons/chat-engine/', 'apps/cli/brainstorm-workspace.ts', 'apps/cli/src/brainstorm-workspace/', 'packages/core/src/domain/brainstorm-workspace-commands.ts', 'packages/core/src/integrations/brainstorm-sandbox.ts', 'packages/core/src/integrations/brainstorm-servers.ts', 'packages/core/src/domain/dashboard-guard.ts', 'apps/server/src/addons/chat-visuals/', 'packages/core/src/storage/chat-visuals.ts', 'apps/cli/chat-visual.ts', 'apps/cli/src/addons/chat-visuals/', 'apps/web/ui/addons/chat-visuals/', 'apps/web/vite.vendor.config.ts'],
	},
	library: {
		description: 'the context library: item files, contexts and feedback, the SQLite index, reconcile, the model guard, the vector store, the embedder process and setup, hybrid search with its caches and feedback, the claude -p worker and verifier, the eval, and the read-only routes and /library page',
		sources: ['packages/core/src/storage/library.ts', 'packages/core/src/storage/library-index.ts', 'packages/core/src/storage/library-vectors.ts', 'apps/cli/context.ts', 'apps/cli/src/addons/library/', 'apps/cli/src/claude-print.ts', 'packages/core/src/integrations/embedder.ts', 'apps/server/embedder.ts', 'packages/core/src/domain/library-search.ts', 'packages/core/src/integrations/library-search-run.ts', 'apps/server/src/addons/library/', 'apps/web/ui/addons/library/'],
	},
	peers: {
		description: "peer sessions through Orca orchestration: the owner's orcaRun, peers and peerLinks in the registry, the brief, the orca orchestration helper, peers.ts, and linking a peer to its chat; child worktrees: the pointer, dataDir()'s fallback, worktree-setup.ts and init.ts --orca-setup; the WorktreeCreate and WorktreeRemove hooks that set up a subagent's worktree the same way; the worktree lifecycle (worktree.ts, the records, the allowlist that removes a finished owner's worktree, its hooks in plan.ts, merge.ts, peers.ts and SessionStart); the server's Orca state poll, the peer routes and the Sub chats tab",
		sources: ['packages/core/src/domain/peer-brief.ts', 'packages/core/src/domain/peer-state.ts', 'packages/core/src/integrations/orca-orchestration.ts', 'packages/core/src/integrations/peer-link.ts', 'apps/hooks/src/addons/peers/', 'packages/core/src/storage/peer-ids.ts', 'packages/core/src/storage/worktree-pointer.ts', 'apps/cli/peers.ts', 'apps/cli/src/addons/peers/', 'apps/cli/worktree-setup.ts', 'apps/cli/worktree.ts', 'apps/cli/src/worktree-run.ts', 'packages/core/src/domain/worktree-lifecycle.ts', 'packages/core/src/domain/worktree-line.ts', 'packages/core/src/integrations/worktree-sweep.ts', 'packages/core/src/storage/worktree-records.ts', 'packages/core/src/types/worktrees.ts', 'apps/cli/src/worktree-links.ts', 'apps/cli/src/orca-setup.ts', 'apps/hooks/worktree-create.ts', 'apps/hooks/worktree-remove.ts', 'apps/hooks/src/agent-worktree.ts', 'apps/server/src/addons/peers/', 'apps/web/ui/addons/peers/', 'apps/web/ui/lib/peer-refs.ts'],
	},
	dashboards: {
		description: "every dashboard on the machine: the list of dashboards (dashboard-list.ts, dashboards.ts, init.ts's entry), the capped no-follow readers, another repo's summary, the health id and server state, --all on plans.ts list and pending.ts list, the server's background scan and GET /api/dashboards, and the plans page's other-repo sections",
		sources: ['packages/core/src/storage/dashboard-list.ts', 'packages/core/src/domain/dashboard-summary.ts', 'packages/core/src/types/dashboards.ts', 'apps/cli/dashboards.ts', 'apps/cli/src/dashboard-port.ts', 'apps/cli/src/every-repo.ts', 'apps/cli/src/dashboard-flag.ts', 'apps/cli/init.ts', 'apps/cli/src/init-project.ts', 'packages/core/src/integrations/repo-settings.ts', 'packages/core/src/integrations/project-setup.ts', 'packages/core/src/integrations/daemon.ts', 'apps/server/src/dashboards.ts', 'apps/web/ui/plans/repo-view.ts', 'apps/web/ui/plans/OtherRepoSection.svelte', 'apps/web/ui/pages/PlansPage.svelte', 'apps/web/ui/plans/ProjectCard.svelte', 'apps/web/ui/project/ProjectPlanRow.svelte'],
	},
	'harness-eval': {
		description: 'the harness eval runner: local case format, rule tags, check context and builtin checks, the LLM judge, grading, roll-up, run comparison and the results folder',
		sources: ['apps/cli/src/addons/harness-eval/', 'apps/cli/src/harness-eval/', 'apps/cli/harness-eval.ts', 'apps/cli/src/addons/installed.ts'],
	},
	'chat-visuals': {
		description: "chat visuals: a reply's `::visual` lines and visual fences, their frames on the page, the chat-images and chat-visual routes, chat-visual.ts add, and the add-on off",
		sources: ['apps/web/ui/addons/chat-visuals/', 'apps/web/ui/chat/chat-content.ts', 'apps/web/ui/chat/ReplyBody.svelte', 'apps/web/ui/docs/Lightbox.svelte', 'apps/server/src/addons/chat-visuals/', 'apps/server/src/addons/installed.ts', 'apps/server/src/route-table.ts', 'apps/cli/src/addons/chat-visuals/', 'apps/cli/src/addons/installed.ts', 'apps/cli/chat-visual.ts', 'packages/core/src/storage/chat-visuals.ts'],
	},
	'network-view': {
		description: "the network view add-on: its listener and gate, the add-on off refusing every LAN request, daemon.ts network's off line, and the routes table",
		sources: ['apps/server/src/addons/network-view/', 'apps/server/src/listener.ts', 'apps/cli/src/addons/network-view/'],
	},
	core: {
		description: "server hardening, static files, websockets, activity feed, traces, CLI command text, the docs' command lines, the layout and this grouping",
		sources: ['apps/server/server.ts', 'apps/server/', 'packages/core/src/integrations/network-view.ts', 'packages/core/src/domain/trace.ts', 'apps/server/src/activity.ts', 'packages/core/src/domain/commands.ts', 'packages/core/src/storage/fs-safe.ts', 'apps/cli/src/cli-caller.ts', 'packages/core/src/domain/cli-args.ts', 'apps/web/public/', 'apps/web/ui/'],
	},
};

// Changes to these run every unit test, each with its named reason: the test runner or its config (the one fixed list; everything else is chosen
// by what a test imports or reads, see deps.ts). A test file's own change never reaches here.
export const FULL_RUN_ON = ['packages/test-support/setup.ts', 'bunfig.toml', 'package.json', 'bun.lock', 'tsconfig.base.json', 'test/runner/'];

// Documentation: any Markdown file, and the specs/ folder. It selects no unit test by itself; only a test that reads the doc (DOC_READERS in deps.ts).
export const DOC_ONLY = ['specs/'];
const DOC_FILE_RE = /\.md$/;
export const SPECS_CHECK = 'test/core/specs-commands.test.ts';

const startsWithPrefix = (file: string, prefix: string) => file === prefix || (prefix.endsWith('/') && file.startsWith(prefix));
export const isFullRunFile = (file: string) => FULL_RUN_ON.some((prefix) => startsWithPrefix(file, prefix));
export const isDocOnly = (file: string) => DOC_FILE_RE.test(file) || DOC_ONLY.some((prefix) => startsWithPrefix(file, prefix));

// A test's place: unit tests sit next to the workspace they test (or in test/ for repo-wide checks), e2e tests in e2e/.
// An add-on's unit tests may sit one folder deeper, in apps/<app>/test/addons/<id>/: the folder after addons/ is then the feature.
const PLACE_RE = /^(?:(?<workspace>(?:packages|apps)\/[a-z0-9-]+)\/test(?:\/addons(?=\/[a-z0-9-]+\/))?|(?<repo>test)|(?<e2e>e2e))\/(?<feature>[a-z0-9-]+)\/[a-z0-9-]+\.test\.ts$/;

const CHAT_ENGINE_RE = /^e2e\/(?<feature>[a-z0-9-]+)\/[a-z0-9-]+\.chat-engine\.ts$/;
export const CHAT_ENGINE_SUFFIX = '.chat-engine.ts';

/** The kind and feature of a test file from its path, or null when it is not a test file in one of the four places under a known feature. */
export function classifyTest(file: string): { kind: TestKind; feature: string } | null {
	const engine = CHAT_ENGINE_RE.exec(file)?.groups?.feature;
	if (engine) return FEATURES[engine] ? { kind: 'chat-engine', feature: engine } : null;
	const groups = PLACE_RE.exec(file)?.groups;
	if (!groups?.feature || !FEATURES[groups.feature]) return null;
	if (groups.workspace === 'packages/test-support') return null;
	return { kind: groups.e2e ? 'e2e' : 'unit', feature: groups.feature };
}

// evals/: a skill's local eval cases (skills/<name>/evals/, ignored by git) hold fixture projects whose own tests fail on purpose, and the
// runner's results; they are run by harness-eval.ts, never by this suite.
const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', 'evals']);
// A project's data folder (plans/, ignored by git) can sit at the repo root when the dashboard runs on itself.
const SKIPPED_AT_ROOT = new Set(['plans']);

/** Every *.test.ts and *.chat-engine.ts in the repo (wherever it is: the layout check needs the strays too), relative to `root`, sorted. */
export function allTestFiles(root: string): string[] {
	const found: string[] = [];
	const walk = (dir: string) => {
		for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
			const relative = dir ? `${dir}/${entry.name}` : entry.name;
			if (entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name) && !entry.name.startsWith('.') && !(dir === '' && SKIPPED_AT_ROOT.has(entry.name))) walk(relative);
			else if (entry.isFile() && (entry.name.endsWith('.test.ts') || entry.name.endsWith(CHAT_ENGINE_SUFFIX))) found.push(relative);
		}
	};
	walk('');
	return found.sort();
}

/** The test files of one kind, optionally only those of some features, relative to `root`, sorted. */
export function testsOf(root: string, kind: TestKind, features?: string[]): string[] {
	return allTestFiles(root).filter((file) => {
		const place = classifyTest(file);
		return place?.kind === kind && (!features || features.includes(place.feature));
	});
}

export const unitTestsOf = (root: string, features?: string[]) => testsOf(root, 'unit', features);
export const e2eTestsOf = (root: string, features?: string[]) => testsOf(root, 'e2e', features);
export const chatEngineTestsOf = (root: string, features?: string[]) => testsOf(root, 'chat-engine', features);

/** Features whose `sources` claim this changed source path; empty when none does. Shared code and test files are not asked here. */
export function featuresOwning(file: string): string[] {
	const owners = Object.entries(FEATURES)
		.filter(([, feature]) => feature.sources.some((prefix) => startsWithPrefix(file, prefix)))
		.map(([name]) => name);
	// `apps/web/public/`, `apps/web/ui/` and `apps/server/` are claimed by core as a catch-all; a more specific owner replaces it.
	const specific = owners.filter((name) => name !== 'core');
	return specific.length ? specific : owners;
}
