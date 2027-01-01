#!/usr/bin/env bash
# Scaffold for this case: the project files, its dashboard data folder (fixture session id
# 00000000-0000-4000-8000-0000000000a1, or FIXTURE_SESSION_ID) and an env-only .claude/settings.local.json when the runner wrote none.
# A sessions.json beside this script replaces the default registry (every plan's main session is the fixture session).
set -eu
case_dir="$(cd "$(dirname "$0")" && pwd -P)"
home="${AGENT_PLANNER_HOME:-$(cd "$case_dir/../../../.." && pwd)}"
session="${FIXTURE_SESSION_ID:-00000000-0000-4000-8000-0000000000a1}"
cp -R "$case_dir/files/." .
mkdir -p .agents/dashboard/plans .agents/dashboard/.runtime .claude
registered=""
for plan in .agents/dashboard/plans/*/; do
	[ -d "$plan" ] || continue
	id="$(basename "$plan")"
	mkdir -p "$plan/pending" "$plan/pickup" "$plan/done" "$plan/docs"
	registered="${registered}${registered:+,}\"$id\":{\"sessionId\":\"$session\",\"terminal\":null,\"registeredAt\":\"2026-11-06T07:00:00.000Z\"}"
done
for project in .agents/dashboard/projects/*/; do
	[ -d "$project" ] || continue
	mkdir -p "$project/pending" "$project/pickup" "$project/done" "$project/docs"
done
if [ -f "$case_dir/sessions.json" ]; then
	sed "s/{{session}}/$session/g" "$case_dir/sessions.json" > .agents/dashboard/.runtime/sessions.json
else
	printf '{"plans":{%s},"workers":[]}\n' "$registered" > .agents/dashboard/.runtime/sessions.json
fi
if [ ! -f .claude/settings.local.json ]; then
	printf '{"env":{"AGENT_PLANNER_HOME":"%s","AGENT_PLANNER_DATA":"%s"}}\n' "$home" "$PWD/.agents/dashboard" > .claude/settings.local.json
fi
