// Values a test expects to be there: a `.find()` result, a map entry, an environment variable, a regex group. Each one fails the test
// with a message when it is missing, instead of letting a later line throw a TypeError.
import assert from 'node:assert/strict';

/** The value, or a failed test naming `what` when it is null or undefined. */
export function defined<T>(value: T | null | undefined, what: string): T {
	assert.ok(value !== undefined && value !== null, `expected ${what}`);
	return value;
}

/** Group `group` (1 by default) of the first match of `pattern` in `text`, or a failed test showing the text. */
export function captured(pattern: RegExp, text: string, group = 1): string {
	const match = pattern.exec(text);
	assert.ok(match, `expected ${pattern} to match: ${text.slice(0, 500)}`);
	return defined(match[group], `group ${group} of ${pattern}`);
}

type Outcome = { ok: boolean };
const isOk = <R extends Outcome>(result: R): result is Extract<R, { ok: true }> => result.ok;
const isFailure = <R extends Outcome>(result: R): result is Extract<R, { ok: false }> => !result.ok;

/** The success of an `{ ok }` result (core's Result, StatusResult...), or a failed test showing the failure it got instead. */
export function succeeded<R extends Outcome>(result: R): Extract<R, { ok: true }> {
	assert.ok(isOk(result), `expected a success, got ${JSON.stringify(result)}`);
	return result;
}

/** The failure of an `{ ok }` result, or a failed test showing the success it got instead. */
export function failed<R extends Outcome>(result: R): Extract<R, { ok: false }> {
	assert.ok(isFailure(result), `expected a failure, got ${JSON.stringify(result)}`);
	return result;
}
