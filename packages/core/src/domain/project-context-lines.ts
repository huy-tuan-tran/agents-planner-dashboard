// The context block a fresh session in a multi-repo project starts with: the repos, the files to read first and the --repo rule. The hooks print
// it at session start and `init.ts --check` previews it, so both build it here.

import { projectRepos } from '../storage/project-repos.ts';
import { readProject } from '../storage/projects.ts';
import type { ProjectRepo } from '../types/projects.ts';

/**
 * For any session in a project that lists `repos`: the repos (which is home, which one this session is in), the files to read first with this
 * session's repo first, and the --repo rule. [] for a project with no list, so a single-repo project prints what it always did.
 * `here` is the session's repo (sessionRepo), null for a session outside every listed repo.
 */
export function projectContextLines(base: string, project: string, here: ProjectRepo | null): string[] {
	const file = readProject(base, project);
	if (!file?.repos?.length) return [];
	const repos = projectRepos(project, base);
	const listed = repos.map((repo) => `${repo.name} ${repo.path}${repo.home ? ' (home)' : ''}${repo.name === here?.name ? ' (you are in ' + repo.name + ')' : ''}`);
	const ordered = [...repos].sort((a, b) => Number(b.name === here?.name) - Number(a.name === here?.name));
	const entries = ordered.flatMap((repo) => (file.context?.[repo.name] ?? []).map((entry) => `${repo.name}/${entry}`));
	return [
		`[dashboard] Project "${project}" spans ${repos.length} repos: ${listed.join(', ')}.`,
		...(entries.length ? [`Read first: ${entries.join(', ')}.`] : []),
		"Name each task's and review item's repo with --repo <name>.",
	];
}
