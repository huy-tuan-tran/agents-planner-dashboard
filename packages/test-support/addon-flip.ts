// Turns an add-on on or off the way the user does, for a test: the real `addons.ts on|off` in one data folder, citing (`--user-msg`) a message of the user's the ledger
// holds (packages/core/src/storage/user-messages.ts; specs/addons/README.md, "The switch"). One flipper per test file; `stop` removes its scratch folder.
import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddonId } from '@agent-planner/core/domain/addons.ts';
import { userSays } from './user-says.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SESSION = '55555555-5555-4555-8555-555555555555';

export interface AddonFlipper {
	/** `addons.ts on|off <id>` on the dashboard whose data folder is `dataDir`, with the user's recorded message "please turn <id> on|off". */
	flip: (dataDir: string, id: AddonId, on: boolean) => SpawnSyncReturns<string>;
	stop: () => void;
}

export function addonFlipper(): AddonFlipper {
	const root = mkdtempSync(path.join(tmpdir(), 'addon-flip-'));
	let typedAt = Date.now();
	return {
		flip(dataDir, id, on) {
			const words = `please turn ${id} ${on ? 'on' : 'off'}`;
			// Each message is written after the one before it, so the add-on's last switch never makes the words too old.
			typedAt = Math.max(typedAt + 1000, Date.now() + 1000);
			const msg = userSays(dataDir, 'addons-test', words, { minutes: (typedAt - Date.now()) / 60_000 });
			return spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/addons.ts'), on ? 'on' : 'off', id, '--user-msg', msg, '--trace', 'new'], {
				encoding: 'utf8',
				env: { ...process.env, DASHBOARD_PLANS_BASE: dataDir, CLAUDE_CODE_SESSION_ID: SESSION },
			});
		},
		stop: () => rmSync(root, { recursive: true, force: true }),
	};
}
