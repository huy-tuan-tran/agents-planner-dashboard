// The closing line of every message the dashboard sends the Brainstorm session (a chat message, the main session's message, an ask's question or follow-up).
// The server appends it and the page cuts it off again to show what the user typed, so both read it from here and cannot drift apart.

/** The line every message to the session ends with: how to answer and what it may write, never that it is read only. */
export const ASK_ANSWER_STYLE = 'Answer in Markdown, as briefly as the question allows. Read anything you need; write only in your Brainstorm workspace and through ask-card.ts.';

/** Earlier wordings of that line: sessions started before a change still hold them in their transcripts, so the page keeps cutting them. */
export const ASK_ANSWER_STYLE_PAST: readonly string[] = ['Answer in Markdown, as briefly as the question allows. You are read only: read what you need, change nothing.'];

/** `text` without the answer-style line (current or past wording) at its end, and the blank line before it. */
export function withoutAnswerStyle(text: string): string {
	const trimmed = text.trimEnd();
	for (const line of [ASK_ANSWER_STYLE, ...ASK_ANSWER_STYLE_PAST]) {
		if (trimmed.endsWith(line)) return trimmed.slice(0, -line.length).replace(/\s+$/, '');
	}
	return text;
}

// A skill the user ran in the Brainstorm session chat (`/<name> args` at the start of their message): the server adds the skill's instructions after the typed words,
// and the page cuts them off again, so the user's own row shows what they typed. Both read the header from here.

/** The header line of a skill expansion: who ran it, whose skill it is (`origin`: the user's own, or a project repo's), from which file, and how to apply it. */
export const skillExpansionHeader = (name: string, file: string, origin: string): string => `The user ran the skill /${name} (${origin}). Its instructions follow (from ${file}); apply them within your own tools and limits:`;

const SKILL_EXPANSION_RE = /\n\nThe user ran the skill \/[a-z0-9][a-z0-9-]{0,63} \([^\n)]*\)\. Its instructions follow \(from [^\n]*\); apply them within your own tools and limits:\n[\s\S]*$/;

/** `text` without a skill expansion at its end (the typed words before it stay); any other text as it is. */
export function withoutSkillExpansion(text: string): string {
	return text.replace(SKILL_EXPANSION_RE, '');
}
