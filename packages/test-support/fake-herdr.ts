#!/usr/bin/env bun
// Stand-in for `herdr` in tests (the `pane get | split | run | close | send-text | send-keys | read` subset). Every call is logged to FAKE_LOG.
//   FAKE_HERDR_PANES  comma list of live pane ids (default "w7:p8")
//   FAKE_HERDR_MODE   submit (default: text then `enter` lands in FAKE_TRANSCRIPT) | never | fail
//   FAKE_HERDR_PLAIN  "1": `pane read` prints plain text instead of JSON
//   FAKE_SCREEN       JSON array of lines `pane read` returns
//   FAKE_SCREEN_FILE  a file read at each call in place of FAKE_SCREEN
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { onType, promptLost, withBox } from './fake-box.ts';

/** FAKE_SCREEN_FILE, when set, is read at each call, so a test can change what the pane shows while the server runs. */
const screenJson = (): string => (process.env.FAKE_SCREEN_FILE && existsSync(process.env.FAKE_SCREEN_FILE) ? readFileSync(process.env.FAKE_SCREEN_FILE, 'utf8') : process.env.FAKE_SCREEN || '[]');

const argv = process.argv.slice(2);
if (argv.length === 0) process.exit(0); // a bare run does nothing, so a stray invocation never logs or fails
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(['herdr', ...argv])}\n`);
const mode = process.env.FAKE_HERDR_MODE || 'submit';
if (mode === 'fail') process.exit(1);
const [group, cmd, pane, ...rest] = argv;
// Panes `split` made (and `close` ended) are kept beside FAKE_LOG.
const splitFile = process.env.FAKE_LOG ? `${process.env.FAKE_LOG}.herdr-panes` : null;
const splits: string[] = splitFile && existsSync(splitFile) ? (JSON.parse(readFileSync(splitFile, 'utf8')) as string[]) : [];
const saveSplits = (next: string[]) => splitFile && writeFileSync(splitFile, JSON.stringify(next));
const live = pane !== undefined && [...(process.env.FAKE_HERDR_PANES ?? 'w7:p8').split(','), ...splits].includes(pane);
if (group !== 'pane' || !live) {
	if (cmd === 'get') console.error(JSON.stringify({ error: { code: 'pane_not_found' } }));
	process.exit(1);
}
const pendingFile = process.env.FAKE_LOG ? `${process.env.FAKE_LOG}.herdr-typed` : null;

if (cmd === 'split') {
	const made = `w7:p${100 + splits.length}`;
	saveSplits([...splits, made]);
	console.log(JSON.stringify({ result: { pane: { pane_id: made } } }));
} else if (cmd === 'close') saveSplits(splits.filter((other) => other !== pane));
else if (cmd === 'run') console.log('{}');
else if (cmd === 'get') console.log(JSON.stringify({ result: { pane: { pane_id: pane } } }));
else if (cmd === 'send-text') {
	if (pendingFile) writeFileSync(pendingFile, rest[0] ?? '');
	onType();
} else if (cmd === 'send-keys') {
	if (rest[0] === 'enter' && mode === 'submit' && pendingFile && existsSync(pendingFile) && process.env.FAKE_TRANSCRIPT) {
		if (!promptLost()) appendFileSync(process.env.FAKE_TRANSCRIPT, `${JSON.stringify({ type: 'user', uuid: `u-${Date.now()}`, timestamp: new Date().toISOString(), message: { role: 'user', content: readFileSync(pendingFile, 'utf8') } })}\n`);
		writeFileSync(pendingFile, '');
	}
} else if (cmd === 'read') {
	const lines: unknown = JSON.parse(withBox(screenJson(), pendingFile && existsSync(pendingFile) ? readFileSync(pendingFile, 'utf8') : ''));
	const text = (Array.isArray(lines) ? lines.map(String) : []).join('\n');
	console.log(process.env.FAKE_HERDR_PLAIN === '1' ? text : JSON.stringify({ result: { read: { text, source: 'visible' } } }));
}
