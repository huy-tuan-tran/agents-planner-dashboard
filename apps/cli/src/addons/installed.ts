// The CLI's one gateway to its add-ons (specs/addons/README.md): a CLI entry file outside addons/ reaches an add-on's code only through here
// (test/core/workspace-boundaries.test.ts), and asks offRefusal first, so an add-on that is off loads nothing and writes no state.
import type { AddonId } from '@agent-planner/core/domain/addons.ts';
import { writeAutopilotSummaries as writeSummaries } from '@agent-planner/core/integrations/autopilot-summary-write.ts';
import type { SummaryWritten, WriteSummariesOptions } from '@agent-planner/core/integrations/autopilot-summary-write.ts';
import { writeSessionSummary as writeSession } from '@agent-planner/core/integrations/session-summary-write.ts';
import type { SessionSummaryWritten, WriteSessionSummaryOptions } from '@agent-planner/core/integrations/session-summary-write.ts';
import { doneLine } from '@agent-planner/core/domain/peer-close.ts';
import type { openPeers } from '@agent-planner/core/domain/peer-close.ts';
import { improvementStartLines as startLines } from './improvement/start.ts';
import { addonOnFor } from '../addon-switch.ts';
import { autopilotAddonOn } from './autopilot/addon-on.ts';
import * as gate from './autopilot/gate.ts';
import type { AutopilotGateInput, AutopilotGateResult, AutopilotMergeGateInput, AutopilotMergeGateResult, AutopilotRecordGateInput, AutopilotTicketGateInput, AutopilotVerifyGateInput } from './autopilot/gate.ts';
import { isAddonOnIn } from '@agent-planner/core/domain/addon-switch.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import type { NetworkCliDeps } from './network-view/network-cli.ts';

type PeerOpen = ReturnType<typeof openPeers>[number];

/** The CLI exits 3 with this line when its add-on is off; null while it is on. */
export function offRefusal(addon: AddonId, command: string, base?: string): string | null {
	return addonOnFor(addon, base) ? null : `${command} belongs to the ${addon} add-on, which is off for this dashboard (addons.ts on ${addon})`;
}

/** The library add-on's CLI (context.ts): runs it with the process's own arguments. */
export async function runLibraryCli(): Promise<void> {
	await import('./library/context-cli.ts');
}

/** The chat-visuals add-on's CLI (chat-visual.ts add): runs it with the process's own arguments. */
export async function runChatVisualCli(): Promise<void> {
	await import('./chat-visuals/add.ts');
}

/** The harness-eval add-on's runner (harness-eval.ts): runs it with the process's own arguments. */
export async function runHarnessEvalCli(): Promise<void> {
	await import('./harness-eval/main.ts');
}

/** The chat-engine add-on's CLI for a project's main session (brainstorm.ts): runs it with the process's own arguments. */
export async function runBrainstormCli(): Promise<void> {
	await import('./chat-engine/brainstorm-cli.ts');
}

/** The peers add-on's CLI (peers.ts): runs it with the process's own arguments. */
export async function runPeersCli(): Promise<void> {
	await import('./peers/main.ts');
}

/** The improvement add-on's CLI (improve.ts): runs it with the process's own arguments. */
export async function runImprovementCli(): Promise<void> {
	await import('./improvement/main.ts');
}

/** The autopilot add-on's merge into main (merge.ts): runs it with the process's own arguments. */
export async function runAutopilotMergeCli(): Promise<void> {
	await import('./autopilot/merge-cli.ts');
}

// The autopilot add-on's gates (specs/addons/autopilot.md). pending.ts, plan.ts and improve.ts call these named gates and never the add-on: while it
// is off (the add-on switch, or DASHBOARD_AUTOPILOT=off as its alias) each answers `{ state: 'off' }`, "no add-on: the user decides", so every
// question card, review card, ticket, verify unlock and merge waits for the user exactly as with the user's own autopilot switch off. Off never
// skips a check: it takes nothing.
type WithoutState<Input> = Omit<Input, 'stateDir'> & { stateDir?: string };
const stateOf = <Input extends { stateDir?: string }>(input: Input): Input & { stateDir: string } => ({ ...input, stateDir: input.stateDir ?? gate.autopilotStateFolder() });
const OFF = { state: 'off' } as const;

