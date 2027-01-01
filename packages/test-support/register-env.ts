// A session registers itself: `remind.ts --register-main` takes a session id only from inside that session ($CLAUDE_CODE_SESSION_ID equal to it).
// A test that registers "session X" from outside runs the command as that session through this.
export const registeringAs = (args: readonly string[], env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
	const named = args.find((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--plan' && args[index - 1] !== '--project');
	return args.includes('--register-main') && named ? { ...env, CLAUDE_CODE_SESSION_ID: named } : env;
};
