#!/usr/bin/env bun
// Stand-in for the embedder process in tests. DASHBOARD_EMBEDDER=fake makes ensureEmbedder start this program instead of
// apps/server/embedder.ts: it runs the same socket server (packages/core/src/integrations/embedder.ts) with hashed bag-of-words vectors,
// so texts that share words are close, and nothing loads a model or reads ~/.cache/agent-planner/. It reports the backend it was
// started with (`--backend`), so a test can start it as another backend to check a switch. Behaviour comes from env:
//   FAKE_EMBEDDER_LOG         file to append one JSON line per embed request: {kind, inputs}
//   FAKE_EMBEDDER_OWNER_PID   required: the pid of the test process it serves (the CLI that starts it is gone by then, so its parent pid
//                             says nothing). It stops within a moment once that process is gone or its runtime folder is removed, so a
//                             test run that was killed, or did not reach its cleanup, leaves no embedder behind for the 15-minute idle.
//                             Without it the clients refuse `fake` too (embedderChoice, connectEmbedder), so it never serves real searches.
// In-process tests import fakeVector, fakeBackend and fakeEmbedder instead.
import { appendFileSync, existsSync } from 'node:fs';
import { flagValue } from '@agent-planner/core/domain/cli-args.ts';
import { processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { FAKE_EMBEDDER_OWNER_ENV, runEmbedderMain } from '@agent-planner/core/integrations/embedder.ts';
import type { EmbedBackend, EmbedKind } from '@agent-planner/core/integrations/embedder.ts';
import type { DocumentEmbedder, EmbedInput } from '@agent-planner/core/storage/library-index.ts';

export const FAKE_EMBEDDER_MODEL = 'fake:hashed-words:f32';
export const FAKE_DIMENSIONS = 64;

/** Each lower-case word adds 1 to the slot its FNV-1a hash picks; the vector is then scaled to length 1 (all zeros for no words). */
export function fakeVector(text: string): Float32Array {
	const vector = new Float32Array(FAKE_DIMENSIONS);
	for (const word of text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
		let hash = 0x811c9dc5;
		for (const unit of word) hash = Math.imul(hash ^ (unit.codePointAt(0) ?? 0), 0x01000193) >>> 0;
		const slot = hash % FAKE_DIMENSIONS;
		vector[slot] = (vector[slot] ?? 0) + 1;
	}
	const length = Math.hypot(...vector);
	return length ? vector.map((value) => value / length) : vector;
}

export interface FakeCall {
	kind: EmbedKind;
	inputs: EmbedInput[];
}

/** The backend the program serves; every call is kept in `calls` (and appended to `logFile` when given). The title is ignored. */
export function fakeBackend({ name = 'fake', logFile }: { name?: string; logFile?: string } = {}): EmbedBackend & { calls: FakeCall[] } {
	const calls: FakeCall[] = [];
	return {
		name,
		model: FAKE_EMBEDDER_MODEL,
		calls,
		async embed(kind, inputs) {
			const call = { kind, inputs: [...inputs] };
			calls.push(call);
			if (logFile) appendFileSync(logFile, `${JSON.stringify(call)}\n`);
			return inputs.map((input) => fakeVector(input.text));
		},
	};
}

/** For tests that hand reconcileLibrary an embedder directly: the same vectors, under any model name, with every input embedded kept. */
export function fakeEmbedder(model = FAKE_EMBEDDER_MODEL): DocumentEmbedder & { calls: EmbedInput[] } {
	const calls: EmbedInput[] = [];
	return {
		model,
		calls,
		async embedDocuments(inputs) {
			calls.push(...inputs);
			return inputs.map((input) => fakeVector(input.text));
		},
	};
}

// Named in core, which accepts DASHBOARD_EMBEDDER=fake only alongside it.
export { FAKE_EMBEDDER_OWNER_ENV };
const OWNER_WATCH_MS = 200;

if (import.meta.main) {
	const argv = process.argv.slice(2);
	const owner = Number(process.env[FAKE_EMBEDDER_OWNER_ENV]);
	if (!Number.isInteger(owner) || owner <= 0) {
		console.error(`fake-embedder: set ${FAKE_EMBEDDER_OWNER_ENV} to the test process's pid, so this embedder never outlives the test`);
		process.exit(2);
	}
	const runtime = flagValue(argv, '--runtime');
	// SIGTERM is how the embedder is stopped cleanly (runEmbedderMain lets go of its lock and socket on it).
	const watch = setInterval(() => {
		const gone = !processAlive(owner) ? `its test process ${owner} is gone` : runtime && !existsSync(runtime) ? 'its runtime folder is gone' : '';
		if (!gone) return;
		clearInterval(watch);
		console.error(`[${new Date().toISOString()}] fake-embedder stopping: ${gone}`);
		process.kill(process.pid, 'SIGTERM');
	}, OWNER_WATCH_MS);
	watch.unref();
	process.exit(await runEmbedderMain(argv, (name) => fakeBackend({ name, logFile: process.env.FAKE_EMBEDDER_LOG })));
}
