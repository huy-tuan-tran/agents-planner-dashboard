// Old name of the Reports library, kept so existing instructions keep working: a report is now a doc of kind `report` (see docs.ts).
//   reports.ts add --title "<title>" (--body-file <path> | --body "<markdown>") [--task <id>] --trace <id|new>   = docs.ts add ... --kind report
//   reports.ts list | show <id> | edit <id> ... | history <id> | attach <id> <image>... | archive <id> | restore <id>
// Every command is forwarded to docs.ts with the same arguments (`archive` is docs.ts `remove`); `list` shows only reports.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [command, ...rest] = process.argv.slice(2);
const FORWARD: Readonly<Record<string, readonly string[]>> = { add: ['add', '--kind', 'report'], list: ['list', '--kind', 'report'], show: ['show'], edit: ['edit'], history: ['history'], attach: ['attach'], archive: ['remove'], restore: ['restore'] };
const forward = command !== undefined && Object.hasOwn(FORWARD, command) ? FORWARD[command] : undefined;

if (!forward) {
	console.error('usage: reports.ts add --title "<title>" --body-file <path> --trace <id|new> | list [--json] | show <id> | edit <id> ... | history <id> | attach <id> <image>... | archive <id> | restore <id>   (reports are docs of kind "report": see docs.ts)');
	process.exit(2);
}
const docs = path.join(path.dirname(fileURLToPath(import.meta.url)), 'docs.ts');
const result = spawnSync(process.execPath, [docs, ...forward, ...rest], { stdio: 'inherit' });
process.exit(result.status ?? 1);
