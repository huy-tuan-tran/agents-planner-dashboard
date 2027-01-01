#!/usr/bin/env bun
// Stand-in for `tmux` in tests. State lives in FAKE_TMUX_DIR (sessions.json); every call is logged to FAKE_LOG.
//   FAKE_TMUX_PANES   comma list of extra live pane ids (default "%7")
//   FAKE_TMUX_MODE    submit (default: a typed line lands in FAKE_TRANSCRIPT on Enter) | enter (only on the 2nd Enter) | never | fail
//   FAKE_SCREEN       JSON array of lines `capture-pane` prints
//   FAKE_SCREEN_FILE  a file read at each call in place of FAKE_SCREEN
//   FAKE_TMUX_GLOBAL_ENV  the lines `show-environment -g` prints (a running server's environment); none: "no server running"
// A created session records the terminal identity variables (ORCA_*, HERDR_*, TMUX, TMUX_PANE, CLAUDECODE, CLAUDE_CODE_SESSION_ID) tmux was
// started with, as a real server would hand them to the pane, and gets its own pane id (%100 up): `display-message -t =<session>: '#{pane_id}'`
// prints it (`split-window -P` prints a new one, `kill-pane` ends it, '#{pane_pid}' is 1000 + its number), `display-message -t <pane> '#{session_name}'` its session and '#{socket_path}' FAKE_TMUX_DIR/socket. Commands joined by a ";" argument run in turn, as tmux runs them,
// stopping at the first that fails.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { onType, promptLost, withBox } from './fake-box.ts';

/** FAKE_SCREEN_FILE, when set, is read at each call, so a test can change what the pane shows while the server runs. */
const screenJson = (): string => (process.env.FAKE_SCREEN_FILE && existsSync(process.env.FAKE_SCREEN_FILE) ? readFileSync(process.env.FAKE_SCREEN_FILE, 'utf8') : process.env.FAKE_SCREEN || '[]');

