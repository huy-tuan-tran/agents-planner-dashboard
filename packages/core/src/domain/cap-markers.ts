// The task markers of a cap question, in a file the page can import (plan-cap.ts pulls in node:crypto through verify-cards.ts).

/** The task marker of a question item asked for one kind of cap (`pending.ts add question ... --task cap:eval`). */
export const capQuestionMarker = (kind: 'eval' | 'verify'): string => `cap:${kind}`;

/** Every cap question's marker. */
export const CAP_QUESTION_TASKS: readonly string[] = [capQuestionMarker('eval'), capQuestionMarker('verify')];
