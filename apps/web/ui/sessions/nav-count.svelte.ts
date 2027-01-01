// The Sessions sidebar's count, shared with the phone summary line (project/PhoneSummary.svelte) so both say the same number: SessionNav writes it
// from the groups it lists (other dashboards included), the summary only reads it.
export const navSummary = $state({ listed: 0, waiting: 0 });
