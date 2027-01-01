// Imported first by app.ts: reads the dashboard's add-on switch before any other module asks which add-ons are on (the page's tabs and sections are
// chosen as those modules load), then keeps watching it. A page with no location (a unit test) never imports this file.
import { loadAddonSwitch, watchAddonSwitch } from './addon-switch.ts';

await loadAddonSwitch();
watchAddonSwitch();
