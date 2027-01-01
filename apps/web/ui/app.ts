// The page app, built by Vite into public/dist/app.js. The server serves plans.html for /, /project/<id> and an add-on's page (the library's /library), and plan.html for
// /plan/<id>; each shell names its page on <body data-page>, the plans shell's pages are told apart by the path, and the root component
// renders the whole page into <body>.
//
// Everything that could ever contain agent or terminal output, or content from state.json, is shown as component text ({...}) only, never
// with innerHTML or {@html}, because that data is untrusted.

import './lib/addon-boot.ts';
import { mount } from 'svelte';
import PlanPage from './pages/PlanPage.svelte';
import PlansPage from './pages/PlansPage.svelte';
import ProjectPage from './pages/ProjectPage.svelte';
import { currentPlan, currentProject } from './lib/state.svelte.ts';
import { pagePathOf, url } from './lib/base.ts';
import { addonPageAt } from './addons/installed.ts';

// An add-on's own page (the library's /library) is found by the page's path inside its dashboard; none, or its add-on off: the plans page.
const addonPage = addonPageAt(pagePathOf(location.pathname));
if (document.body.dataset.page !== 'plan') mount(currentProject ? ProjectPage : (addonPage ?? PlansPage), { target: document.body });
// Only a /plan/<valid id> path shows a plan (the plan shell is also served at /plan-page.html); anything else goes to the plan list.
else if (currentPlan) mount(PlanPage, { target: document.body });
else location.replace(url('/'));
