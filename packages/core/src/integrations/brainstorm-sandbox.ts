// The operating system's fence around what the Brainstorm session runs in its Brainstorm workspace (the user, 2026-12-09: it may "full edit" in its workspace "and
// dont touch edit in outer place"; specs/addons/chat-engine.md, "The Brainstorm workspace"). On macOS it is a Seatbelt profile (`sandbox-exec -f`), made here as text so
// a test can run real commands through the very profile the command uses. Claude Code's own sandbox cannot be the fence for these commands: the session's one other
// write command (ask-card.ts) needs the project's data folder, and a sandbox cannot be stacked on another one.
//
// What the profile enforces, for a command's whole process tree (the profile is inherited, a child cannot drop it):
//   writes     only inside the workspace (and /dev/null): every other path is refused by the kernel, a symlink to it too (the real path counts)
//   reads      anything but a secret: dot-files and dot-folders directly in the home (but the tool folders `readAllow` names), the home's Library, the shared temp
//              folders, every `.runtime` and `.git` folder outside the workspace, every secret name (packages/core/src/domain/secret-names.ts), any `library/asks` folder
//   network    none, but loopback on the ports in `ports` (the band no real dashboard uses, or the one port a screenshot needs); unix sockets never
//   processes  no signal to a process that is not its own, no sudo, ssh, open, osascript, launchctl or security, and no preference write, no mach service that opens an app, sends an Apple event or resolves a name (DNS)
// `kind: 'browser'` keeps the file and network rules and lets the mach services a headless browser needs.

import path from 'node:path';
import { SECRET_FOLDERS, SECRET_NAME_GLOBS, SECRET_PATHS } from '../domain/secret-names.ts';

export interface SandboxProfileOptions {
	/** The Brainstorm workspace, real path. */
	workspace: string;
	/** The user's home folder, real path. */
	home: string;
	/** Folders under the home's dot-folders the tools need (the bun and node installs): readable though a dot-folder. */
	readAllow?: readonly string[];
	/** The loopback ports its processes may bind and connect to. */
	ports: readonly number[];
	/** The dashboard data folder, real path: its `library/asks` is never read. */
	dataDir?: string;
	kind: 'run' | 'browser';
	/** The folders (and only they) its processes may write, real paths; default the workspace alone. The workspace stays readable either way. */
	writeRoots?: readonly string[];
	/** Folders inside a write root that stay unwritable. */
	noWrite?: readonly string[];
	/** No `.git` folder is read outside the workspace, even under a `readAllow` folder. */
	denyGitOutside?: boolean;
}

const quote = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** A regex of the Seatbelt dialect (POSIX extended, written with no backslash) that matches `text` literally, in any letter case. */
const regexEscape = (text: string): string =>
	[...text]
		.map((char) => {
			if (char.toLowerCase() !== char.toUpperCase()) return `[${char.toLowerCase()}${char.toUpperCase()}]`;
			return char === '^' ? '[\\^]' : /[.$*+?()[\]{}|\\]/.test(char) ? `[${char}]` : char;
		})
		.join('');
/** A secret name glob (`.env*`, `*.pem`, `id_*`) as a regex of one path part. */
const globRegex = (glob: string): string => glob.split('*').map(regexEscape).join('[^/]*');
const rx = (pattern: string): string => `(regex #"${pattern.replace(/"/g, '""')}")`;

/** The secret files and folders as Seatbelt regexes (any depth, any letter case): the names, the secret folders but `.git`, the secret paths, `.runtime`. */
export function secretRegexes(): string[] {
	const names = `/(${SECRET_NAME_GLOBS.map(globRegex).join('|')})$`;
	const folders = SECRET_FOLDERS.filter((folder) => folder !== '.git').map((folder) => `/${regexEscape(folder)}(/|$)`);
	const paths = SECRET_PATHS.map((secret) => `/${regexEscape(secret)}$`);
	return [names, ...folders, ...paths, `/${regexEscape('.runtime')}(/|$)`];
}

