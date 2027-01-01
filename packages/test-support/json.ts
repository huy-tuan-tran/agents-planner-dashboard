// JSON a test reads back from the product: a route's reply, a CLI's --json output, a file the product wrote. The test names the shape it
// expects, usually a type the server (apps/server/src/types.ts) or core (packages/core/src/types/) already declares for that JSON.
// The cast is the test's trust boundary: every field a test relies on is asserted right after, so JSON of another shape fails the
// test rather than passing it.

export async function jsonBody<T>(response: Response): Promise<T> {
	const body: unknown = await response.json();
	return body as T;
}

export function parseJson<T>(text: string): T {
	const value: unknown = JSON.parse(text);
	return value as T;
}

/** Each line of a JSON-lines text (a log the product appends to, the fakes' call logs), blank lines skipped. */
export function parseJsonLines<T>(text: string): T[] {
	return text
		.split('\n')
		.filter((line) => line.trim())
		.map((line) => parseJson<T>(line));
}
