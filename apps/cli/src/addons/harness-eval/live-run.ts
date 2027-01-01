// The runs still going: `run` refuses to start a duplicate of one (same cases, variant and harness), since a run detaches its runner and a second
// launch by hand would spend the same sessions twice.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { readRun } from './results.ts';

export const RUNNER_PID_FILE = 'runner.pid';

/** What makes two runs the same measurement: the cases, and the harness fingerprint (which holds the variant). */
export interface RunKey {
	cases: string[];
	variant: string;
	fingerprint: string;
}

/** The pid of the runner still writing a run, or null. */
export function runnerPid(dir: string): number | null {
	try {
		const pid = Number(readFileSync(path.join(dir, RUNNER_PID_FILE), 'utf8').trim());
		return Number.isInteger(pid) && pid > 0 ? pid : null;
	} catch {
		return null;
	}
}

/** The id of a live run (its runner process is alive, so it is not finished or dead) with the same cases, variant and harness as `key`, or null. */
export function liveDuplicate(runsFolder: string, key: RunKey, alive: (pid: number) => boolean = processAlive): string | null {
	if (!existsSync(runsFolder)) return null;
	const wanted = [...key.cases].sort().join('\n');
	for (const name of readdirSync(runsFolder).sort()) {
		const dir = path.join(runsFolder, name);
		const run = readRun(dir);
		if (!run || run.variant !== key.variant || run.harness.fingerprint !== key.fingerprint) continue;
		if ([...run.cases].sort().join('\n') !== wanted) continue;
		const pid = runnerPid(dir);
		if (pid !== null && alive(pid)) return run.id;
	}
	return null;
}
