---
title: W8: which features stay core and which become add-ons?
---

## Question

Which features stay core and which become add-ons that can be turned on and off?

## Context

The dashboard ships every feature as one piece. You asked to split what is core from what is an add-on that is easy to turn on and off, then move the code and the docs to match (wishlist W8). Measured coupling decides what is practical.

- Projects have 50+ importers in all four apps. Verify tasks have 12, including the finish check. Autopilot has 14, but each one is a gate that can read "off".
- Peers and the chat engine reach into core files (plan drift, plan delete, the state payload, page headers). Network view, math, the Map, the library, chat visuals and the harness eval sit at the edge.
- The core would be: plans and tasks, the board, the inbox (review items, comments, docs), the daemon and hooks, routes and security, projects, verify tasks.

## Options

- **Core as above, add-ons: network view, math, library, Map, git viewer, chat visuals, harness eval, then autopilot, improvement tickets, peers, chat engine (recommended).** About 460k tokens for the whole move in nine phases. The first seven add-ons are small and safe. The last four need gates in core and are done later. Projects and verify stay core, so no data model rewrite.
- **Small list only: network view, math, library, Map, git viewer, chat visuals, harness eval.** About 240k tokens. Fast and low risk. Autopilot, peers and the chat engine stay in core, so the largest features are still not switchable.
- **Everything possible is an add-on, including projects and verify.** About 700k tokens or more. Needs a rewrite of the project scope in plans, hooks and the page. The finish check would depend on an optional add-on. High risk of regressions.

## Recommendation

Take the first option. Start with the small add-ons, then autopilot, improvement, peers and the chat engine once the registry has proved itself. Keep projects and verify tasks in the core. The next step after you choose is phase 1, the registry and the network view as pilot, about 60k tokens.
