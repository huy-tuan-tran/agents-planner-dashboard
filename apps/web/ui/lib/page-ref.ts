// How a request names the page it is for. A page id is a plan id, or `project:<id>` on a project page (no plan id can match it): a POST body
// names it `{ plan }` or `{ project }`, a query string `plan=` or `project=`. Pure, so pure modules (and their tests) can use it.

export type PageRef = { plan: string } | { project: string };

export const PROJECT_PAGE_PREFIX = 'project:';

export const pageRefOf = (page: string): PageRef => (page.startsWith(PROJECT_PAGE_PREFIX) ? { project: page.slice(PROJECT_PAGE_PREFIX.length) } : { plan: page });

export const pageQueryOf = (page: string): string => (page.startsWith(PROJECT_PAGE_PREFIX) ? `project=${encodeURIComponent(page.slice(PROJECT_PAGE_PREFIX.length))}` : `plan=${encodeURIComponent(page)}`);
