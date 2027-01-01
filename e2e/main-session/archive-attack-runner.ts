// Test helper (not a test): runs runDailyArchive in its own process, so the attack tests get a real second process.
// argv[2] is a JSON object: { base, stateDir, role, sessionId, now, delayBeforeMs }. Prints the result word on stdout.
import { runDailyArchive } from '../../apps/hooks/src/daily-archive.ts';

const options = JSON.parse(process.argv[2] ?? '{}');
if (options.delayBeforeMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, options.delayBeforeMs);
const result = runDailyArchive({ base: options.base, stateDir: options.stateDir, role: options.role, sessionId: options.sessionId, now: new Date(options.now) });
console.log(result);
