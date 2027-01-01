// The context library registers its page (/library, on the plans shell) and its section of the plans page (the item count, the newest
// items and the way to /library). With the add-on off neither is handed out, and the server answers /library with 404.
import { registerPage, registerSection } from '../registry.ts';
import LibraryPage from './LibraryPage.svelte';
import LibrarySection from './LibrarySection.svelte';

registerPage('library', { segment: 'library', component: LibraryPage });
registerSection('library', 'plans', LibrarySection);
