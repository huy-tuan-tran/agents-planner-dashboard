<script lang="ts">
	// Delete on an ask, and the delete request the Brainstorm session may leave on it: the user's own clicks, after a confirm, on POST /api/brainstorm/delete (guarded,
	// loopback only; specs/core/data-and-inbox.md, "Brainstorm"). The session's own delete never deletes without the user's words; without them it leaves a request,
	// shown here as "Delete requested by the Brainstorm session: <reason>" with Confirm delete (deletes) and Keep (clears the request). Its reason is untrusted
	// text, drawn as {...} text only. Nothing here messages a session.
	import { errorMessage } from '../lib/format.ts';
	import { url } from '../lib/base.ts';
	import { pageRefOf } from '../lib/page-ref.ts';
	import { ASK_DELETE_CONFIRM, askDeleteRequestText } from './review-view.ts';
	import { CONFIRM_ORDER, NOTE_ORDER, placementOf, slotClass, type ActionPlan } from '../detail/detail-actions.ts';
	import { postJson } from '../lib/post.ts';

	// `page`: a plan id or `project:<id>` (what the request names); `item`: the ask (only one waiting in Pending review shows anything).
	// `plan`: the detail page's action bar (detail/detail-actions.ts): Delete, or Keep and Confirm delete, then sit in its row, in its order.
	let { page, item, plan = undefined }: { page: string; plan?: ActionPlan | undefined; item: { id: string; status: string; askDeleteRequested?: string | undefined; askDeleteReason?: string | undefined; askDeleteStamp?: string | undefined; edited?: string | undefined; created?: string | undefined; askTransformRequested?: string | undefined } } = $props();
	const place = (id: 'delete' | 'keep' | 'confirm-delete') => (plan ? placementOf(plan, id) : null);
	let confirming = $state(false);
	let busy = $state(false);
	let error = $state('');
	// The card changed after the delete was requested: the click is about old content, so the first Confirm delete only re-binds the request (the next one deletes).
	const changed = $derived(Boolean(item.askDeleteRequested) && (item.askDeleteStamp ?? '') !== (item.edited || item.created || ''));

	async function post(body: object, failure: string): Promise<void> {
		busy = true;
		error = '';
		try {
			await postJson(url('/api/brainstorm/delete'), { ...pageRefOf(page), id: item.id, ...body });
			confirming = false;
		} catch (err) {
			error = `${failure}: ${errorMessage(err)}`;
		}
		busy = false;
	}
</script>

{#if item.status === 'pending' && !item.askTransformRequested}
	<span class="ask-delete" class:in-bar={Boolean(plan)} data-ask-delete>
		{#if item.askDeleteRequested}
			<!-- The Brainstorm session asked for this delete and the user has not answered: only the user's click deletes it or keeps it. -->
			<span class="ask-delete-request" data-ask-delete-request role="alert">
				<span class="confirm-text" style:order={plan ? NOTE_ORDER : undefined}>{askDeleteRequestText(item.askDeleteReason)}{changed ? ' Changed since the delete was requested: confirm again to delete what it says now.' : ''}</span>
				<button type="button" class={plan ? slotClass(place('keep')?.slot ?? 'secondary') : 'comment-cancel'} style:order={place('keep')?.order} disabled={busy} onclick={() => post({ keep: true }, 'Not kept')}>Keep</button>
				<button type="button" class={plan ? slotClass(place('confirm-delete')?.slot ?? 'primary') : 'comment-send'} style:order={place('confirm-delete')?.order} disabled={busy} onclick={() => post(changed ? { restamp: true } : {}, 'Not deleted')}>Confirm delete</button>
			</span>
		{:else if confirming}
			<span class="confirm-text" style:order={plan ? CONFIRM_ORDER.text : undefined}>{ASK_DELETE_CONFIRM}</span>
			<button type="button" class="comment-cancel" style:order={plan ? CONFIRM_ORDER.cancel : undefined} onclick={() => (confirming = false)}>Cancel</button>
			<button type="button" class="comment-send" style:order={plan ? CONFIRM_ORDER.yes : undefined} disabled={busy} onclick={() => post({}, 'Not deleted')}>Yes, delete it</button>
		{:else}
			<button type="button" class={plan ? slotClass(place('delete')?.slot ?? 'danger') : 'comment-cancel'} style:order={place('delete')?.order} title="Delete this ask and its comments for good" onclick={() => (confirming = true)}>Delete</button>
		{/if}
		<span class="comment-status" style:order={plan ? NOTE_ORDER : undefined} role="alert">{error}</span>
	</span>
{/if}

<style>
	.ask-delete { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; margin-top: 0.5rem; }
	.ask-delete-request { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; }
	.confirm-text { font-size: 0.8rem; color: var(--fg-muted); overflow-wrap: anywhere; }
	/* In the detail page's bar the spans only group: their buttons are items of the bar's row, the request text and notes take a full line. */
	.ask-delete.in-bar, .ask-delete.in-bar .ask-delete-request { display: contents; }
	.in-bar .confirm-text, .in-bar .comment-status { flex: 1 1 100%; }
	.in-bar .comment-status:empty { display: none; }
</style>
