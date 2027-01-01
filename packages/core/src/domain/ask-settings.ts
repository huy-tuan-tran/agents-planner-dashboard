// The Brainstorm session's model and effort: two fixed allow lists the page offers and the server checks (specs/addons/chat-engine.md, "The Brainstorm session",
// "Model and effort"). A value is only ever one of these words, never free text, so it can go to the host's argv and the SDK as it is.
// The model names are the aliases the installed Claude Code takes for `--model` (`claude --help` names fable, opus and sonnet; haiku is its documented alias too);
// the effort levels are the SDK's EffortLevel and `claude --effort`. `default` means "send nothing": the session uses Claude Code's own choice.

export const ASK_MODELS = ['default', 'fable', 'opus', 'sonnet', 'haiku'] as const;
export const ASK_EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export type AskModel = (typeof ASK_MODELS)[number];
export type AskEffort = (typeof ASK_EFFORTS)[number];

export const isAskModel = (value: unknown): value is AskModel => typeof value === 'string' && (ASK_MODELS as readonly string[]).includes(value);
export const isAskEffort = (value: unknown): value is AskEffort => typeof value === 'string' && (ASK_EFFORTS as readonly string[]).includes(value);

/** A project's saved choice. */
export interface AskSettings {
	model: AskModel;
	effort: AskEffort;
}

export const DEFAULT_ASK_SETTINGS: AskSettings = { model: 'default', effort: 'default' };

/** The settings in a stored or requested object: each field kept only when it is on its list, else `default`. */
export function askSettingsOf(value: unknown): AskSettings {
	const fields = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
	return { model: isAskModel(fields.model) ? fields.model : 'default', effort: isAskEffort(fields.effort) ? fields.effort : 'default' };
}

/** What a draft that is exactly `/model <name>` or `/effort <level>` means (a bare `/model` has an empty value), or null when the draft is neither. */
export function askSettingCommand(draft: string): { kind: 'model' | 'effort'; value: string } | null {
	const match = /^\s*\/(model|effort)(?:\s+(\S+))?\s*$/i.exec(draft);
	if (!match) return null;
	return { kind: match[1]?.toLowerCase() === 'model' ? 'model' : 'effort', value: (match[2] ?? '').toLowerCase() };
}
