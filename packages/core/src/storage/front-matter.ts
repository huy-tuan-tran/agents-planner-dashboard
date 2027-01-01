// The "title: x" lines of a front matter block, shared by inbox items (`---` markdown front matter) and reports
// (markdown front matter, or a leading `<!--dashboard ... -->` comment on an HTML report).

/** A front matter block's fields: field name -> its value (trimmed text after the first colon). */
export type FrontMatterFields = Record<string, string>;

/** A front matter block taken apart from the text after it. */
export interface FrontMatterParts {
	fields: FrontMatterFields;
	body: string;
}

/** "key: value" lines -> { key: value } (first colon splits; blank and colon-less lines are skipped). */
export function parseFields(block: string): FrontMatterFields {
	const fields: FrontMatterFields = {};
	for (const line of String(block).split('\n')) {
		const colon = line.indexOf(':');
		if (colon > 0) fields[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
	}
	return fields;
}

/** `---\n<fields>\n---\n<body>` -> { fields, body } or null */
export function splitFrontMatter(raw: string): FrontMatterParts | null {
	const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
	return match ? { fields: parseFields(match[1] ?? ''), body: (match[2] ?? '').trim() } : null;
}

/** `<!--dashboard\n<fields>-->\n<page>` -> { fields, body } or null */
export function splitHtmlMeta(raw: string): FrontMatterParts | null {
	const match = /^<!--dashboard\n([\s\S]*?)-->\n?([\s\S]*)$/.exec(raw);
	return match ? { fields: parseFields((match[1] ?? '').trimEnd()), body: (match[2] ?? '').trim() } : null;
}
