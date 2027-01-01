// Preloaded into every test file by bunfig.toml: every test process gets its own data folder holding one plan, "tera", which is also
// the optional default plan (AGENT_PLANNER_PLAN). A test never touches the data of a real project and can keep using the convenience.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Always a fresh folder, never one the shell already names: a project's .claude/settings.local.json puts the real AGENT_PLANNER_DATA
// and AGENT_PLANNER_HOME into every Claude session's environment, and a test run from such a session once wrote its fixture plans into
// the real data folder.
const data = mkdtempSync(path.join(tmpdir(), 'planner-test-data-'));
process.env.AGENT_PLANNER_DATA = data;
const plan = path.join(data, 'plans', 'tera');
for (const sub of ['pending', 'pickup', 'done', 'docs']) mkdirSync(path.join(plan, sub), { recursive: true });
writeFileSync(path.join(plan, 'state.json'), '{"meta":{},"tasks":[],"findings":[],"log":[]}\n');
writeFileSync(path.join(plan, 'plan-meta.json'), '{"title":"Tera","status":"active"}\n');
process.env.AGENT_PLANNER_PLAN = 'tera';
// The code under test is this checkout's, whichever checkout the shell's AGENT_PLANNER_HOME names.
process.env.AGENT_PLANNER_HOME = path.resolve(import.meta.dir, '..', '..');
// init.ts and dashboards.ts write the machine's list of dashboards (~/.config/agent-planner/dashboards.json unless this names
// another file), so every test gets its own file inside its data folder, set unconditionally like the data folder itself.
process.env.AGENT_PLANNER_REGISTRY = path.join(data, 'dashboards.json');
// A peer's child worktree has a pointer file in ~/.cache/agent-planner/worktrees/, and a hook or CLI that finds one for its folder acts as
// that peer (session-start.ts skips the stack): every test gets an empty folder of its own, set unconditionally, and a test that needs a
// pointer names its own folder.
process.env.DASHBOARD_WORKTREE_POINTERS_DIR = path.join(data, 'worktree-pointers');
delete process.env.DASHBOARD_DATA_DIR;
// A test run inside a delegated session (peers.ts delegate) would be refused every claim of the user's words.
delete process.env.DASHBOARD_DELEGATED;
delete process.env.DASHBOARD_PLANS_BASE;
// The session running the tests is itself interactive (entrypoint cli): without this every hook a test starts would record its prompt as the user typing.
delete process.env.CLAUDE_CODE_ENTRYPOINT;
// Spawned dashboards inherit these: files on disk are seen in 100 ms instead of 2 s, and every rate limit's gap is a quarter of its real length (a command a route runs, like session stop, must finish inside the shrunk gap)
// (timing.ts beside this file gives the waits). Production never sets them.
process.env.DASHBOARD_POLL_MS ||= '100';
process.env.DASHBOARD_RATE_LIMIT_SCALE ||= '0.25';
// No test may reach the real embedder installed on this machine (~/.cache/agent-planner/); a test that wants the stand-in sets `fake` itself.
process.env.DASHBOARD_EMBEDDER ||= 'off';
// note, link and add start the library worker, which runs `claude -p`: no test may reach a real claude on the user's login. A test that
// wants the worker turns it on together with DASHBOARD_CLAUDE_BIN pointing at fake-claude-print.ts.
process.env.DASHBOARD_LIBRARY_WORKER ||= 'off';
// The fake embedder stops once this process is gone, so a killed or interrupted run leaves none behind (fake-embedder.ts).
process.env.FAKE_EMBEDDER_OWNER_PID ||= String(process.pid);
delete process.env.CLAUDE_PROJECT_DIR;
