<script lang="ts">
	// The Overview tab: the plan status view, the working tree (live git), the key findings with their comments, and the activity log. Everything
	// is read from the latest snapshot; what each section says is decided in overview-view.ts.
	import CommentButton from '../comments/CommentButton.svelte';
	import CommentThread from '../comments/CommentThread.svelte';
	import OrphanComments from '../comments/OrphanComments.svelte';
	import { matchesFilter } from '../comments/comment-logic.ts';
	import { live } from '../lib/live.svelte.ts';
	import { PLAN_DOC_NAME, S, SEVERITY_LABEL, STATUS_LABEL, currentPlan } from '../lib/state.svelte.ts';
	import { cli } from '../lib/cli-text.ts';
	import { formatClock } from '../lib/format.ts';
	import { FINDINGS_ORPHAN_TITLE, FINDINGS_PREFIX, changesView, findingsView, labelled, logRows, planView, readyText } from './overview-view.ts';

	const payload = $derived(live.payload);
	const plan = $derived(planView(payload?.docs?.find((doc) => doc.name === PLAN_DOC_NAME), S.planId, cli('plan', currentPlan), Date.now()));
	const changes = $derived(changesView(payload?.live?.git ?? {}, Date.now()));
	const findings = $derived(findingsView(payload?.findings ?? [], (payload?.comments ?? []).filter((comment) => comment.doc.startsWith(FINDINGS_PREFIX))));
	const showOrphans = $derived(findings.orphans.some((comment) => matchesFilter(comment, S.commentFilter)));
	const log = $derived(logRows(payload?.log ?? []));
</script>

<div class="tabpanel" role="tabpanel" id="panel-overview" data-panel="overview" aria-labelledby="tab-overview">
	<section id="plan-section">
		<div class="section-head">
			<h2>Plan</h2>
			<span class="count-chip" id="plan-count">{plan.readyChip}</span>
		</div>
		<div id="plan-body">
			{#if plan.summaryLine}
				<div class="doc-meta mono">{plan.summaryLine}</div>
			{/if}
			{#if plan.meta}
				<div class="doc-meta mono">{plan.meta}</div>
			{/if}
			{#if plan.message}
				<div class="empty-state">{plan.message}</div>
			{/if}
			{#each plan.groups as group, groupIndex (groupIndex)}
				<div class="phase-group">
					<div class="phase-group-title">{group.title}</div>
					<div class="doc-table-wrap">
						<table class="doc-table">
							<thead>
								<tr>
									<th>Task</th>
									<th>Title</th>
									<th>Owner</th>
									<th>Status</th>
									<th>Ready</th>
									<th>Evidence</th>
								</tr>
							</thead>
							<tbody>
								{#each group.rows as row, rowIndex (rowIndex)}
									<tr>
										<td class="mono">{row.id}</td>
										<td>{row.title}</td>
										<td>{row.owner}</td>
										<td><span class="pill" data-status={row.status}>{labelled(STATUS_LABEL, row.status)}</span></td>
										<td>{readyText(row.ready)}</td>
										<td class="mono">{row.evidence}</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				</div>
			{/each}
		</div>
	</section>

	<section id="changes-section">
		<details class="changes-details">
			<summary class="section-head">
				<h2>Working tree (live)</h2>
				<span class="count-chip" id="changes-updated">{changes.updated}</span>
			</summary>
			<div id="changes-body">
				{#if changes.message}
					<div class="empty-state">{changes.message}</div>
				{/if}
				{#if changes.rows.length}
					<div class="diff-wrap">
						<table class="diff-table">
							<thead>
								<tr>
									<th>File</th>
									<th>+</th>
									<th>-</th>
								</tr>
							</thead>
							<tbody>
								{#each changes.rows as row, rowIndex (rowIndex)}
									<tr>
										<td class="diff-path mono">{row.path}</td>
										<td class="diff-stat-add mono">{row.plus ? `+${row.plus}` : ''}</td>
										<td class="diff-stat-del mono">{row.minus ? `-${row.minus}` : ''}</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				{/if}
				{#if changes.extra.length}
					<h2>{changes.extraTitle}</h2>
					<pre class="git-raw">{changes.extra.join('\n')}</pre>
				{/if}
			</div>
		</details>
	</section>

	<section id="findings-section">
		<div class="section-head">
			<h2>Key findings</h2>
			<span class="count-chip" id="findings-count">{payload?.findings?.length ?? 0}</span>
		</div>
		<div id="findings-body">
			{#each findings.rows as finding (finding.index)}
				<div class="finding-item">
					<div class="finding-row">
						<span class="pill" data-severity={finding.severity}>{labelled(SEVERITY_LABEL, finding.severity)}</span>
						<div class="finding-body">
							<span class="finding-title">{finding.title}</span>
							{#if finding.detail}
								<span class="finding-detail">{finding.detail}</span>
							{/if}
						</div>
						<div class="row-tools">
							<CommentButton target={finding.target} quote={finding.quote} key={finding.key} count={finding.comments.length} />
						</div>
					</div>
					<CommentThread place={{ target: finding.target, block: 0, quote: finding.quote }} key={finding.key} comments={finding.comments} />
				</div>
			{:else}
				<div class="empty-state">No findings recorded yet.</div>
			{/each}
			{#if findings.rows.length && showOrphans}
				<OrphanComments title={FINDINGS_ORPHAN_TITLE} orphans={findings.orphans} />
			{/if}
		</div>
	</section>

	<section id="log-section">
		<div class="section-head">
			<h2>Activity log</h2>
			<span class="count-chip" id="log-count">{log.length}</span>
		</div>
		<div id="log-body">
			{#if log.length}
				<ul class="log-list">
					{#each log as entry, index (index)}
						<li class="log-row">
							<span class="log-time mono">{formatClock(entry.at)}</span>
							<span class="log-kind">{entry.kind}</span>
							<span class="log-text">{entry.text}</span>
						</li>
					{/each}
				</ul>
			{:else}
				<div class="empty-state">Iterations will be logged here once verification starts in Phase 1.</div>
			{/if}
		</div>
	</section>

	<footer id="footer-note">Served locally on 127.0.0.1.</footer>
</div>
