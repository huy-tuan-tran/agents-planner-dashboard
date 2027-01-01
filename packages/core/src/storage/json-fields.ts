// Parsed JSON whose shape is not known yet (a file on disk, a line of a log) is `unknown`: these give its fields, each still `unknown`
// until the caller checks it.

/** The fields of a parsed JSON object (an array counts, as `value.field` reads it), or null for null, a number, a string or a boolean. */
export function objectFields(value: unknown): Record<string, unknown> | null {
	// Any object can be read field by field; every field read this way is `unknown`, so nothing is assumed about it.
	return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

/**
 * A parsed JSON object kept or spread as a whole (a file of settings or bookkeeping, a record of fields): its fields, or null for anything
 * else, an array included, so the caller treats it exactly like a missing file.
 */
export function jsonObject(value: unknown): Record<string, unknown> | null {
	return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** A field that should hold a list: the list, or [] when it holds anything else. */
export function listField(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

/** A field that should hold text: the text, or '' when it holds anything else. */
export const textField = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A plain object (not null, not an array): what `jsonObject` gives back. */
export const isRecord = (value: unknown): value is Record<string, unknown> => jsonObject(value) !== null;
