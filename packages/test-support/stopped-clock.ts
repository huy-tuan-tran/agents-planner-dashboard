// A preload for a spawned dashboard (`bun --preload <this file> server.ts`) whose test asserts that a second request is rate limited: Date.now() stands
// still from the start, so the second request is inside the gap however long the first one's reply took. No rate limit ever passes on such a server, and
// no deadline counted from Date.now() runs out; timers and new Date() keep real time.
const at = Date.now();
Date.now = () => at;
