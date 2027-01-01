// The page's POST to the dashboard server: the headers every guarded route asks for, and the request that throws the route's own error.

export const JSON_HEADERS = { 'content-type': 'application/json', 'x-dashboard': '1' };

/** POSTs `body` as JSON; the reply, or an Error with the server's words (or the HTTP status) when refused. A site that words errors its own way calls fetch with JSON_HEADERS. */
export async function postJson<Reply extends { error?: string }>(route: string, body: object): Promise<Reply> {
	const res = await fetch(route, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
	const data: Reply = await res.json().catch(() => ({}) as Reply);
	if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
	return data;
}
