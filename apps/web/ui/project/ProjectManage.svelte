<script lang="ts">
	// The project form at the foot of the project page's Plans tab (plan j-one-port, j-17): rename the project, attach a found repo, detach one of
	// its repos, or remove it. Each button first asks for a preview (what each step would do, nothing written), and only its Confirm writes. The
	// CLI does the same through the same core code (projects.ts, init.ts --project).
	import { url } from '../lib/base.ts';
	import { live } from '../lib/live.svelte.ts';
	import ManagePreview from './ManagePreview.svelte';
	import { ManageFlow, loadFound } from './manage-flow.svelte.ts';
	import { type FoundReply, type ManageAction, type ManageRequest, attachable, detachable, lookedLine } from './project-manage.ts';

	const project = $derived(live.project?.project ?? null);
	const repos = $derived(detachable(project?.repos ?? []));
	const flow = new ManageFlow();

	let title = $state('');
	let repo = $state('');
	let newRepo = $state('');
	let found = $state<FoundReply | null>(null);
	let foundError = $state('');
	const toAttach = $derived(found ? attachable(found.repos, project?.repos ?? []) : []);

	async function opened(event: Event & { currentTarget: HTMLDetailsElement }): Promise<void> {
		if (!event.currentTarget.open || found) return;
		try {
			found = await loadFound();
		} catch (err) {
			foundError = String(err);
		}
	}

	function preview(action: ManageAction): void {
		if (!project) return;
		const id = project.id;
		const request: ManageRequest = action === 'rename' ? { action, project: id, title: title.trim() } : action === 'detach' ? { action, project: id, repo } : action === 'attach' ? { action, project: id, repo: newRepo } : { action, project: id };
		void flow.send(request, null);
	}

	function confirm(): void {
		const pending = flow.pending;
		if (!pending) return;
		void flow.send(pending.request, pending.token, () => {
			if (pending.request.action === 'remove') location.assign(url('/'));
			if (pending.request.action === 'attach') newRepo = '';
		});
	}
</script>

{#if project}
	<details class="manage-zone" id="project-manage" ontoggle={opened}>
		<summary>Manage project</summary>
		<p class="manage-hint">Each change shows what it would do first; nothing is written until you confirm. The CLI does the same: <code>projects.ts title|delete</code>, <code>init.ts --project</code>.</p>
		<div class="draft-form-row">
			<input type="text" class="draft-input" id="manage-title" maxlength="80" placeholder={project.title} aria-label="New project title" bind:value={title} />
			<button type="button" class="filter-btn" id="manage-rename" disabled={flow.busy || !title.trim()} onclick={() => preview('rename')}>Preview rename</button>
		</div>
		<div class="draft-form-row">
			<select class="draft-input" id="manage-attach-repo" aria-label="Repo to attach" bind:value={newRepo} disabled={toAttach.length === 0}>
				<option value="">{toAttach.length ? 'Pick a repo to attach' : 'No other repo found'}</option>
				{#each toAttach as name (name)}
					<option value={name}>{name}</option>
				{/each}
			</select>
			<button type="button" class="filter-btn" id="manage-attach" disabled={flow.busy || !newRepo} onclick={() => preview('attach')}>Preview attach</button>
		</div>
		<p class="manage-hint" id="manage-looked">{foundError || lookedLine(found)}</p>
		<div class="draft-form-row">
			<select class="draft-input" id="manage-repo" aria-label="Repo to detach" bind:value={repo} disabled={repos.length === 0}>
				<option value="">{repos.length ? 'Pick a repo to detach' : 'No repo to detach (the home stays)'}</option>
				{#each repos as name (name)}
					<option value={name}>{name}</option>
				{/each}
			</select>
			<button type="button" class="filter-btn" id="manage-detach" disabled={flow.busy || !repo} onclick={() => preview('detach')}>Preview detach</button>
		</div>
		<div class="draft-form-row">
			<span class="manage-hint">Remove moves the project to projects/_deleted/ and takes its plans out (nothing is erased).</span>
			<button type="button" class="filter-btn danger-btn" id="manage-remove" disabled={flow.busy} onclick={() => preview('remove')}>Preview remove</button>
		</div>
		<ManagePreview {flow} onConfirm={confirm} />
	</details>
{/if}
