---
kind: ask
title: UI/UX fixes: pick one per problem (P1 to P10) for the project page
task: apd-ui-taste
questionKind: direction
autopilotWaited: kind direction is on the stop list
---

## Question

Which fixes do you want built on the project page? Pick one letter per problem (or skip a problem), for example "P1a, P2a, P3b, P8a". The recommended mix at the end combines every recommended fix.

## Context

Each problem below has a screenshot of today's page (red outline = the spot), then 2 to 3 fixes, each with a screenshot of the same spot fixed, at the same width. Click a picture to enlarge. Live mockups: /Users/minh.tran/Documents/agent-planner-dashboard-proof/ui-taste/problems.html (open from disk).

Today's whole page at 1920 px:

![Today, 1920 px](attachments/current-1920x1200.png)




### P1 The same news shows 3 times

The left Now card ("1 card waits on you"), the centre question banner and the right Pending review card all say the same thing.

Problem:

![shots/P1-today.png](attachments/P1-today.png)


- **P1a** (recommended): The full card lives once, in Pending review on the right; the header gets a small "1 to review" chip that jumps to it; no left line, no banner. Cost: 12k tokens. Why: the card is where you act, and the chip keeps the signal without a second copy.

![shots/P1a-fix.png](attachments/P1a-fix.png)

- **P1b**: Only the centre banner carries the news (with Open it); the right card collapses to one line. Cost: 15k tokens.

![shots/P1b-fix.png](attachments/P1b-fix.png)

- **P1c**: Only the left Now card carries it as one line with the title; centre banner removed; right card collapses. Cost: 15k tokens.

![shots/P1c-fix.png](attachments/P1c-fix.png)


### P2 The left column is too narrow

At 240 px a task title wraps into 7 lines with a long italic note under it.

Problem:

![shots/P2-today.png](attachments/P2-today.png)


- **P2a** (recommended): Left column 330 px, titles clamp to 2 lines, the italic note is dropped (it is on the task itself). Cost: 8k tokens. Why: smallest change that fixes both the width and the wrapping.

![shots/P2a-fix.png](attachments/P2a-fix.png)

- **P2b**: 330 px list of one-line rows (status dot, ellipsised title, age), pending included. Cost: 12k tokens.

![shots/P2b-fix.png](attachments/P2b-fix.png)

- **P2c**: Left column keeps only Sessions; running tasks move to a strip above the chat as one line. Cost: 15k tokens.

![shots/P2c-fix.png](attachments/P2c-fix.png)


### P3 The chat starts about 430 px down

The header card, the rainbow autopilot banner, the question banner and the tabs all come before the chat, which starts about 430 px down (it was 520 px before the Ask session moved into Brainstorm).

Problem:

![shots/P3-today.png](attachments/P3-today.png)


- **P3a** (recommended): One-row header, one-line autopilot strip (history in a popover) and a slim banner: the chat starts about 200 px down. Cost: 20k tokens. Why: keeps every control visible and gets the chat up by about 230 px.

![shots/P3a-fix.png](attachments/P3a-fix.png)

- **P3b**: Autopilot becomes a pill in the header with a popover; slim banner. Cost: 22k tokens.

![shots/P3b-fix.png](attachments/P3b-fix.png)

- **P3c**: One-row header, and autopilot and the review pointer merged into one strip (Open review, Extend, Turn off): no separate banner. Cost: 20k tokens.

![shots/P3c-fix.png](attachments/P3c-fix.png)


### P4 Columns do not line up, big outer margins

Each column starts and ends at a different height, and about 190 px of empty margin sits on both sides at 1920 px.

Problem:

![shots/P4-today.png](attachments/P4-today.png)


- **P4a** (recommended): Full width, three columns stretched to the same top and bottom; the chat and Archived fill the leftover height. Cost: 15k tokens. Why: uses the whole screen and the edges line up.

![shots/P4a-fix.png](attachments/P4a-fix.png)

- **P4b**: Page capped at 1700 px and centred with equal margins, columns still stretch to equal height. Cost: 12k tokens.

![shots/P4b-fix.png](attachments/P4b-fix.png)

- **P4c**: Left and right merged into one 400 px sidebar; the centre gets the rest. Cost: 35k tokens.

![shots/P4c-fix.png](attachments/P4c-fix.png)


### P5 Cards inside cards, nothing is primary

Every block is a bordered card and the items inside are bordered cards again.

Problem:

![shots/P5-today.png](attachments/P5-today.png)


- **P5a** (recommended): Blocks lose their frame and become sections divided by a hairline; only the items stay boxed. Cost: 15k tokens. Why: removes the double border with the least new styling.

![shots/P5a-fix.png](attachments/P5a-fix.png)

- **P5b**: Each column is one soft tray; blocks inside have no border, items are white cards. Cost: 15k tokens.

![shots/P5b-fix.png](attachments/P5b-fix.png)

- **P5c**: No frames anywhere; the item that needs you gets a coloured left edge and is the only emphasised thing. Cost: 18k tokens.

![shots/P5c-fix.png](attachments/P5c-fix.png)


### P6 ALL-CAPS labels shout

PENDING REVIEW, READY FOR PICKUP, ARCHIVED, QUESTION and SUMMARY are caps with wide tracking.

Problem:

![shots/P6-today.png](attachments/P6-today.png)


- **P6a** (recommended): Sentence case, 13 px bold, muted: "Pending review", "Ready for pickup"; kind tags keep a small mono tag in the same case. Cost: 6k tokens. Why: cheapest, and the labels stop competing with titles.

![shots/P6a-fix.png](attachments/P6a-fix.png)

- **P6b**: Keep caps but 11 px, light tracking and full-strength text colour. Cost: 5k tokens.

