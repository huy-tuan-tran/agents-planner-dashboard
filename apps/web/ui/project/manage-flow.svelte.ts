// One project-form change at a time (plan j-one-port, j-17): Preview sends the change without a token, the panel lists the reply's lines, and
// Confirm sends the same change with the preview's token. Shared by the Manage project panel and the New project form.
import { url } from '../lib/base.ts';
import { errorMessage } from '../lib/format.ts';
import { type FoundReply, type ManageReply, type ManageRequest, describeManageReply, endpointFor, manageBody } from './project-manage.ts';
import { JSON_HEADERS } from '../lib/post.ts';

export class ManageFlow {
	pending = $state<{ request: ManageRequest; token: string | null } | null>(null);
	lines = $state<string[]>([]);
	status = $state('');
	busy = $state(false);

	/** Sends a preview (token null) or its Confirm; `onApplied` runs after a change was written. */
	async send(request: ManageRequest, token: string | null, onApplied: () => void = () => undefined): Promise<void> {
		this.busy = true;
		this.status = token === null ? 'Previewing...' : 'Writing...';
		try {
			const res = await fetch(url(`/api/projects/${endpointFor(request.action)}`), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(manageBody(request, token)) });
			const reply: ManageReply = await res.json().catch(() => ({ error: `request failed (${res.status})` }));
			const shown = describeManageReply(reply, res.ok, token !== null);
			this.lines = shown.lines;
			this.status = shown.status;
			this.pending = shown.canConfirm ? { request, token: reply.token ?? null } : null;
			if (res.ok && token !== null) onApplied();
		} catch (err) {
			this.status = errorMessage(err);
			this.pending = null;
		} finally {
			this.busy = false;
		}
	}

	cancel(): void {
		this.pending = null;
		this.lines = [];
		this.status = '';
	}
}

/** The repos the form may name, fetched when a form opens. */
export async function loadFound(): Promise<FoundReply> {
	const res = await fetch(url('/api/projects/found'));
	if (!res.ok) throw new Error(`request failed (${res.status})`);
	return (await res.json()) as FoundReply;
}
