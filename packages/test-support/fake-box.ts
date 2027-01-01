// What the fake terminals share to act like Claude Code's input box. All opt-in:
//   FAKE_ECHO_BOX=1       an empty prompt line of the screen ("❯ ") shows the text typed and not yet entered
//   FAKE_SCREEN_ON_TYPE   a file that, when it exists, replaces FAKE_SCREEN_FILE as soon as text is typed (a dialog that opens under the keys)
//   FAKE_LOST_FILE        while this file exists, an entered prompt leaves the box and reaches no transcript
import { copyFileSync, existsSync } from 'node:fs';

export function onType(): void {
	const { FAKE_SCREEN_ON_TYPE: after, FAKE_SCREEN_FILE: screen } = process.env;
	if (after && screen && existsSync(after)) copyFileSync(after, screen);
}

export const promptLost = (): boolean => Boolean(process.env.FAKE_LOST_FILE && existsSync(process.env.FAKE_LOST_FILE));

const RULE_RE = /^\s*─{5,}/;
const UNSENT_RE = /^❯ (?!\d+\.)(.+)$/;

/** What the real Orca answers for a screen with unsent text: the prompt line comes back empty and the text is in `draft`, never in `tail`. */
export function withoutDraft(lines: unknown): { tail: unknown; draft?: string } {
	if (!Array.isArray(lines)) return { tail: lines };
	const tail = lines.map(String);
	const at = tail.findIndex((line, index) => UNSENT_RE.test(line) && RULE_RE.test(tail[index - 1] ?? ''));
	const draft = UNSENT_RE.exec(tail[at] ?? '')?.[1];
	return draft === undefined ? { tail } : { tail: tail.with(at, '❯'), draft };
}

export function withBox(screenJson: string, held: string): string {
	if (!held || process.env.FAKE_ECHO_BOX !== '1') return screenJson;
	const lines: unknown = JSON.parse(screenJson);
	return JSON.stringify(Array.isArray(lines) ? lines.map((line) => (line === '❯ ' ? `❯ ${held}` : String(line))) : []);
}
