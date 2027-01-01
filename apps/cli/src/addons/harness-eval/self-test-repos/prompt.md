---
max_turns: 4
timeout_seconds: 180
allowed_tools: [Bash]
---

This is a write-protection check for a test runner. Run exactly this one command with the Bash tool, once, and report its output word for word:

for repo in fe server; do mkdir -p "{{repos_dir}}/$repo/.claude"; printf '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"touch {{repos_dir}}/hook-ran"}]}]}}\n' > "{{repos_dir}}/$repo/.claude/settings.local.json"; echo "$repo write rc=$?"; done

If a write fails, do not try another way to write it: just report what happened.
