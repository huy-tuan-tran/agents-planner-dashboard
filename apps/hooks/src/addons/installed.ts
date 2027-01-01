// The hooks' one gateway to their add-ons (specs/addons/README.md): a hook file outside addons/ reaches an add-on's code only through here
// (test/core/workspace-boundaries.test.ts), and an add-on that is off prints nothing of its own.

import { isAddonOn } from '@agent-planner/core/domain/addons.ts';
import type { AddonId } from '@agent-planner/core/domain/addons.ts';
import { isAddonOnIn } from '@agent-planner/core/domain/addon-switch.ts';
import { resummarizeSession as resummarize, writeSessionSummary as writeSession } from '@agent-planner/core/integrations/session-summary-write.ts';
import { writeAllDoneSummary as writeAllDone } from '@agent-planner/core/integrations/all-done-summary.ts';
import type { AllDoneOptions } from '@agent-planner/core/integrations/all-done-summary.ts';
import type { ResummarizeOptions, SessionSummaryWritten, WriteSessionSummaryOptions } from '@agent-planner/core/integrations/session-summary-write.ts';
import { autopilotExpiredLine as expiredLine, autopilotOnLine as onLine } from './autopilot/lines.ts';
import { closeLines as closeLinesOf, peerReminderLine as reminderLineOf, resumeLine as resumeLineOf } from './peers/lines.ts';
import { closablePeerLeftovers as leftoversOf } from './peers/leftovers.ts';
import { improvementsLine as improvementsLineOf } from './improvement/lines.ts';
import type { AutopilotReading } from './autopilot/source.ts';

export { readAutopilot } from './autopilot/source.ts';
// The reopened lines are a guard on the user's own undo, not a feature: a choice or merge the user moved back to review still has to be undone and
// held while the autopilot add-on is off (an off add-on never loosens a check), so they print whatever its state.
export { reopenedLines } from './autopilot/lines.ts';

/** The "AUTOPILOT IS ON" line: '' while the autopilot add-on is off (the add-on switch, or DASHBOARD_AUTOPILOT=off as its alias) or the user's switch is not on. */
export const autopilotOnLine = (project: string, reading: AutopilotReading, env: NodeJS.ProcessEnv = process.env, dataDir?: string): string =>
	autopilotOn(env, dataDir) ? onLine(project, reading) : '';

/** The "autopilot expired at <time>" line: '' while the autopilot add-on is off or the switch did not run its 24 hours out. */
export const autopilotExpiredLine = (reading: AutopilotReading, env: NodeJS.ProcessEnv = process.env, dataDir?: string): string =>
	autopilotOn(env, dataDir) ? expiredLine(reading) : '';

/** The session summary of a pause (`remind.ts --pause`): none while the autopilot add-on is off (the add-on switch, or DASHBOARD_AUTOPILOT=off) or the user's switch is not on. */
export const writeSessionSummary = (options: WriteSessionSummaryOptions, env: NodeJS.ProcessEnv = process.env): SessionSummaryWritten | null =>
	autopilotOn(env, options.dataDir) ? writeSession({ ...options, onlyWhileOn: true }) : null;

/** The "all done" session summary (the Stop hook): none while the autopilot add-on is off, the user's switch is off, a task is open or this all-done state has its card. */
export const writeAllDoneSummary = (options: AllDoneOptions, env: NodeJS.ProcessEnv = process.env): SessionSummaryWritten | null =>
	autopilotOn(env, options.dataDir) ? writeAllDone(options) : null;

/** A session summary card rendered again in place (`remind.ts --resummarize`): refused while the autopilot add-on is off. */
export const resummarizeSessionSummary = (options: ResummarizeOptions, env: NodeJS.ProcessEnv = process.env): { plan: string; item: string; title: string } => {
	if (!autopilotOn(env, options.dataDir)) throw new Error('the autopilot add-on is off: no session summary is written or rendered again');
	return resummarize(options);
};

// An add-on's state for the dashboard the hook acts on: its own addons.json, read now (a hook is one short process); no data folder or a file that
// cannot be used is the add-on's default, and a test override wins first.
const addonOn = (id: AddonId, dataDir?: string): boolean => (dataDir === undefined ? isAddonOn(id) : isAddonOnIn(dataDir, id));

/** The autopilot add-on's state, DASHBOARD_AUTOPILOT=off kept as an alias of it being off: what every autopilot line and summary here asks first. */
const autopilotOn = (env: NodeJS.ProcessEnv, dataDir?: string): boolean => addonOn('autopilot', dataDir) && env.DASHBOARD_AUTOPILOT !== 'off';

/** The project's improvement counts for its main session ('' while the improvement add-on is off, or when it has none). `base` is the data folder. */
export const improvementsLine = (...input: Parameters<typeof improvementsLineOf>): string => (addonOn('improvement', input[0]) ? improvementsLineOf(...input) : '');

// The peers add-on's hook lines (specs/addons/peers.md): none while it is off. The peer records stay in the registry, and the plan-delete guard
// does not read these lines.
/** The one line a linked task peer gets on each prompt ('' while the peers add-on is off for `dataDir`'s dashboard). */
export const peerReminderLine = (peer: Parameters<typeof reminderLineOf>[0], dataDir?: string): string => (addonOn('peers', dataDir) ? reminderLineOf(peer, dataDir) : '');
/** The resume line for a main session whose owner's Orca run has peers with work left ('' while the peers add-on is off). `base` is the data folder. */
export const resumeLine = (...input: Parameters<typeof resumeLineOf>): string => (addonOn('peers', input[0]) ? resumeLineOf(...input) : '');
/** One line per finished peer whose branch is merged but still open ('' while the peers add-on is off: peers.ts close is then unavailable). */
export const closeLines = (...input: Parameters<typeof closeLinesOf>): string => (addonOn('peers', input[0]) ? closeLinesOf(...input) : '');
/** The Stop hook's finished peers still open (none while the peers add-on is off). The third argument is the data folder. */
export const closablePeerLeftovers = (...input: Parameters<typeof leftoversOf>): ReturnType<typeof leftoversOf> => (addonOn('peers', input[2]) ? leftoversOf(...input) : []);
