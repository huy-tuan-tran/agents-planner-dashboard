// The waits a test needs when it exercises something the server does on a timer. The suite runs the server with a short poll and shrunk rate
// limits (setup.ts beside this file), so these read the same environment instead of hardcoding the production seconds.

const POLL_MS = Number(process.env.DASHBOARD_POLL_MS) || 2000;
const SCALE = Number(process.env.DASHBOARD_RATE_LIMIT_SCALE) || 1;
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Long enough for the server's poll of files on disk to have run (twice, plus a margin). */
export const afterPoll = () => sleep(POLL_MS * 2 + 100);

/** Long enough for a rate limit whose real gap is `ms` to have passed. */
export const afterGap = (ms: number) => sleep(Math.round(ms * SCALE) + 150);
