// The git repos the page's project form may name (plan j-one-port, j-17, the user's option B): the main checkouts up to two levels below the
// folders that hold the repos already known (each listed dashboard's repo and each repo of this dashboard's projects). A request names a found
// repo by its name here and never by a path; the server finds them again on every request, so a name means the same folder for the preview and
// its Confirm. A repo somewhere else is set up once with init.ts --project ... --repo, and its folder is a root from then on.

import { homedir } from 'node:os';
import path from 'node:path';
import { isRealDir } from '../storage/fs-safe.ts';
import { REPO_NAME_RE } from '../storage/projects.ts';
import { realOr, repoNameFrom, reposBelow } from './project-setup.ts';

/** At most this many repos are offered: a root over a large folder tree is cut, not walked whole. */
export const FOUND_REPO_CAP = 200;

export interface FoundRepo {
	/** The name a request uses, and the repo's name in a project it joins. */
	name: string;
	dir: string;
}

/** The folders searched: the parent of every known repo, real paths, existing, without repeats. */
export function repoRoots(knownRepos: readonly string[]): string[] {
	const roots = new Set<string>();
	for (const repo of knownRepos) {
		const parent = path.dirname(realOr(repo));
		if (parent !== path.dirname(parent) && isRealDir(parent)) roots.add(parent);
	}
	return [...roots].sort();
}

/** The repos below the roots, each once, named from its folder (a repeated name gets -2, -3, ...); a folder whose name gives no valid name is left out. */
export function foundRepos(roots: readonly string[]): FoundRepo[] {
	const seen = new Set<string>();
	const taken = new Set<string>();
	const found: FoundRepo[] = [];
	for (const root of roots) {
		for (const dir of reposBelow(root)) {
			const real = realOr(dir);
			if (seen.has(real) || found.length >= FOUND_REPO_CAP) continue;
			seen.add(real);
			const base = repoNameFrom(real);
			if (!REPO_NAME_RE.test(base)) continue;
			let name = base;
			for (let n = 2; taken.has(name); n += 1) name = `${base.slice(0, 20)}-${n}`;
			taken.add(name);
			found.push({ name, dir: real });
		}
	}
	return found;
}

/** A root as the form shows it: under the home folder as `~/...`, so the page learns where it looked without the user's full path layout. */
export const shownRoot = (root: string): string => {
	const home = homedir();
	return root === home ? '~' : root.startsWith(`${home}${path.sep}`) ? `~${root.slice(home.length)}` : root;
};

/** A line for the page with every known folder replaced by its name (a repo), `the data folder`, or `~` for the home folder. */
export function withoutPaths(text: string, names: readonly { dir: string; label: string }[]): string {
	let out = text;
	for (const { dir, label } of [...names].sort((a, b) => b.dir.length - a.dir.length)) out = out.split(dir).join(label);
	const home = homedir();
	return out.split(home).join('~');
}