/** The mach services a command may look up: names, users, logging and the keychain trust stores the tools use; none that opens an app or sends an Apple event. */
const RUN_MACH_SERVICES = ['com.apple.system.opendirectoryd.libinfo', 'com.apple.logd', 'com.apple.system.logger', 'com.apple.system.notification_center', 'com.apple.cfprefsd.daemon', 'com.apple.cfprefsd.agent', 'com.apple.trustd', 'com.apple.SecurityServer', 'com.apple.system.opendirectoryd.membership'];

export function seatbeltProfile(options: SandboxProfileOptions): string {
	const { workspace, home, ports, kind } = options;
	const lines: string[] = ['(version 1)', '(allow default)'];
	// Writes: the workspace and the null device, nothing else.
	const writable = (options.writeRoots ?? [workspace]).map((folder) => `(subpath ${quote(folder)})`).join(' ');
	lines.push('(deny file-write*)', `(allow file-write* ${writable} (literal "/dev/null") (literal "/dev/dtracehelper"))`);
	if (options.noWrite?.length) lines.push(`(deny file-write* ${options.noWrite.map((folder) => `(subpath ${quote(folder)})`).join(' ')})`);
	// Reads: what is never read, then the tool folders and the workspace given back, then the secret names (also inside the workspace).
	const dotHome = `^${regexEscape(home)}/[.]`;
	const denied = [rx(dotHome), `(subpath ${quote(`${home}/Library`)})`, '(subpath "/private/var/folders")', '(subpath "/private/tmp")', '(subpath "/private/var/db")', '(subpath "/private/var/root")', rx(`/${regexEscape('.git')}(/|$)`)];
	if (options.dataDir) denied.push(`(subpath ${quote(path.join(options.dataDir, 'library', 'asks'))})`);
	lines.push(`(deny file-read-data ${denied.join(' ')})`);
	lines.push(`(allow file-read-metadata (subpath ${quote(`${home}/Library`)}))`);
	const readAllow = (options.readAllow ?? []).map((folder) => `(subpath ${quote(folder)})`);
	lines.push(`(allow file-read-data file-read-metadata (subpath ${quote(workspace)})${readAllow.length ? ` ${readAllow.join(' ')}` : ''})`);
	lines.push(`(deny file-read-data ${secretRegexes().map(rx).join(' ')})`);
	// A readAllow folder gives `.git` back too: with `denyGitOutside` refused again outside the workspace (a clone's own .git stays readable; a clone command needs its source's).
	if (options.denyGitOutside) lines.push(`(deny file-read-data (require-all ${rx(`/${regexEscape('.git')}(/|$)`)} (require-not (subpath ${quote(workspace)}))))`);
	// A readAllow folder that holds the data folder gives `library/asks` back: refused again.
	if (options.dataDir) lines.push(`(deny file-read-data (subpath ${quote(path.join(options.dataDir, 'library', 'asks'))}))`);
	// Network: none, but loopback on the listed ports (the one list for connecting, binding and accepting).
	lines.push('(deny network*)');
	if (ports.length > 0) {
		const each = (kindOfRule: string, side: 'remote' | 'local') => ports.map((port) => `(allow ${kindOfRule} (${side} ip "localhost:${port}"))`).join(' ');
		lines.push(each('network-outbound', 'remote'), each('network-bind', 'local'), each('network-inbound', 'local'));
	}
	// Preferences are the one write that does not go through a path (cfprefsd): refused too.
	lines.push('(deny user-preference-write)');
	// Processes: only its own, and none of the programs that reach an app, another account or another machine.
	lines.push('(deny signal (target others))', '(deny process-exec (literal "/usr/bin/sudo") (literal "/usr/bin/su") (literal "/usr/bin/ssh") (literal "/usr/bin/scp") (literal "/usr/bin/sftp") (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/bin/launchctl") (literal "/usr/bin/security") (literal "/usr/bin/screencapture"))');
	if (kind === 'run') lines.push('(deny mach-lookup)', `(allow mach-lookup ${RUN_MACH_SERVICES.map((service) => `(global-name ${quote(service)})`).join(' ')})`);
	else lines.push('(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd") (global-name "com.apple.coreservices.appleevents") (global-name "com.apple.hiservices-xpcservice"))');
	return `${lines.join('\n')}\n`;
}
