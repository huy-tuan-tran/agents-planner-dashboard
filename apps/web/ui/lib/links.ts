// The page's names for things it links to, with no DOM and no state, so the view modules and their tests import them.

import { url } from './base.ts';
import type { ListedDoc } from './types.ts';

/** A plan's page. */
export const planHref = (id: string): string => url(`/plan/${encodeURIComponent(id)}`);

/** A doc as `#docs/<key>`, the comments and the detail page name it: its file name, or `global:<file name>` for a global doc (a plan doc and a global doc may share a name). */
export const docKey = (doc: Pick<ListedDoc, 'target' | 'name'>): string => (doc.target === 'global' ? `global:${doc.name}` : doc.name);
