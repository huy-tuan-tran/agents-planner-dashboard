---
kind: question
title: Update status button: dashboard builds the status itself, or it asks the main session (a 4th notice)?
autopilotWaited: kind security is on the stop list
---

## Question

How should the new "Update status" button work: the dashboard builds the status itself from the board, or it asks the main session to write one (a fourth notice your click sends)?

## Context

You asked for "a update status button for main session to quick update status" and a template for it. Today you type "update status" in chat and the main session answers from the board and its own work. The security rules allow only three messages a click sends to a session (Complete, Send to agent now, a ticket's Approve; specs/core/routes-and-security.md, "What can send input or start a process"), so a button that messages the session is a fourth notice and a rule change. The template is the same either way:

- **Now**: one line: what is running, what waits on you (or "nothing waits on you").
- **Running**: each running task: id, title, who works on it (subagent, peer), since when, its last board note.
- **Merged since your last look**: commit, task, one line each (since the last status you opened).
- **Waiting on you**: each card in Review with its kind and a link.
- **Next**: the next step per open task, from its board note.
- **Lessons since last status**: count, link to the summary's Lessons.

## Options

- **Dashboard builds it (recommended)**: the button opens a Status panel the dashboard renders from the board, the inbox, git and the trace, instantly, with no session involved; no new notice, no rule change, works even when the main session is busy or gone. The session's own unrecorded intentions do not show, so the main session keeps its board notes current (it already must). About 40k tokens.
- **Ask the main session**: the button sends the fixed line "update status" to the main session as a fourth notice (your own click, like Send to agent now); the reply follows the template in chat. Needs the rule change in the specs and a fresh security review; the answer waits on the session. About 30k tokens.
- **Both**: the panel, plus a small "Ask the session" link in it that sends the notice. About 60k tokens and the rule change.

## Recommendation

Dashboard builds it: instant, no new message to a session, no rule change, and it reads the same records the summary already uses. If a status from the session itself is wanted later, add the notice then.

## How to answer

**Complete** picks the recommended option. Any other pick: comment it on this card (its name, or your own answer), then **Move to pickup**.
