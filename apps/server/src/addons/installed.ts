// The server's one gateway to its add-ons (specs/addons/README.md): code outside addons/ reaches an add-on only through here
// (test/core/workspace-boundaries.test.ts). Each route an add-on hands route-table.ts names its add-on as owner, so a route of an add-on that is
// off is skipped; the payload parts answer null while theirs is off.

import { isAddonOnCached } from '@agent-planner/core/domain/addon-switch.ts';
import { markTakeReopened as markReopened } from './autopilot/autopilot.ts';
import { autopilotView } from './autopilot/autopilot.ts';
import type { StateTask } from '@agent-planner/core/types/plans.ts';
import type { DashboardContext } from '../context.ts';
import type { AutopilotView, PlanRuntime, ProjectMapOwn } from '../types.ts';
import { type PlanMapTimes, planMapTimes, projectMapOwn } from './map/map-payload.ts';
import * as peers from './peers/routes.ts';
import type { MainSessionOwner } from '@agent-planner/core/types/sessions.ts';
import type { PeerChatReply, PeerCounts, PeerSummary } from '../types.ts';

export { handleAutopilot, handleAutopilotExtend, autopilotReply } from './autopilot/routes.ts';
export { createNetworkView, type NetworkView } from './network-view/listener.ts';
export { networkRefusal } from './network-view/gate.ts';
export { handleChatImage, handleChatVisualFrame } from './chat-visuals/chat-visual.ts';
export { ChatHostPool, type ChatHostConnection, type ChatHostUpdate } from './chat-engine/chat-host/client.ts';
export { brainstormDriver, chatMainDriver } from './chat-engine/handoff.ts';
export { ENDED_STATES, IMAGE_MAX_BYTES, chatSendAction, chatSendDetail, chatSendPreview, readChatHostRecord, slashCommandOf, terminalOnlyCommand, terminalOnlyError, type ChatImageBlock } from './chat-engine/chat-host/protocol.ts';
export { FALLBACK_MIN_CLAUDE, checkClaude, engineSwitch } from './chat-engine/chat-host/sdk.ts';
export type { AskJob, AskMainResult } from './chat-engine/routes/ask.ts';
export { handleAskControl, handleAskMain, handleAskRead, handleAskAnswer, handleAskChat, handleAskSave, handleAskStart } from './chat-engine/routes/ask.ts';
export { handleChatClear, handleChatConversations, handleChatResumeConversation } from './chat-engine/routes/chat-host.ts';
export { handleChatAttach, handleChatControl, handleChatPrompt, handleChatStart } from './chat-engine/routes/engine-routes.ts';
export { handleLibraryItem, handleLibraryList, handleLibrarySearch } from './library/routes.ts';
export type { PlanMapTimes } from './map/map-payload.ts';

/** A project's autopilot switch for its page, or null while the autopilot add-on is off (the page then draws no switch and no banner). */
export const autopilotViewOf = (ctx: DashboardContext, projectId: string): AutopilotView | null => (isAddonOnCached('autopilot', ctx.dataDir) ? autopilotView(ctx, projectId) : null);

/**
 * The user moved an autopilot card back to review: its take is marked `reopened`. Not gated by the add-on: the mark is what holds the card's task
 * until the user answers (the CLI's reopened gate), so it is written whether or not the add-on is on (an off add-on never loosens a check).
 */
export const markTakeReopened = (ctx: DashboardContext, projectId: string, itemId: string): boolean => markReopened(ctx, projectId, itemId);

/** A plan's times on the project Map, or null while the map add-on is off. */
export const mapTimesOf = (plan: PlanRuntime): PlanMapTimes | null => (isAddonOnCached('map', plan.ctx.dataDir) ? planMapTimes(plan) : null);

/** The project's own tasks' times on the Map, or null while the map add-on is off. */
export const mapOwnOf = (runtime: PlanRuntime, tasks: readonly StateTask[]): ProjectMapOwn | null => (isAddonOnCached('map', runtime.ctx.dataDir) ? projectMapOwn(runtime, tasks) : null);

// The peers add-on (specs/addons/peers.md). POST /api/peers/show names the add-on as its owner, so the route table skips it while it is off. The
// rest answer "no peers": no summary, no count, no poll of Orca, no transcript and no peer chat, so the page shows none. The three guards below stay
// enforced whatever the switch says (an off add-on never loosens a check): a registered peer's session is refused the chat's send, a plan with peers
// that still count cannot be deleted, and Continue in chat waits for the owner's peers with work left.
export const { handlePeerShow, isPeerSession, unfinishedPeersOf, unfinishedTasksOf } = peers;
export type { OwnerLive, PeerChat } from './peers/routes.ts';
export { pagesShowing } from './peers/routes.ts';

/** The peers a page shows, as their windows show them: none while the peers add-on is off. */
export const peerSummaries = (...input: Parameters<typeof peers.peerSummaries>): PeerSummary[] => (isAddonOnCached('peers', input[0].ctx.dataDir) ? peers.peerSummaries(...input) : []);
/** A plan's open-peer count for the plan list and the header: undefined while the peers add-on is off. */
export const peerCountsOf = (...input: Parameters<typeof peers.peerCountsOf>): PeerCounts | undefined => (isAddonOnCached('peers', input[0].ctx.dataDir) ? peers.peerCountsOf(...input) : undefined);
/** Polls Orca for the peers an open page shows: no owner is polled while the peers add-on is off, so Orca is never asked. */
export const pollPeers = (...input: Parameters<typeof peers.pollPeers>): Promise<MainSessionOwner[]> => (isAddonOnCached('peers', input[0].dataDir) ? peers.pollPeers(...input) : Promise.resolve([]));
/** The transcript file of a peer session a page shows: null while the peers add-on is off. */
export const peerSessionTranscript = (...input: Parameters<typeof peers.peerSessionTranscript>): string | null => (isAddonOnCached('peers', input[0].ctx.dataDir) ? peers.peerSessionTranscript(...input) : null);
/** GET /api/chat?session=<id> for a peer's session: null (the route answers 404) while the peers add-on is off. */
export const peerChatPayload = (...input: Parameters<typeof peers.peerChatPayload>): PeerChatReply | null => (isAddonOnCached('peers', input[0].ctx.dataDir) ? peers.peerChatPayload(...input) : null);
