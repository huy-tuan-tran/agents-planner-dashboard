// The chat engine registers the Brainstorm session's control, drawn in the Brainstorm panel's header (the slot `brainstorm-head`), and its chat, the Sessions
// tab's second chat area (`sessions-ask`). With the add-on off the page asks for them and gets nothing, and the server answers every /api/ask route with 404.
import { registerSection } from '../registry.ts';
import AskLogSection from './AskLogSection.svelte';
import AskSessionBar from './AskSessionBar.svelte';

registerSection('chat-engine', 'brainstorm-head', AskSessionBar);
registerSection('chat-engine', 'sessions-ask', AskLogSection);
