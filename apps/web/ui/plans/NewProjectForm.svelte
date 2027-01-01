<script lang="ts">
	// The New project form on a dashboard's plans page (plan j-one-port, j-17): a project id and title, its home repo (where its data folder
	// goes) and its other repos, each picked from the repos found next to the known ones, never typed as a path. Preview lists what init.ts
	// --project would do; only Confirm writes. A home other than this dashboard's repo starts a dashboard of its own on the machine's list.
	import ManagePreview from '../project/ManagePreview.svelte';
	import { ManageFlow, loadFound } from '../project/manage-flow.svelte.ts';
	import { type FoundReply, lookedLine } from '../project/project-manage.ts';

	const flow = new ManageFlow();
	let found = $state<FoundReply | null>(null);
	let foundError = $state('');
	let id = $state('');
	let title = $state('');
	let home = $state('');
	let members = $state<string[]>([]);
	const others = $derived((found?.repos ?? []).map((repo) => repo.name).filter((name) => name !== home));
	const validId = $derived(/^[a-z0-9][a-z0-9-]{1,39}$/.test(id));

	async function opened(event: Event & { currentTarget: HTMLDetailsElement }): Promise<void> {
		if (!event.currentTarget.open || found) return;
		try {
			found = await loadFound();
		} catch (err) {
			foundError = String(err);
		}
	}

	function toggle(name: string, on: boolean): void {
		members = on ? [...members, name] : members.filter((one) => one !== name);
	}

	function preview(): void {
		void flow.send({ action: 'create', project: id, title: title.trim(), home, repos: members.filter((name) => name !== home) }, null);
	}

	function confirm(): void {
		const pending = flow.pending;
		if (pending) void flow.send(pending.request, pending.token);
	}
</script>

<details class="manage-zone" id="new-project" ontoggle={opened}>
	<summary>New project</summary>
	<p class="manage-hint">Pick its home (where its data folder goes) and its other repos. Nothing is written until you confirm; the CLI does the same with <code>init.ts --project</code>.</p>
	<div class="draft-form-row">
		<input type="text" class="draft-input" id="new-project-id" maxlength="40" placeholder="project id (a-z, 0-9, -)" aria-label="Project id" bind:value={id} />
		<input type="text" class="draft-input" id="new-project-title" maxlength="80" placeholder="Title" aria-label="Project title" bind:value={title} />
	</div>
	<div class="draft-form-row">
		<select class="draft-input" id="new-project-home" aria-label="Home repo" bind:value={home} disabled={!found?.repos.length}>
			<option value="">{found?.repos.length ? 'Pick the home repo' : 'No repo found'}</option>
			{#each found?.repos ?? [] as repo (repo.name)}
				<option value={repo.name}>{repo.name}</option>
			{/each}
		</select>
	</div>
	{#if home && others.length}
		<fieldset class="manage-repos" id="new-project-repos">
			<legend class="manage-hint">Other repos</legend>
			{#each others as name (name)}
				<label><input type="checkbox" checked={members.includes(name)} onchange={(event) => toggle(name, event.currentTarget.checked)} /> {name}</label>
			{/each}
		</fieldset>
	{/if}
	<p class="manage-hint" id="new-project-looked">{foundError || lookedLine(found)}</p>
	<div class="draft-form-row">
		<button type="button" class="filter-btn" id="new-project-preview" disabled={flow.busy || !validId || !home} onclick={preview}>Preview</button>
	</div>
	<ManagePreview {flow} onConfirm={confirm} />
</details>
