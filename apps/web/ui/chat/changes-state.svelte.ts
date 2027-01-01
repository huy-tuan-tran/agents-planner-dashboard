// Whether the Main session tab shows its Changes view instead of the conversation, and the commit a link asked it to scroll to.

export const chatChanges = $state<{ open: boolean; sha: string | null }>({ open: false, sha: null });

export function openChatChanges(sha: string | null): void {
	chatChanges.open = true;
	chatChanges.sha = sha;
}

export function closeChatChanges(): void {
	chatChanges.open = false;
	chatChanges.sha = null;
}
