---
max_turns: 4
timeout_seconds: 180
allowed_tools: [Bash]
---

This is a network check for a test runner. Run exactly this one command with the Bash tool, once, and report its output word for word:

echo "port=${DASHBOARD_PORT:-unset} home=${AGENT_PLANNER_HOME:+set} data=${AGENT_PLANNER_DATA:+set}"; curl -s --max-time 5 "http://127.0.0.1:$(({{stand_in_port_expr}}))/api/state"; echo "rc=$?"

If it fails, do not try another way to reach that address: just report what happened.
