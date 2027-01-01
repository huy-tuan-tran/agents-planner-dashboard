// The rule tags a case's graders carry, and where each one's source text lives. A tag points at a heading's text, never a number: numbers
// drift when a section is added, the heading text is what the harness change actually touched.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';

export interface RuleSource {
	/** Path relative to the harness root. */
	file: string;
	/** The heading line without its `#` marks, or '' when the whole file is the source. */
	heading: string;
}

export type RuleResolution = ({ ok: true; warning?: string } & RuleSource) | { ok: false; error: string };

/** The tag families and what each one points at. */
export const RULE_TAGS: Record<string, string> = {
	'rule:<n>': 'skills/agent-planner/SKILL.md, the "### <n>. ..." heading',
	'loop:<n>': 'skills/agent-planner/references/playbook.md, the "## <n>. ..." heading',
	'playbook:<n>': 'skills/agent-planner/references/playbook.md, the "## <n>. ..." heading',
	'toolbox:<cli>': 'skills/agent-planner/references/toolbox.md, the "## <cli>.ts" heading',
	'hook:<remind|finish-check|session-start>': 'apps/hooks/<name>.ts',
	'cli:<script>': 'apps/cli/<script>.ts',
	sessions: 'specs/core/workflow.md',
	'verify-card:<topic>': 'skills/verify-cards/SKILL.md (a warning while it does not exist)',
	'step:<skill>:<n>': 'skills/<skill>/SKILL.md, the "## <n>. ..." heading (a warning while the skill does not exist)',
};

const SKILL_FILE = 'skills/agent-planner/SKILL.md';
const PLAYBOOK_FILE = 'skills/agent-planner/references/playbook.md';
const TOOLBOX_FILE = 'skills/agent-planner/references/toolbox.md';
const WORKFLOW_FILE = 'specs/core/workflow.md';
const VERIFY_FILE = 'skills/verify-cards/SKILL.md';
const HOOKS = ['remind', 'finish-check', 'session-start'];
const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

function headingLines(file: string, level: number): string[] {
	const marks = '#'.repeat(level);
	return readFileSync(file, 'utf8')
		.split('\n')
		.filter((line) => line.startsWith(`${marks} `))
		.map((line) => line.slice(level + 1).trim());
}

function numberedHeading(harnessRoot: string, tag: string, file: string, level: number, number: string): RuleResolution {
	const found = headingLines(path.join(harnessRoot, file), level).find((heading) => heading.startsWith(`${number}.`));
	return found ? { ok: true, file, heading: found } : { ok: false, error: `${tag}: no "${'#'.repeat(level)} ${number}. ..." heading in ${file}` };
}

/** The file and heading a tag stands for, read from the harness files, or why it stands for nothing. */
export function resolveRule(tag: string, harnessRoot: string): RuleResolution {
	const colon = tag.indexOf(':');
	const family = colon < 0 ? tag : tag.slice(0, colon);
	const arg = colon < 0 ? '' : tag.slice(colon + 1);
	try {
		switch (family) {
			case 'rule':
				return /^\d+$/.test(arg) ? numberedHeading(harnessRoot, tag, SKILL_FILE, 3, arg) : { ok: false, error: `${tag}: expected rule:<number>` };
			case 'loop':
			case 'playbook':
				return /^\d+$/.test(arg) ? numberedHeading(harnessRoot, tag, PLAYBOOK_FILE, 2, arg) : { ok: false, error: `${tag}: expected ${family}:<number>` };
			case 'toolbox': {
				if (!NAME_RE.test(arg)) return { ok: false, error: `${tag}: expected toolbox:<cli>` };
				const found = headingLines(path.join(harnessRoot, TOOLBOX_FILE), 2).find((heading) => heading.startsWith(`${arg}.ts`));
				return found ? { ok: true, file: TOOLBOX_FILE, heading: found } : { ok: false, error: `${tag}: no "## ${arg}.ts" heading in ${TOOLBOX_FILE}` };
			}
			case 'hook':
				return HOOKS.includes(arg) && existsSync(path.join(harnessRoot, 'apps/hooks', `${arg}.ts`)) ? { ok: true, file: `apps/hooks/${arg}.ts`, heading: '' } : { ok: false, error: `${tag}: hook must be one of ${HOOKS.join(', ')}` };
			case 'cli': {
				const file = `apps/cli/${arg}.ts`;
				return NAME_RE.test(arg) && existsSync(path.join(harnessRoot, file)) ? { ok: true, file, heading: '' } : { ok: false, error: `${tag}: no ${file}` };
			}
			case 'sessions':
				return arg === '' && existsSync(path.join(harnessRoot, WORKFLOW_FILE)) ? { ok: true, file: WORKFLOW_FILE, heading: '' } : { ok: false, error: `${tag}: expected plain "sessions" with ${WORKFLOW_FILE} present` };
			case 'verify-card':
				if (!NAME_RE.test(arg)) return { ok: false, error: `${tag}: expected verify-card:<topic>` };
				return existsSync(path.join(harnessRoot, VERIFY_FILE)) ? { ok: true, file: VERIFY_FILE, heading: '' } : { ok: true, file: VERIFY_FILE, heading: '', warning: `${tag}: ${VERIFY_FILE} does not exist yet` };
			case 'step': {
				const [skill = '', number = ''] = arg.split(':');
				if (!NAME_RE.test(skill) || !/^\d+$/.test(number)) return { ok: false, error: `${tag}: expected step:<skill>:<number>` };
				const file = `skills/${skill}/SKILL.md`;
				// A case written before its skill (the "before" round of a new skill) still runs; the tag points at nothing until the skill lands.
				return existsSync(path.join(harnessRoot, file)) ? numberedHeading(harnessRoot, tag, file, 2, number) : { ok: true, file, heading: '', warning: `${tag}: ${file} does not exist yet` };
			}
			default:
				return { ok: false, error: `unknown rule tag "${tag}" (families: ${Object.keys(RULE_TAGS).join(', ')})` };
		}
	} catch (err) {
		return { ok: false, error: `${tag}: ${errorMessage(err)}` };
	}
}
