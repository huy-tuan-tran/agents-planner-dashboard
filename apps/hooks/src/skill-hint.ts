// The one line the SessionStart hook adds so a session in a dashboard project loads the agent-planner skill when the work needs it. The
// skill's description alone made a session load it for about a third of the messages that needed it. Printed only where the project has
// the skill (<project>/.claude/skills/agent-planner, a link that init.ts makes or a copy), so it never names a skill the session cannot load.

import { existsSync } from 'node:fs';
import path from 'node:path';

export const SKILL_NAME = 'agent-planner';
export const VERIFY_SKILL_NAME = 'verify-cards';

export const SKILL_HINT = `[dashboard] This project tracks its work on an agent-planner dashboard. Load the ${SKILL_NAME} skill (Skill tool) before you create or track a plan or its tasks, ask the user for a decision or review, handle review or pickup items, comments, reminders or Stop-hook leftovers, save a report or doc for the dashboard, or run plans.ts, plan.ts, pending.ts, close.ts, comments.ts or docs.ts.`;

export const VERIFY_SKILL_HINT = `Load the ${VERIFY_SKILL_NAME} skill (Skill tool) before you add a verify task or write its gates, when a VERIFICATION FAILED line or a verify task waiting on the user shows up, or when the user asks to verify the result.`;

const hasSkill = (projectDir: string, name: string): boolean => existsSync(path.join(projectDir, '.claude', 'skills', name, 'SKILL.md'));

/** Whether `projectDir` has the agent-planner skill installed. */
export const hasAgentPlannerSkill = (projectDir: string): boolean => hasSkill(projectDir, SKILL_NAME);

/** The hint for a session in `projectDir`, or null when the project has neither skill. Each skill is named only where it is installed. */
export function skillHint(projectDir: string): string | null {
	const hints = [hasSkill(projectDir, SKILL_NAME) ? SKILL_HINT : null, hasSkill(projectDir, VERIFY_SKILL_NAME) ? VERIFY_SKILL_HINT : null].filter((hint): hint is string => hint !== null);
	return hints.length === 0 ? null : hints.join(' ');
}
