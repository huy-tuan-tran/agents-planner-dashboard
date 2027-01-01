// A machine server for a test (apps/server/server.ts --machine, plan j-one-port): a list file of its own with one scratch data folder per named
// dashboard (each holding a plans/ folder), and the server on a free port, ready when the first dashboard answers. `prepare` fills a dashboard's
// data folder before the server starts; `list` puts the list file where the test needs it (a harness eval sandbox's, say).
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addDashboard } from '@agent-planner/core/storage/dashboard-list.ts';
import { freePort } from './free-port.ts';
import { waitForServer } from './wait-for-server.ts';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface MachineServer {
	origin: string;
	port: number;
	/** The list file it serves (AGENT_PLANNER_REGISTRY). */
	list: string;
	/** The data folder of a listed dashboard. */
	dataOf: (name: string) => string;
	/** The server process, for a test that reads its pid. */
	process: ChildProcess;
	/** Stops the server and removes the scratch folder. */
	stop: () => void;
}

export async function startMachineServer({ dashboards, env = {}, list, prepare = () => undefined }: { dashboards: readonly string[]; env?: NodeJS.ProcessEnv; list?: string; prepare?: (name: string, dataDir: string) => void }): Promise<MachineServer> {
	const root = mkdtempSync(path.join(tmpdir(), 'machine-server-'));
	const listFile = list ?? path.join(root, 'list', 'dashboards.json');
	const listEnv: NodeJS.ProcessEnv = { ...process.env, AGENT_PLANNER_REGISTRY: listFile };
	const dataOf = (name: string) => path.join(root, name, '.agents', 'dashboard');
	for (const name of dashboards) {
		mkdirSync(path.join(dataOf(name), 'plans'), { recursive: true });
		prepare(name, dataOf(name));
		addDashboard({ projectDir: path.join(root, name), port: 4173, name }, listEnv);
	}
	const port = await freePort();
	const child = spawn(process.execPath, [path.join(repo, 'apps', 'server', 'server.ts'), '--machine'], { env: { ...listEnv, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', ...env }, stdio: 'ignore' });
	const origin = `http://127.0.0.1:${port}`;
	const stop = () => {
		child.kill();
		rmSync(root, { recursive: true, force: true });
	};
	try {
		await waitForServer(origin, { path: `/d/${dashboards[0] ?? ''}/api/plans`, ready: (response) => response.ok });
	} catch (err) {
		stop();
		throw err;
	}
	return { origin, port, list: listFile, dataOf, process: child, stop };
}
