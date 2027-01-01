// The repo merge.ts tells `pending.ts add review` to read git in, decided before anything is merged (a record that cannot read the merge commit
// leaves the card waiting, and merge.ts would revert a good merge). pending.ts prefers CLAUDE_PROJECT_DIR over the folder it runs in, so the repo
// is always named: one of the owning project's repos by name, the dashboard's own checkout (DASHBOARD_REPO_FLAG), or else the folder itself.

import { readProject } from '@agent-planner/core/storage/projects.ts';
import { DASHBOARD_REPO_FLAG, dashboardHome, realFolder, sameFolder } from '../../dashboard-repo.ts';

export type RecordRepo = { ok: true; flag: string | null; mergeRepo?: string } | { ok: false; message: string };

/**
 * `flag` is the `--repo` value for the record: a listed project repo by name (the card's code view works) or the dashboard checkout. For any other
 * repo, and for the project's home when it has no list, `flag` is null and `mergeRepo` is the real path of the folder the merge ran in: the record
 * reads git there (`pending.ts add review --merge-repo`), and the card stores no repo name.
 */
export function recordRepoOf(input: { base: string; project: string; repoDir: string; env?: NodeJS.ProcessEnv; dashboard?: string }): RecordRepo {
	const repos = (input.project ? readProject(input.base, input.project)?.repos : undefined) ?? [];
	const listed = repos.find((repo) => sameFolder(repo.path, input.repoDir));
	if (listed) return { ok: true, flag: listed.name };
	if (sameFolder(input.dashboard ?? dashboardHome(), input.repoDir)) return { ok: true, flag: DASHBOARD_REPO_FLAG };
	return { ok: true, flag: null, mergeRepo: realFolder(input.repoDir) };
}
