#!/usr/bin/env bun
// The embedder process: the context library's local embedding model behind a Unix socket, one per data folder. context.ts starts it
// detached through ensureEmbedder() (packages/core/src/integrations/embedder.ts, which holds the socket, the lock and the backends);
// the dashboard server only connects to one that is already running. It loads the model on first use and exits after 15 minutes
// without an embed request. Its output goes to <data folder>/.runtime/embedder.log.
//
//   bun apps/server/embedder.ts --runtime <data folder>/.runtime --backend transformers|ollama

import { createBackend, runEmbedderMain } from '@agent-planner/core/integrations/embedder.ts';

process.exit(
	await runEmbedderMain(process.argv.slice(2), (name) => {
		if (name === 'fake') throw new Error('the fake backend is the tests\' stand-in (packages/test-support/fake-embedder.ts)');
		return createBackend(name);
	}),
);
