// Small argument helpers shared by the CLIs and hooks (the value after `--name`, every value of a repeatable flag).

export function flagValue(args: readonly string[], name: string): string | undefined {
	const index = args.indexOf(name);
	return index === -1 ? undefined : args[index + 1];
}

export function flagValues(args: readonly string[], name: string): string[] {
	const values: string[] = [];
	for (let i = 0; i < args.length; i += 1) if (args[i] === name) values.push(args[++i] ?? '');
	return values;
}