/** A just-written question card: taken by autopilot, or waiting (the add-on off: it waits). */
export const runAutopilotGate = (input: WithoutState<AutopilotGateInput>): AutopilotGateResult => (autopilotAddonOn(process.env, input.dataBase) ? gate.runAutopilotGate(stateOf(input)) : OFF);
/** A just-written review card (not `--merged`): kept as a record, or waiting. */
export const runAutopilotRecordGate = (input: WithoutState<AutopilotRecordGateInput>): AutopilotGateResult => (autopilotAddonOn(process.env, input.dataBase) ? gate.runAutopilotRecordGate(stateOf(input)) : OFF);
/** An improvement ticket waiting for the user: approved by autopilot, or waiting. */
export const runAutopilotTicketGate = (input: WithoutState<AutopilotTicketGateInput>): AutopilotGateResult => (autopilotAddonOn(process.env, input.dataBase) ? gate.runAutopilotTicketGate(stateOf(input)) : OFF);
/** A stopped verify task's question: unlocked for one more round, or waiting. */
export const runAutopilotVerifyGate = (input: WithoutState<AutopilotVerifyGateInput>): AutopilotGateResult => (autopilotAddonOn(process.env, input.dataBase) ? gate.runAutopilotVerifyGate(stateOf(input)) : OFF);
/** Whether the user's autopilot switch is on for a scope's project: `ask.ts transform` then takes the user's plain words (the add-on off: never). */
export const autopilotOnForScope = (dataBase: string, planId: string): boolean => autopilotAddonOn(process.env, dataBase) && gate.autopilotOnForScope(dataBase, gate.autopilotStateFolder(), planId);
/** Whether the ask already has an ask-transform take (reopened or not): then plain words no longer count for it. */
export const askTransformTaken = (dataBase: string, planId: string, item: string): boolean => autopilotAddonOn(process.env, dataBase) && gate.askTransformTaken(gate.autopilotStateFolder(), dataBase, planId, item);
/** Records an ask turned into a task on the user's plain words as an autopilot take; false when nothing could be written down. */
export const recordAskTransformTake = (input: Omit<gate.AskTransformTakeInput, 'stateDir'>): boolean => autopilotAddonOn(process.env, input.dataBase) && gate.recordAskTransformTake({ ...input, stateDir: gate.autopilotStateFolder() });
/** A just-written `review --merged` card: kept, or waiting (the add-on off: the merge waits for the user and the session reverts it). */
export const runAutopilotMergeGate = (input: WithoutState<AutopilotMergeGateInput>): AutopilotMergeGateResult => (autopilotAddonOn(process.env, input.dataBase) ? gate.runAutopilotMergeGate(stateOf(input)) : OFF);

/** The summary card of a plan's autopilot choices (plans.ts, when a plan is done): none while the add-on is off, which takes nothing to list. */
export const writeAutopilotSummaries = (options: WriteSummariesOptions): SummaryWritten[] => (autopilotAddonOn(process.env, options.dataDir) ? writeSummaries(options) : []);

/** The session summary of a plan marked done (plans.ts): none while the add-on is off. */
export const writeSessionSummary = (options: WriteSessionSummaryOptions): SessionSummaryWritten | null => (autopilotAddonOn(process.env, options.dataDir) ? writeSession(options) : null);

// The reopened gate is a guard on the user's own data, not a feature: a choice the user moved back to review holds its task until they answer, so
// it stays enforced while the add-on is off (an off add-on never loosens a check). With no reopened take it changes nothing.
export { reopenedCardsOf, reopenedGateRefusals } from './autopilot/reopened-gate.ts';
export type { AutopilotGateResult, AutopilotMergeGateResult } from './autopilot/gate.ts';

// The improvement add-on (specs/addons/improvement.md). plan.ts and peers.ts hold an improvement task until its ticket is approved: that gate is a
// guard on the user's decision, so it stays enforced while the add-on is off (an off add-on never loosens a check), and the ticket's record stays
// readable (ticketLookup). Only what a started task prints about its ticket is the add-on's: none while it is off.
export { improvementGateRefusal, improvementGateRefusals } from './improvement/gate.ts';
export type { ImprovementChange, TicketOf } from './improvement/gate.ts';
export { ticketLookup } from './improvement/store.ts';
export type { TicketLookup } from './improvement/store.ts';

/** What the user said about the ticket of each improvement task just started: none while the improvement add-on is off. */
export const improvementStartLines = (started: Parameters<typeof startLines>[0], ticketOf: Parameters<typeof startLines>[1], comments: Parameters<typeof startLines>[2], base?: string): string[] =>
	addonOnFor('improvement', base) ? startLines(started, ticketOf, comments) : [];

// The peers add-on (specs/addons/peers.md). Peer records stay in the registry whatever the switch says and plan delete counts them (core's
// deleteBlockers, never skipped); only what tells a session to act on peers is the add-on's, and peers.ts is off with it.
/** The line a plan marked done prints for its peers still open (close each in this turn): none while the peers add-on is off, since peers.ts close is then unavailable. */
export const openPeersDoneLine = (plan: string, open: readonly PeerOpen[], base?: string): string => (addonOnFor('peers', base) && open.length ? `Peers of plan ${plan} still open (close each in this turn, without asking the user):\n${open.map((entry) => `  - ${doneLine(entry)}`).join('\n')}` : '');

/** The types a local eval case's checks.ts imports (skills/harness-eval/SKILL.md); apps/cli/src/harness-eval/check-context.ts re-exports them for cases written before the move. */
export type { BashCall, CheckContext, StandInRequest, ToolCall, Transcript } from './harness-eval/check-context.ts';

/**
 * daemon.ts's refusal while the network-view add-on is off, or null while it is on. The network view is the machine's, so besides the process's
 * own answer (offRefusal) it reads this repo's addons.json when the repo has a data folder: off in either place is off.
 */
export function networkViewRefusal(command: string): string | null {
	const refusal = offRefusal('network-view', command);
	if (refusal !== null) return refusal;
	let on = true;
	try {
		on = isAddonOnIn(dataDir(), 'network-view');
	} catch {
		// no data folder for this directory: the machine's own answer stands
	}
	return on ? null : `${command} belongs to the network-view add-on, which is off for this dashboard (addons.ts on network-view)`;
}

/** The network-view add-on's CLI body (daemon.ts network): the commands of daemon.ts's own arguments. */
export async function runNetworkViewCli(deps: NetworkCliDeps) {
	const { createNetworkCli } = await import('./network-view/network-cli.ts');
	return createNetworkCli(deps);
}
