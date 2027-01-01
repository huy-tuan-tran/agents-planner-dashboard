// The Brainstorm session's saved model and effort (ask-settings.ts, ask-settings-store.ts, routes/ask.ts askChoice): the allow lists, what is stored, what a read makes of a damaged
// file, and what a Start or Restart passes the host (a saved `default` passes nothing). The route's guard and refusals: e2e/main-session/ask.test.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'bun:test';
import { ASK_EFFORTS, ASK_MODELS, askSettingCommand, askSettingsOf, isAskEffort, isAskModel } from '@agent-planner/core/domain/ask-settings.ts';
import { readAskSettings, writeAskSettings } from '../../src/addons/chat-engine/ask-settings-store.ts';
import { askChoice } from '../../src/addons/chat-engine/routes/ask.ts';
import type { DashboardContext } from '../../src/context.ts';

const folder = () => mkdtempSync(path.join(os.tmpdir(), 'ask-settings-'));

test('only the listed words are a model or an effort', () => {
	for (const word of ASK_MODELS) assert.equal(isAskModel(word), true, word);
	for (const word of ASK_EFFORTS) assert.equal(isAskEffort(word), true, word);
	for (const bad of ['', 'OPUS', 'opus ', 'opus;ls', '--model', 'claude-opus-4', 'max ', 3, null, undefined, {}, ['opus']]) {
		assert.equal(isAskModel(bad), false, String(bad));
		assert.equal(isAskEffort(bad), false, String(bad));
	}
	assert.equal(isAskEffort('opus'), false);
	assert.equal(isAskModel('high'), false);
});

test('askSettingsOf keeps a field only when it is on its list', () => {
	assert.deepEqual(askSettingsOf({ model: 'opus', effort: 'high' }), { model: 'opus', effort: 'high' });
	assert.deepEqual(askSettingsOf({ model: 'x; rm', effort: 5 }), { model: 'default', effort: 'default' });
	assert.deepEqual(askSettingsOf(null), { model: 'default', effort: 'default' });
	assert.deepEqual(askSettingsOf('opus'), { model: 'default', effort: 'default' });
});

test('/model and /effort are read from a whole draft only', () => {
	assert.deepEqual(askSettingCommand('/model opus'), { kind: 'model', value: 'opus' });
	assert.deepEqual(askSettingCommand('  /EFFORT High  '), { kind: 'effort', value: 'high' });
	assert.deepEqual(askSettingCommand('/model'), { kind: 'model', value: '' });
	for (const draft of ['please /model opus', '/model opus now', '/models opus', '/model\nopus extra', '']) assert.equal(askSettingCommand(draft), null, draft);
});

test('a choice is kept per project and survives a read, and one project never touches another', () => {
	const state = folder();
	assert.deepEqual(readAskSettings(state, 'apd'), { model: 'default', effort: 'default' }, 'nothing saved yet');
	writeAskSettings(state, 'apd', { model: 'opus', effort: 'high' });
	writeAskSettings(state, 'other', { model: 'haiku', effort: 'low' });
	assert.deepEqual(readAskSettings(state, 'apd'), { model: 'opus', effort: 'high' });
	assert.deepEqual(readAskSettings(state, 'other'), { model: 'haiku', effort: 'low' });
	assert.deepEqual(readAskSettings(state, '__proto__'), { model: 'default', effort: 'default' });
	writeAskSettings(state, '__proto__', { model: 'sonnet', effort: 'max' });
	assert.deepEqual(readAskSettings(state, '__proto__'), { model: 'sonnet', effort: 'max' }, 'an odd id is only a key');
	assert.deepEqual(readAskSettings(state, 'apd'), { model: 'opus', effort: 'high' });
});

test('a damaged or hand-edited file reads as default, never as free text', () => {
	const state = folder();
	writeFileSync(path.join(state, 'ask-settings.json'), '{not json');
	assert.deepEqual(readAskSettings(state, 'apd'), { model: 'default', effort: 'default' });
	writeFileSync(path.join(state, 'ask-settings.json'), JSON.stringify({ projects: { apd: { model: '--dangerously-skip-permissions', effort: 'turbo' } } }));
	assert.deepEqual(readAskSettings(state, 'apd'), { model: 'default', effort: 'default' });
});

test('a Start or Restart passes the host the saved choice, and a saved default passes nothing', () => {
	const state = folder();
	const ctx = { stateDir: state } as DashboardContext;
	assert.deepEqual(askChoice(ctx, 'apd'), {});
	writeAskSettings(state, 'apd', { model: 'opus', effort: 'default' });
	assert.deepEqual(askChoice(ctx, 'apd'), { model: 'opus' });
	writeAskSettings(state, 'apd', { model: 'default', effort: 'xhigh' });
	assert.deepEqual(askChoice(ctx, 'apd'), { effort: 'xhigh' });
	writeAskSettings(state, 'apd', { model: 'sonnet', effort: 'low' });
	assert.deepEqual(askChoice(ctx, 'apd'), { model: 'sonnet', effort: 'low' });
});
