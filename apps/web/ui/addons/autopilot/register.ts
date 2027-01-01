// The autopilot add-on registers its two parts of the page: the switch and banner on the project page's header, and the banner on a plan page's
// header. With the add-on off neither is handed out, and the server answers /api/autopilot with 404.
import { registerSection } from '../registry.ts';
import AutopilotBar from './AutopilotBar.svelte';
import AutopilotPlanBanner from './AutopilotPlanBanner.svelte';

registerSection('autopilot', 'project-header', AutopilotBar);
registerSection('autopilot', 'plan-header', AutopilotPlanBanner);
