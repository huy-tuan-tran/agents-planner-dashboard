// How the server tells an open plan page that its plan is gone (deleted from the page or with plans.ts, its folder moved away): the
// WebSocket closes with PLAN_REMOVED_CLOSE and an event stream gets PLAN_REMOVED_EVENT before it ends. The page then shows the plan as
// missing instead of reconnecting to a plan the server no longer knows (which only answers 404). Shared by the server and the page.

export const PLAN_REMOVED_CLOSE = { code: 1001, reason: 'plan removed' } as const;

export const PLAN_REMOVED_EVENT = 'removed';

/** Did the WebSocket close because its plan was removed? 1001 alone is also a server shutting down, which the page reconnects after. */
export const isPlanRemovedClose = (code: number, reason: string): boolean => code === PLAN_REMOVED_CLOSE.code && reason === PLAN_REMOVED_CLOSE.reason;
