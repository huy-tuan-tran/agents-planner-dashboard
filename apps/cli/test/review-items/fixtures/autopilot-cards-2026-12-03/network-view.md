---
title: Serve the dashboard to your local network?
---

## Question

Should the dashboard be reachable from other machines on your local network, and if so, how?

## Context

You asked: "can i serve dashboard over local network can same network access the webpage ?"

Not today, by design. The server binds 127.0.0.1 only and refuses any request whose Host is not 127.0.0.1 or localhost on its port (specs/routes-and-security.md, "Security notes"). The page has no login. Anyone who can load it can type into your Claude sessions (the Main session chat, Complete, Send to agent now), start sessions, answer cards and turn autopilot on. Opening it to the network changes the "loopback only" rule in AGENTS.md, so this card is a security card and waits for you.

## Options

- **Keep loopback only; reach it from another machine through an SSH tunnel (recommended).** No code, about 0 tokens. On your Mac, turn on System Settings > General > Sharing > Remote Login. On the other machine run `ssh -N -L 4173:127.0.0.1:4173 <your mac user>@<your mac's LAN IP>`, then open http://127.0.0.1:4173/d/apd/. Only someone with an SSH login to your Mac gets in, but they get full control, the same as you.
- Build a read-only view for the network. About 60k tokens plus a security review. It adds a second listener on your LAN address that serves the pages and read routes only, behind a token in the link. Every button that sends input or starts a process is off there. Anyone with the link sees your plans, cards and chat transcripts, which can hold file contents and paths.
- Open the full page to the network behind a password. About 150k tokens. Anyone with the password can drive your Claude sessions from their machine. This is the largest risk.

## Recommendation

The SSH tunnel, if the other machine is yours or belongs to someone you trust fully: it works today with no code. If teammates should only watch, pick the read-only view instead.
