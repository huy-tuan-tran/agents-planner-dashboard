// What the Brainstorm session may do inside its Brainstorm workspace beyond writing files (the user, 2026-12-09: "i want the Brainstorm can actual edit but only in it
// local environment ... a environment for it experiment so that it can dicuss with me just dont touch edit in outer place"; specs/addons/chat-engine.md, "The Brainstorm
// workspace"): one command, `bun <home>/apps/cli/brainstorm-workspace.ts <subcommand> ...`, with the subcommands, limits and refusals below. The policy
// (apps/server/src/addons/chat-engine/chat-host/ask-policy.ts), the command itself (apps/cli/brainstorm-workspace.ts) and the orientation text all read these constants.

export const WORKSPACE_TOOL = 'brainstorm-workspace.ts';
export const WORKSPACE_COMMANDS: readonly string[] = ['status', 'clone', 'fetch', 'clone-url', 'run', 'serve', 'stop', 'shot', 'clean'];

/**
 * The subcommands that leave a process of the session's own running (a command, a throwaway dashboard) are SWITCHED OFF in the policy until the open findings of the security
 * review are fixed (specs/addons/chat-engine.md, "Open issues before `run` and `serve` are switched on"): a process the session controls can swap a folder of the workspace
 * for a link while a tool call checks and then opens it, and can read the environment of every process of the user's. Flip this one constant, and nothing else, to switch them on.
 */
export const WORKSPACE_PROCESSES_ENABLED = false;
export const WORKSPACE_PROCESS_COMMANDS: readonly string[] = ['run', 'serve'];
/** The subcommands the session is told about and may run now. */
export const workspaceCommandsOn = (): string[] => WORKSPACE_COMMANDS.filter((name) => WORKSPACE_PROCESSES_ENABLED || !WORKSPACE_PROCESS_COMMANDS.includes(name));

/** One line of usage per subcommand, for what the session is told; a test keeps its keys and WORKSPACE_COMMANDS equal. */
export const WORKSPACE_USAGE: Readonly<Record<string, string>> = {
	status: 'status',
	clone: 'clone <repo name>',
	fetch: 'fetch <https url> [--out <file name>]',
	'clone-url': 'clone-url <https git url>',
	run: "run [--cwd <folder in the workspace>] [--timeout <seconds>] '<shell command>'",
	serve: 'serve <clone folder name> [--seconds <n>]',
	stop: 'stop [<server name>]',
	shot: 'shot (<http://127.0.0.1:port/path of your own running server> | <html file in the workspace>) --out <name.png> [--width <px>] [--height <px>] [--dark]',
	clean: 'clean',
};

/** The options of each subcommand that take a value, and those that take none. */
export const WORKSPACE_VALUE_FLAGS: Readonly<Record<string, readonly string[]>> = { fetch: ['--out'], run: ['--cwd', '--timeout'], serve: ['--seconds'], shot: ['--out', '--width', '--height'] };
export const WORKSPACE_SWITCHES: Readonly<Record<string, readonly string[]>> = { shot: ['--dark'] };
/** The subcommands that take one plain name (a repo of the project, a clone folder or a server of the workspace). */
export const WORKSPACE_NAME_ARG: Readonly<Record<string, { required: boolean }>> = { clone: { required: true }, serve: { required: true }, stop: { required: false } };

/** The subcommands that take one https URL (downloads: data only comes in, domain/brainstorm-download.ts). */
export const WORKSPACE_URL_ARG: readonly string[] = ['fetch', 'clone-url'];

export const WORKSPACE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The limits: the whole workspace, a `run`, a throwaway dashboard, and the loopback ports its processes may bind and reach (a band that no real dashboard uses). */
export const WORKSPACE_LIMITS = {
	totalBytes: 2 * 1024 * 1024 * 1024,
	runSecondsDefault: 120,
	runSecondsMax: 600,
	runOutputBytes: 200_000,
	serverSecondsDefault: 30 * 60,
	serverSecondsMax: 60 * 60,
	serversMax: 2,
	shotSeconds: 45,
	portFirst: 48200,
	portLast: 48299,
} as const;

/** Folders the wrapper keeps inside the workspace for its commands: their home, their temp folder and the scratch data folders of throwaway dashboards. */
export const WORKSPACE_HOME_FOLDER = '.home';
export const WORKSPACE_TMP_FOLDER = '.tmp';
export const WORKSPACE_SCRATCH_FOLDER = '.scratch';

// Programs a `run` command never starts and forms that reach beyond the workspace. A tripwire, as the guard hook is: the operating system's sandbox profile
// (packages/core/src/integrations/brainstorm-sandbox.ts) is the boundary, so a script that builds one of these names at run time still gets nowhere.
const NEVER_PROGRAMS = new Set(['sudo', 'su', 'doas', 'ssh', 'scp', 'sftp', 'rsync', 'open', 'osascript', 'launchctl', 'security', 'defaults', 'networksetup', 'screencapture', 'pbcopy', 'pbpaste', 'killall', 'pkill', 'nc', 'ncat', 'telnet', 'tmux', 'orca', 'claude']);
const NEVER_GIT = /\bgit\b[^|;&]*\b(push|remote\s+(add|set-url)|worktree|config\s+--(global|system)|credential)\b/;

/** Why a `run` command is refused at once (a program or form that leaves the workspace), or null. The sandbox decides what really runs. */
export function runCommandRefusal(command: string): string | null {
	if (!command.trim()) return 'an empty command';
	if (command.length > 4000) return 'a command of more than 4000 characters: put it in a script file in the workspace and run that';
	if (command.includes('\0')) return 'a NUL in the command';
	for (const word of command.split(/[^A-Za-z0-9_.\/-]+/)) {
		const name = word.split('/').at(-1) ?? '';
		if (NEVER_PROGRAMS.has(name)) return `"${name}" is never run here (it leaves the workspace: no sudo, ssh, open, osascript, launchctl, other sessions or the network)`;
	}
	if (NEVER_GIT.test(command)) return 'that form reaches beyond the workspace (no push, remote, worktree or global config; a copy of a repo is made by `clone <repo name>`)';
	return null;
}
