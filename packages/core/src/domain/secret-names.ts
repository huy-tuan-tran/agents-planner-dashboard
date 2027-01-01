// The file names and folders that mark a secret, for every reader that must never print one: the Brainstorm session's policy (Read, Grep, Glob,
// command arguments and git's pathspec exclusions, apps/server/src/addons/chat-engine/chat-host/ask-policy.ts) and `plan.ts spec` (apps/cli/plan.ts).
// Matched in any letter case: macOS opens `.ENV` as `.env`. Behaviour: specs/core/terminal-and-chat.md, "The Brainstorm session".

/** Secret file names, as basename globs: keys and certificates, .env files, package managers', git's, cloud and database credentials. */
export const SECRET_NAME_GLOBS: readonly string[] = [
	'.env*', '*.pem', 'id_*', '*.key', '*.p12', '*.pfx', '*.p8', '*.keystore', '*.jks', '*.tfvars',
	'.npmrc', '.netrc', '.git-credentials', '.pgpass', '.pypirc', '.yarnrc.yml', '.vault-token', '.htpasswd',
	'credentials', 'credentials.json', 'auth.json', 'secret.*', 'secrets.*', 'settings.local.json',
	'.dockercfg', '*.ovpn', '*.gpg', 'kubeconfig', '.bash_history', '.pnpmrc',
];

/** SECRET_NAME_GLOBS as one pattern for a basename. */
const SECRET_BASENAME_RE = /^(\.env.*|.*\.pem|id_.*|.*\.key|.*\.p12|.*\.pfx|.*\.p8|.*\.keystore|.*\.jks|.*\.tfvars|\.npmrc|\.netrc|\.git-credentials|\.pgpass|\.pypirc|\.yarnrc\.yml|\.vault-token|\.htpasswd|credentials|credentials\.json|auth\.json|secrets?\..*|settings\.local\.json|\.dockercfg|.*\.ovpn|.*\.gpg|kubeconfig|\.bash_history|\.pnpmrc)$/i;

/** Folders whose every file is a secret, whatever its name (`.git/config` holds remote URLs with tokens, `.ssh/deploy_key`, `.aws/config`). */
export const SECRET_FOLDERS: readonly string[] = ['.git', '.ssh', '.aws', '.gnupg'];

/** Secret files known by their folder and name, whose name alone is common (`.docker/config.json`, `.kube/config`). */
export const SECRET_PATHS: readonly string[] = ['.docker/config.json', '.kube/config'];

/** Whether a path (or a `<rev>:<path>` word) names a secret: its last part a secret name, any part a secret folder, or it ends in a secret path. */
export function namesSecret(file: string): boolean {
	const parts = file.split(/[\\/:]/).filter((part) => part !== '');
	const lower = parts.map((part) => part.toLowerCase());
	if (lower.some((part) => SECRET_FOLDERS.includes(part))) return true;
	if (SECRET_BASENAME_RE.test(parts.at(-1) ?? '')) return true;
	const tail = lower.slice(-2).join('/');
	return SECRET_PATHS.includes(tail);
}
