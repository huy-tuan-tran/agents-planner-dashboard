// The `scripts.setup` block init.ts --orca-setup prints for a project's tracked orca.yaml, and the one edit --write makes to that file.
// The block holds no absolute path: each person who wants the links sets AGENT_PLANNER_HOME where Orca's setup shell sees it, and without it
// setup prints one line and skips, so teammates who do not use the dashboard are not affected.
// orca.yaml is edited as text (there is no YAML library here, and none may be added): the block goes in only where its place is certain, never
// into a setup script someone already wrote.

/** The one shell line Orca's setup runs. */
export const ORCA_SETUP_LINE = 'if [ -n "$AGENT_PLANNER_HOME" ]; then bun "$AGENT_PLANNER_HOME/apps/cli/worktree-setup.ts"; else echo "agent-planner: AGENT_PLANNER_HOME not set, links skipped"; fi';

export const ORCA_SETUP_BLOCK = `scripts:\n  setup: |\n    ${ORCA_SETUP_LINE}\n`;

/**
 * orca.yaml with the setup block added. unchanged: it already runs worktree-setup.ts; refused: it already has a setup script (or a `scripts`
 * value that is not a mapping), which only its owner can merge.
 */
export type OrcaYamlEdit = { outcome: 'added'; text: string } | { outcome: 'unchanged' } | { outcome: 'refused'; reason: string };

const TOP_LEVEL_SCRIPTS_RE = /^scripts:[ \t]*(#.*)?$/;

/** `existing` is the file's text, or null when there is no orca.yaml. */
export function addOrcaSetup(existing: string | null): OrcaYamlEdit {
	if (existing === null || !existing.trim()) return { outcome: 'added', text: ORCA_SETUP_BLOCK };
	if (existing.includes('apps/cli/worktree-setup.ts')) return { outcome: 'unchanged' };
	const lines = existing.split('\n');
	const scriptsAt = lines.findIndex((line) => line.startsWith('scripts:'));
	if (scriptsAt === -1) return { outcome: 'added', text: `${existing.replace(/\n*$/, '\n')}${ORCA_SETUP_BLOCK}` };
	if (!TOP_LEVEL_SCRIPTS_RE.test(lines[scriptsAt] ?? '')) return { outcome: 'refused', reason: '`scripts` is not a mapping of scripts' };
	const children: string[] = [];
	for (const line of lines.slice(scriptsAt + 1)) {
		if (line.trim() && !/^[ \t]/.test(line)) break;
		children.push(line);
	}
	if (children.some((line) => /^[ \t]+setup:/.test(line))) return { outcome: 'refused', reason: 'it already has a `scripts.setup`: add the line to that script by hand' };
	const indent = /^([ \t]+)\S/.exec(children.find((line) => /^[ \t]+[^\s#]/.test(line)) ?? '')?.[1] ?? '  ';
	const setup = [`${indent}setup: |`, `${indent}${indent}${ORCA_SETUP_LINE}`];
	return { outcome: 'added', text: [...lines.slice(0, scriptsAt + 1), ...setup, ...lines.slice(scriptsAt + 1)].join('\n') };
}
