// A session registry (sessions.json) as a test sets it up. Tests write only the fields a case needs: a hand-made or older registry has no
// registeredAt, and a session registered outside Orca has no terminal. core's writeRegistry takes complete entries, so this writes the
// same file (same path, same JSON layout) from partial ones.
import { mkdirSync } from 'node:fs';
import { writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import { registryPaths } from '@agent-planner/core/storage/sessions.ts';
import type { MainSessionEntry } from '@agent-planner/core/types/sessions.ts';

export type TestRegistryEntry = Pick<MainSessionEntry, 'sessionId'> & Partial<MainSessionEntry>;

/** `projects` may be left out: a registry written before projects existed has none, and readRegistry reads it as empty. */
export type TestRegistry = { plans: Record<string, TestRegistryEntry>; projects?: Record<string, TestRegistryEntry>; workers: string[] };

export function writeTestRegistry(stateDir: string, registry: TestRegistry): void {
	mkdirSync(stateDir, { recursive: true });
	writeFileAtomic(registryPaths(stateDir).file, `${JSON.stringify(registry, null, 2)}\n`);
}