const argv = process.argv.slice(2);
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(['tmux', ...argv])}\n`);
const mode = process.env.FAKE_TMUX_MODE || 'submit';
if (mode === 'fail') process.exit(1);
const dir = process.env.FAKE_TMUX_DIR;
const file = dir ? path.join(dir, 'sessions.json') : null;
type FakeSession = { cwd: string | undefined; command: string[]; env: Record<string, string>; pane?: string };
type PendingKeys = { text: string; presses: number };
// This fake wrote both state files itself, so a parsed file has the shape it was written with.
const sessions = (): Record<string, FakeSession> => (file && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, FakeSession>) : {});
const save = (value: Record<string, FakeSession>) => file && writeFileSync(file, JSON.stringify(value));
const pendingFile = dir ? path.join(dir, 'pending.json') : null;
const screenLines = (): string[] => {
	const held = pendingFile && existsSync(pendingFile) ? (JSON.parse(readFileSync(pendingFile, 'utf8')) as PendingKeys).text : '';
	const lines: unknown = JSON.parse(withBox(screenJson(), held));
	return Array.isArray(lines) ? lines.map(String) : [];
};

if (argv[0] === '-S') argv.splice(0, 2);
const bare = (target: string | undefined) => String(target ?? '').replace(/^=/, '').replace(/:$/, '');
const sessionOfPane = (pane: string) => Object.entries(sessions()).find(([, session]) => session.pane === pane)?.[0];
const live = (target: string | undefined) => bare(target) in sessions() || sessionOfPane(String(target)) !== undefined || (process.env.FAKE_TMUX_PANES ?? '%7').split(',').includes(bare(target));
const land = (text: string) => process.env.FAKE_TRANSCRIPT && !promptLost() && appendFileSync(process.env.FAKE_TRANSCRIPT, `${JSON.stringify({ type: 'user', uuid: `u-${Date.now()}`, timestamp: new Date().toISOString(), message: { role: 'user', content: text } })}\n`);

function nextPane(): string {
	const counter = dir ? path.join(dir, 'next-pane') : null;
	const next = counter && existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 100;
	if (counter) writeFileSync(counter, String(next + 1));
	return `%${next}`;
}

const paneProcess = (pane: string): number => 1000 + Number(pane.slice(1));

/** Runs one tmux command; -> its exit status. */
function run(cmd: string | undefined, args: string[]): number {
	const flag = (name: string) => args[args.indexOf(name) + 1];
	if (cmd === '-V') console.log('tmux 3.4');
	else if (cmd === 'has-session') {
		if (bare(flag('-t')) in sessions()) return 0;
		console.error(`can't find session: ${bare(flag('-t'))}`);
		return 1;
	}
	else if (cmd === 'new-session') {
		const all = sessions();
		const at = args.indexOf('-y') + 2;
		const identity = Object.entries(process.env).filter(([name]) => /^(ORCA_|HERDR_)/.test(name) || ['TMUX', 'TMUX_PANE', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID'].includes(name));
		const printed = args.includes('-P');
		const pane = nextPane();
		all[String(flag('-s'))] = { cwd: flag('-c'), command: args.slice(printed ? args.indexOf('-F') + 2 : at), env: Object.fromEntries(identity.map(([name, value]) => [name, String(value)])), pane };
		save(all);
		if (printed) console.log(`${pane} ${paneProcess(pane)}`);
	} else if (cmd === 'split-window') {
		if (!live(flag('-t'))) return 1;
		const all = sessions();
		const pane = nextPane();
		all[`split-${pane}`] = { cwd: flag('-c'), command: args.slice(args.indexOf('-F') + 2), env: {}, pane };
		// FAKE_TMUX_DIES: the command ends at once, so its pane is gone by the next look.
		if (!process.env.FAKE_TMUX_DIES) save(all);
		// FAKE_TMUX_DROPS_RECORDS: the session registry loses its peers while the pane is being made.
		const registry = process.env.FAKE_TMUX_DROPS_RECORDS;
		if (registry) {
			const stored = JSON.parse(readFileSync(registry, 'utf8')) as { projects: Record<string, { peers?: unknown }> };
			for (const entry of Object.values(stored.projects)) delete entry.peers;
			writeFileSync(registry, JSON.stringify(stored));
		}
		console.log(`${pane} ${paneProcess(pane)}`);
	} else if (cmd === 'kill-pane') {
		const all = sessions();
		const name = sessionOfPane(String(flag('-t')));
		if (name === undefined) return 1;
		delete all[name];
		save(all);
	} else if (cmd === 'kill-session') {
		const all = sessions();
		delete all[bare(flag('-t'))];
		save(all);
	} else if (cmd === 'display-message') {
		const target = String(flag('-t'));
		const format = args.at(-1) ?? '';
		if (format === '#{session_name}' && target.startsWith('%') && !(process.env.FAKE_TMUX_PANES ?? '%7').split(',').includes(target)) {
			const owner = sessionOfPane(target);
			if (owner === undefined) return 1;
			console.log(owner);
			return 0;
		}
		if (!live(target)) {
			console.error(`can't find pane: ${target}`);
			return 1;
		}
		if (format === '#{pane_pid}') console.log(paneProcess(target));
		else if (format === '#{socket_path}') console.log(dir ? path.join(dir, 'socket') : '/tmp/fake-tmux/default');
		else console.log(sessions()[bare(target)]?.pane ?? '%1');
	} else if (cmd === 'send-keys') {
		if (!live(flag('-t'))) return 1;
		if (args.includes('-l')) {
			// Typed text goes after what the input box already holds, as in Claude Code's box.
			if (pendingFile) {
				const held = existsSync(pendingFile) ? (JSON.parse(readFileSync(pendingFile, 'utf8')) as PendingKeys) : { text: '', presses: 0 };
				writeFileSync(pendingFile, JSON.stringify({ text: held.text + args[args.indexOf('--') + 1], presses: 0 }));
				onType();
			}
		} else if (args.at(-1) === 'Enter' && pendingFile && existsSync(pendingFile)) {
			const pending = JSON.parse(readFileSync(pendingFile, 'utf8')) as PendingKeys;
			// Like Claude Code: a backslash right before Enter becomes a new line in the box and nothing is submitted.
			if (pending.text.endsWith('\\')) {
				writeFileSync(pendingFile, JSON.stringify({ text: `${pending.text.slice(0, -1)}\n`, presses: 0 }));
				return 0;
			}
			pending.presses += 1;
			if (mode === 'submit' || (mode === 'enter' && pending.presses >= 2)) {
				land(pending.text);
				writeFileSync(pendingFile, JSON.stringify({ text: '', presses: 0 }));
			} else writeFileSync(pendingFile, JSON.stringify(pending));
		}
	} else if (cmd === 'show-environment') {
		if (process.env.FAKE_TMUX_GLOBAL_ENV === undefined) {
			console.error('no server running on /tmp/tmux-fake/default');
			return 1;
		}
		console.log(process.env.FAKE_TMUX_GLOBAL_ENV);
	} else if (cmd === 'capture-pane') {
		if (!live(flag('-t'))) return 1;
		console.log(screenLines().join('\n'));
	}
	return 0;
}

const commands: string[][] = [[]];
for (const arg of argv) {
	if (arg === ';') commands.push([]);
	else commands.at(-1)?.push(arg);
}
for (const [cmd, ...args] of commands) {
	const status = run(cmd, args);
	if (status !== 0) process.exit(status);
}
