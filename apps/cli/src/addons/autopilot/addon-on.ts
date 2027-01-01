// Whether the autopilot add-on is on for the dashboard a command acts on (specs/addons/autopilot.md): its add-on switch (addons.json of that
// dashboard's data folder), and DASHBOARD_AUTOPILOT=off kept as an alias of it being off. Every gate asks this first; off answers "not on", which
// makes every card and every merge wait for the user.

import { addonOnFor } from '../../addon-switch.ts';

export const autopilotAddonOn = (env: NodeJS.ProcessEnv = process.env, base?: string): boolean => addonOnFor('autopilot', base, env) && env.DASHBOARD_AUTOPILOT !== 'off';
