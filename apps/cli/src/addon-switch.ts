// Whether an add-on is on for the dashboard a CLI acts on (specs/addons/README.md, "The switch"): that dashboard's own addons.json, read now (a CLI
// is one short process), and the add-on's default when no data folder can be found or the file cannot be used. A test override wins first.

import { isAddonOn } from '@agent-planner/core/domain/addons.ts';
import type { AddonId } from '@agent-planner/core/domain/addons.ts';
import { isAddonOnIn } from '@agent-planner/core/domain/addon-switch.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';

/** `base` is the data folder the command acts on (default: the one the environment names). */
export function addonOnFor(id: AddonId, base?: string, env: NodeJS.ProcessEnv = process.env): boolean {
	try {
		return isAddonOnIn(base ?? dataDir(env), id);
	} catch {
		return isAddonOn(id);
	}
}
