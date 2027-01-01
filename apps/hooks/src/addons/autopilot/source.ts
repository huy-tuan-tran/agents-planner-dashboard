// The one place the hooks read the autopilot switch (packages/core/src/storage/autopilot-switch.ts); lines.ts takes the reading as a
// parameter, so its tests need no switch file.

import { autopilotState, readAutopilotSwitch, type AutopilotOffCause, type AutopilotSwitchFile, type AutopilotTake } from '@agent-planner/core/storage/autopilot-switch.ts';

export type { AutopilotSwitchFile, AutopilotTake };

/**
 * What the hooks know of a project's switch: `file` is the raw file (its takes are shown even when the switch is off or expired), `on` is the verdict.
 * `endsAt` (ms) is when an on switch expires; `cause` and `endedAt` (ms) say why an off one is off and, for `expired`, when the 24 hours ran out.
 */
export interface AutopilotReading {
	file: AutopilotSwitchFile | null;
	on: boolean;
	endsAt?: number;
	cause?: AutopilotOffCause;
	endedAt?: number;
}

export function readAutopilot(where: { stateDir: string; dataDir: string; projectId: string }): AutopilotReading {
	try {
		const state = autopilotState({ ...where, now: Date.now() });
		const file = readAutopilotSwitch(where.stateDir, where.projectId);
		if (state.on) return { file, on: true, endsAt: state.endsAt };
		return { file, on: false, ...(state.cause ? { cause: state.cause } : {}), ...(state.endedAt === undefined ? {} : { endedAt: state.endedAt }) };
	} catch {
		return { file: null, on: false };
	}
}
