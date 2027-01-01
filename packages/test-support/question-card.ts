// A question card body with the shape pending.ts requires (packages/core/src/domain/question-card.ts), for tests that add a question and do
// not test the shape itself.
export const QUESTION_BODY = `## Question

Roll out the badge behind a flag?

## Context

The badge is done and its tests pass; the design review that would settle its colours is next week.

## Options

- **Roll out behind a flag (recommended):** it goes out today, off by default, about 5k tokens to wire the flag.
- Wait for the review: nothing goes out until next week, no extra work now.

## Recommendation

Roll out behind a flag: users see nothing until the review settles it, and the work is not held up a week.
`;

/** A cap question (`--task cap:eval` or `cap:verify`) whose recommended option is `recommended`: one bullet line, the round count in it. */
export const capQuestionBody = (recommended = '- **Raise the cap to 6 rounds (recommended):** the stop cases get their runs, at the cost of the sessions and judge calls they take.') => `## Question

The plan's eval cap is reached: raise it?

## Context

Three eval rounds are used; four stop cases still have no run.

## Options

${recommended}
- **Stop here:** the plan ends with the cases it has, nothing more is spent.

## Recommendation

Raise it: the four stop cases are what the plan is for.
`;
