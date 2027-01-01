// The peers add-on registers the Sub chats tab on both pages (tab-route.ts planTabs and projectTabs): a grid of watch-only windows, one per peer
// session the page shows. With the add-on off the tab bar has no Sub chats and #chats opens nothing; the server also sends no peers.
import { registerTab } from '../registry.ts';
import ChatsTab from './ChatsTab.svelte';

registerTab('peers', { id: 'chats', title: 'Sub chats', component: ChatsTab });