![shots/P6b-fix.png](attachments/P6b-fix.png)

- **P6c**: Lowercase mono labels with a "## " prefix, terminal style. Cost: 6k tokens.

![shots/P6c-fix.png](attachments/P6c-fix.png)


### P7 Right column wastes space

An empty Ready for pickup box with a disabled button, and Archived cards with a long body and two orange mono date lines.

Problem:

![shots/P7-today.png](attachments/P7-today.png)


- **P7a** (recommended): Empty pickup is one line with a 0; archived items are 2-line rows: kind tag, title, one muted age. Cost: 14k tokens. Why: about 60% less height, no information lost (open the row for the body).

![shots/P7a-fix.png](attachments/P7a-fix.png)

- **P7b**: Pickup appears only when something is in it; archived as compact rows. Cost: 14k tokens.

![shots/P7b-fix.png](attachments/P7b-fix.png)

- **P7c**: Pickup as one line; Archived collapsed behind "Show 3 of 136 archived" with the filter kept. Cost: 12k tokens.

![shots/P7c-fix.png](attachments/P7c-fix.png)


### P8 Faint text fails contrast

The faint grey (#8891a0 on white) is 3.2:1, below WCAG AA 4.5:1. Dark mode faint is 3.4:1.

Problem:

![shots/P8-today.png](attachments/P8-today.png)


- **P8a** (recommended): Keep the cool grey family; faint becomes #5f6a7b (5.4:1) and the dark faint #8b93a1 (5.6:1); accent lifted to AA. Cost: 5k tokens. Why: same look, passes AA in light and dark.

![shots/P8a-fix.png](attachments/P8a-fix.png)

- **P8b**: High-contrast slate + teal: white surface, near-black text, faint #4f5c70. Cost: 8k tokens.

![shots/P8b-fix.png](attachments/P8b-fix.png)

- **P8c**: Warm paper: cream surface, terracotta accent, faint #6c6252. Cost: 8k tokens.

![shots/P8c-fix.png](attachments/P8c-fix.png)


### P9 Narrow screens: review far from the chat, header wraps

At 1280 px the Review column stacks far from the chat; at 400 px the header wraps into 6 pieces.

Problem:

![shots/P9-today-1280.png](attachments/P9-today-1280.png)

![shots/P9-today-400.png](attachments/P9-today-400.png)


- **P9a** (recommended): Below 1500 px the left column folds into a one-line Running strip above the chat and Review stays beside it (340 px); at 400 px the header is one row and Review follows the chat. Cost: 25k tokens. Why: review stays next to the chat at 1280 and the header stops wrapping.

![shots/P9a-fix-1280.png](attachments/P9a-fix-1280.png)

![shots/P9a-fix-400.png](attachments/P9a-fix-400.png)

- **P9b**: Below 1500 px Review becomes a "Review 1" button that opens a drawer (a bottom bar at 400 px). Cost: 30k tokens.

![shots/P9b-fix-1280.png](attachments/P9b-fix-1280.png)

![shots/P9b-fix-400.png](attachments/P9b-fix-400.png)

- **P9c**: Below 1500 px Review becomes a tab ("Review 1") in the tab row and shows above the chat. Cost: 25k tokens.

![shots/P9c-fix-1280.png](attachments/P9c-fix-1280.png)

![shots/P9c-fix-400.png](attachments/P9c-fix-400.png)


### P10 The Tasks tab lists all 99 tasks

Finished work is as loud as running work; the page is as long as the whole history.

Problem: (page opened at #tasks)

![shots/P10-today.png](attachments/P10-today.png)


- **P10a** (recommended): Running tasks pinned in a highlighted block, pending below, all 96 finished tasks folded into one Done list. Cost: 20k tokens. Why: what is live is the first thing and the history is one click away.

![shots/P10a-fix.png](attachments/P10a-fix.png)

- **P10b**: One 34 px line per task grouped by phase with done counts and a progress bar. Cost: 20k tokens.

![shots/P10b-fix.png](attachments/P10b-fix.png)

- **P10c**: Status filter chips: Running and Pending on, Done off by default, with a "Show 96 done" link. Cost: 15k tokens.

![shots/P10c-fix.png](attachments/P10c-fix.png)


### Recommended mix: every recommended fix together

REC combines P1a, P2a, P3a, P4a, P5a, P6a, P7a, P8a, P9a, P10a: news once (P1a), left 330 px with 2-line titles (P2a), one-row header + one-line autopilot + Ask in the chat bar (P3a), full width equal-height columns (P4a), flat sections (P5a), sentence-case labels (P6a), one-line pickup + compact archived and Brainstorm (P7a), tuned C1 palette (P8a), Running strip and Review beside the chat below 1500 px (P9a), pinned Running + folded Done in Tasks (P10a).



![shots/REC-1920-light.png](attachments/REC-1920-light.png)

![shots/REC-1920-dark.png](attachments/REC-1920-dark.png)

![shots/REC-400-light.png](attachments/REC-400-light.png)

![shots/REC-tasks-1920-light.png](attachments/REC-tasks-1920-light.png)


## Options

- **The recommended mix: P1a, P2a, P3a, P4a, P5a, P6a, P7a, P8a, P9a, P10a (recommended)**: every recommended fix, shown built just above. About 160k tokens in total, built in parts.
- Your own letters per problem: comment with them (for example "P1b, P3c, P8a"). The cost is the sum of the fixes you pick.
- Only the quick wins first: P6a, P8a, P2a (labels, contrast, left column). About 20k tokens, the look barely changes.

## Recommendation

The recommended mix. It fixes all ten problems in one consistent look; the parts can still be built one at a time so you can stop after any of them.
