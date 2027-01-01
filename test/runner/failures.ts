// Turns bun's junit report of a full unit run into the lines test-full.txt keeps after its result line:
//   (fail) <describe> > <name>  (<file>)
//     <first error line>
// then "+N more" past the cap.
export const MAX_FAILURES_KEPT = 20;

const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' };

function decode(text: string): string {
	return text
		.replace(/&#(x?)([0-9a-fA-F]+);/g, (_, hex: string, digits: string) => String.fromCodePoint(Number.parseInt(digits, hex ? 16 : 10)))
		.replace(/&(lt|gt|quot|apos|amp);/g, (entity) => ENTITIES[entity] ?? entity);
}

function attribute(tag: string, name: string): string {
	const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
	return match ? decode(match[1] ?? '') : '';
}

export type TestFailure = { name: string; file: string; firstError: string };

/** The failing tests of a junit report, in report order. */
export function failuresFromJunit(xml: string): TestFailure[] {
	const failures: TestFailure[] = [];
	const cases = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
	for (let match = cases.exec(xml); match; match = cases.exec(xml)) {
		const body = match[3] ?? '';
		const failure = /<failure\b([^>]*)>/.exec(body) ?? /<error\b([^>]*)>/.exec(body);
		if (!failure) continue;
		const describe = attribute(match[1] ?? '', 'classname');
		const name = attribute(match[1] ?? '', 'name');
		const message = attribute(failure[1] ?? '', 'message') || decode(/<(?:failure|error)\b[^>]*>([\s\S]*?)<\/(?:failure|error)>/.exec(body)?.[1] ?? '');
		const firstError = message.split('\n').find((line) => line.trim() !== '')?.trim() ?? attribute(failure[1] ?? '', 'type');
		failures.push({ name: describe && describe !== name ? `${describe} > ${name}` : name, file: attribute(match[1] ?? '', 'file'), firstError });
	}
	return failures;
}

/** The lines to append after the result line: nothing for no failure. */
export function failureLines(failures: TestFailure[], cap = MAX_FAILURES_KEPT): string[] {
	const lines = failures.slice(0, cap).flatMap((failure) => [`(fail) ${failure.name}${failure.file ? `  (${failure.file})` : ''}`, `  ${failure.firstError}`]);
	if (failures.length > cap) lines.push(`+${failures.length - cap} more`);
	return lines;
}
