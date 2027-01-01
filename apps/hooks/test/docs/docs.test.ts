// Which shared review items of global docs the hooks show to a main session (apps/hooks/src/global-items.ts).
// The hooks themselves run in e2e/docs/docs.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { buildDoc } from '@agent-planner/core/storage/docs-core.ts';
import { buildItem } from '@agent-planner/core/storage/pending-core.ts';
import { globalPaths } from '@agent-planner/core/storage/plans.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { globalPickupFor } from '../../src/global-items.ts';
import type { ItemFields } from '@agent-planner/core/types/review-items.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-docs-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('globalPickupFor', () => {
	test('a held item is skipped for everyone else while it is fresh, listed for its holder only when it is stuck or complete', () => {
		const dir = mkdtempSync(path.join(tmp, 'gp-'));
		const paths = globalPaths(dir);
		mkdirSync(path.join(paths.root, 'pickup'), { recursive: true });
		mkdirSync(paths.docsDir, { recursive: true });
		writeFileSync(path.join(paths.docsDir, 'shared.md'), buildDoc({ title: 'Shared', body: 'x', target: 'global', related: ['alpha'] }));
		writeFileSync(path.join(paths.docsDir, 'other.md'), buildDoc({ title: 'Other', body: 'x', target: 'global', related: ['beta'] }));
		const put = (id: string, group: string, extra: Partial<ItemFields> = {}) => writeFileSync(path.join(paths.root, 'pickup', `${id}.md`), buildItem({ kind: 'comments', title: id, body: 'b', trace: `tr_${id.replace(/-/g, '')}`, session: 'dashboard-server', group, ...extra }));
		put('item-shared', 'global-doc-shared');
		put('item-other', 'global-doc-other');
		put('item-orphan', 'global-doc-gone');
		const ids = (list: ReturnType<typeof globalPickupFor>) => list.map((entry) => entry.item.id).sort();
		assert.deepEqual(ids(globalPickupFor(dir, ['alpha'])), ['item-orphan', 'item-shared'], 'a doc related to beta is not alpha\'s; an item whose doc is gone concerns everyone');
		assert.deepEqual(ids(globalPickupFor(dir, ['beta'])), ['item-orphan', 'item-other']);
		appendTraceEvent(paths.root, { trace: 'tr_itemshared', plan: '_global', actor: 'agent', session: 'holder', action: 'item.picked-up', target: 'pending:item-shared', detail: 'on it' });
		const forOther = defined(globalPickupFor(dir, ['alpha'], 'other-session').find((entry) => entry.item.id === 'item-shared'), 'the shared item for another session');
		const forHolder = defined(globalPickupFor(dir, ['alpha'], 'holder').find((entry) => entry.item.id === 'item-shared'), 'the shared item for its holder');
		assert.deepEqual([forOther.needsAction, forOther.mine, forHolder.needsAction, forHolder.mine], [false, false, false, true], 'fresh and held: nobody is nagged');
		put('item-shared', 'global-doc-shared', { outcome: 'user-complete' });
		assert.equal(globalPickupFor(dir, ['alpha'], 'holder').find((entry) => entry.item.id === 'item-shared')?.needsAction, true, 'complete: the holder archives it');
		assert.equal(globalPickupFor(dir, ['alpha'], 'other-session').find((entry) => entry.item.id === 'item-shared')?.needsAction, false);
	});
});