// The folder a main session starts or resumes in. A project that lists repos records the repo a session registered from (MainSessionEntry.cwd),
// and a resume goes back there; a new session, or one whose recorded folder is no longer a listed repo, starts in the home repo.

import path from 'node:path';
import type { MainSessionOwner } from '../types/sessions.ts';
import { projectOfAnyScope } from './project-repos.ts';
import { readProject } from './projects.ts';

export interface ResumeFolder {
	folder: string;
	/** True when the project lists repos: the session then records `folder` as its cwd, so the next resume keeps it. */
	listed: boolean;
}

/** `fallback` is the folder a project with no listed repos always used (its project root). */
export function resumeFolder(base: string, owner: MainSessionOwner, recordedCwd: string | undefined, fallback: string): ResumeFolder {
	const project = owner.kind === 'project' ? owner.id : projectOfAnyScope(base, owner.id);
	const repos = project ? readProject(base, project)?.repos : undefined;
	if (!repos?.length) return { folder: fallback, listed: false };
	const recorded = recordedCwd ? repos.find((repo) => path.resolve(repo.path) === path.resolve(recordedCwd)) : undefined;
	return { folder: recorded?.path ?? repos.find((repo) => repo.home)?.path ?? fallback, listed: true };
}
