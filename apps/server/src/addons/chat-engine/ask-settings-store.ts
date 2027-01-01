// The Brainstorm session's saved model and effort, one choice per project, in the dashboard's runtime folder (`ask-settings.json`, never committed). Read on every
// Start and Restart; written only by POST /api/ask/control {action: settings}, after the allow lists (ask-settings.ts) passed.

import path from 'node:path';
import { askSettingsOf, DEFAULT_ASK_SETTINGS, type AskSettings } from '@agent-planner/core/domain/ask-settings.ts';
import { readJsonFile, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';

const file = (stateDir: string): string => path.join(stateDir, 'ask-settings.json');

function projectsOf(stateDir: string): Record<string, unknown> {
	const stored = readJsonFile(file(stateDir), null);
	const projects = typeof stored === 'object' && stored !== null ? (stored as Record<string, unknown>).projects : null;
	// A null-prototype object, so an id such as `__proto__` is only a key.
	return Object.assign(Object.create(null) as Record<string, unknown>, typeof projects === 'object' && projects !== null ? projects : {});
}

/** The project's saved choice: `default` for both when nothing is saved or the file is unreadable. */
export function readAskSettings(stateDir: string, projectId: string): AskSettings {
	const projects = projectsOf(stateDir);
	return Object.hasOwn(projects, projectId) ? askSettingsOf(projects[projectId]) : { ...DEFAULT_ASK_SETTINGS };
}

/** Saves the project's choice, keeping every other project's. */
export function writeAskSettings(stateDir: string, projectId: string, settings: AskSettings): void {
	const projects = projectsOf(stateDir);
	projects[projectId] = { model: settings.model, effort: settings.effort };
	writeFileAtomic(file(stateDir), `${JSON.stringify({ projects }, null, '\t')}\n`);
}
