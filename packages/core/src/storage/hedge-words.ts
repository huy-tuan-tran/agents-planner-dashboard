// Words that must never be mistaken for a card's name, and the test for a negation or a hedge. They live in storage so that the layer that makes an ask's id (pending-core.ts) can keep a
// negation or a hedge from becoming a whole short id, and the words gate (domain/user-words.ts) reads the same lists.

export const NEGATION = /\b(don'?t|do not|dont|doesn'?t|never|not|no|nope|nor|none|nothing|without|instead|keep|cancel|stop|wait|hold off|undo|restore|maybe|unless|if|but|except|besides|other than|leave|spare|skip|ignore|exclude|avoid|cannot|can'?t|won'?t|shouldn'?t|wouldn'?t)\b|n't/i;
/**
 * Whether the text holds a negation or a hedge. FAIL CLOSED on what it cannot place: after NFKC and with every apostrophe look-alike made the plain one, an `n`, one
 * character that is no letter, digit, space or plain apostrophe, then `t`, or a modifier letter or a combining mark, count as a negation too.
 */
export function negated(text: string): boolean {
	const plain = text.normalize('NFKC').replace(/[‘’‛ʹʻʼʽ´`′＇Ꞌꞌ᾿῾ʹ΄]/g, "'");
	return NEGATION.test(plain) || /n[^\p{L}\p{N}\s']t/iu.test(plain) || /[ʰ-˿\p{M}]/u.test(text) || /[ʰ-˿\p{M}]/u.test(plain);
}


/** Words that are never a short name, even as the start of an id (`the-foo`, `open-questions`): common words, and the action words themselves. */
export const NOT_A_NAME = new Set(['a', 'an', 'the', 'it', 'its', 'this', 'that', 'these', 'those', 'them', 'they', 'all', 'any', 'one', 'ones', 'some', 'old', 'new', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'is', 'are', 'me', 'my', 'you', 'we', 'now', 'please', 'just', 'also', 'card', 'cards', 'ask', 'asks', 'idea', 'ideas', 'open', 'reopen', 'ready', 'task', 'tasks', 'delete', 'remove', 'mark', 'move', 'put', 'make', 'turn', 'into', 'as', 'with', 'from', 'about', 'what', 'which', 'how', 'why', 'not', 'yes', 'no', 'ok', 'later', 'someday', 'perhaps', 'soon', 'eventually', 'maybe', 'never', 'dont', 'cant', 'wont', 'nothing', 'none', 'stop', 'wait', 'cancel', 'keep', 'skip', 'hold', 'undo', 'leave']);

/**
 * Whether a typed word is a negation, a hedge or a common or action word: such a word never names a card, and no card may have it as its whole short id. Only a bare word is tested (a name with
 * a hyphen or a digit is a name, and ids such as `keep-alive` or `...-in-the-...` stay names).
 */
export const isUnsafeShortName = (word: string): boolean => {
	const lower = word.toLowerCase();
	return NOT_A_NAME.has(lower) || (!/[-0-9]/.test(lower) && NEGATION.test(lower.replace(/[‘’`´]/g, "'")));
};
