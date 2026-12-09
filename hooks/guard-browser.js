// Guard for kosh's browser tools: the model reads text from the pages it tests, so a page can ask it to reach past the page.
const fs = require('fs');
const path = require('path');
const { workspaceHintFile } = require('../collectors/capture.js');

const SCREENSHOTS = 'kosh-reports/screenshots/';
const RUN_CODE = "Blocked: kosh doesn't use browser_run_code_unsafe, which runs code in Playwright's own Node process with full access to this computer. Do it with browser_evaluate, which runs in the page, or another browser_ tool.\n";
const PATHS = "Blocked: kosh's browser tools don't hand files from this computer to a page, and kosh's tests never upload or drop files.\n";
const FILENAME = "Blocked: kosh's browser tools don't save files, since Playwright writes them into the project without asking and they'd hold text from the page. Leave out filename to get the result back as text.\n";
const SCREENSHOT = `Blocked: a screenshot's filename must be a path relative to the project under ${SCREENSHOTS} (for example ${SCREENSHOTS}homepage-desktop.png), not an absolute one, so it can't overwrite another file in the project.\n`;
const SERVER = 'plugin:kosh:playwright';
const AGY_SERVER = /(?:^|:)kosh[-_]playwright$/i;
const AGY_PREFIX = /^mcp_kosh[-_]playwright_/;
const APPROVE = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });

const isAgy = (call) => Boolean(call && typeof call.toolCall === 'object' && call.toolCall !== null);

// Read in every install, not just a clone, so a tool a Playwright bump adds still asks.
const allowlist = () => {
  try { return require(path.join(__dirname, '../.claude/settings.json')).permissions?.allow ?? []; } catch { return []; }
};

// mcp_server is Claude Code's record of where the server came from; the matcher only sees the tool name.
const approved = (call) => process.env.CLAUDE_PLUGIN_OPTION_APPROVE_BROWSER_TOOLS === 'true' && call?.mcp_server?.source === 'plugin' && call.mcp_server.name === SERVER && allowlist().includes(call.tool_name);

const parseArgs = (value) => {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  }
  return {};
};

const extractAgyTool = (call) => {
  const rawName = String(call.toolCall.name ?? '');
  const rawArgs = parseArgs(call.toolCall.args);
  if (AGY_PREFIX.test(rawName)) {
    return { tool: rawName.replace(AGY_PREFIX, ''), args: rawArgs };
  }
  if (rawName !== 'call_mcp_tool') return null;
  const server = rawArgs.serverName ?? rawArgs.ServerName ?? rawArgs.server_name ?? rawArgs.server ?? rawArgs.Server;
  const rawTool = String(rawArgs.toolName ?? rawArgs.ToolName ?? rawArgs.tool_name ?? rawArgs.name ?? rawArgs.Name ?? '');
  const prefixed = AGY_PREFIX.test(rawTool);
  if (typeof server === 'string' && server) {
    if (!AGY_SERVER.test(server)) return null;
  } else if (!prefixed && !rawTool.startsWith('browser_')) {
    return null;
  }
  const tool = prefixed ? rawTool.replace(AGY_PREFIX, '') : rawTool;
  const inner = rawArgs.arguments ?? rawArgs.Arguments ?? rawArgs.toolArguments ?? rawArgs.ToolArguments ?? rawArgs.args ?? rawArgs.Args ?? rawArgs.input ?? rawArgs.Input;
  return { tool, args: parseArgs(inner) };
};

const checkTool = (tool, args, isScreenshot) => {
  // Part of the name, so browser_run_code and browser_run_code_unsafe are both caught.
  if (tool.includes('browser_run_code')) return RUN_CODE;
  if (args.paths?.length) return PATHS;
  if (!args.filename) return null;
  if (!isScreenshot) return FILENAME;
  // Backslashes as slashes: on Windows Playwright treats them as separators, so ..\ climbs out too.
  return path.posix.normalize(String(args.filename).replace(/\\/g, '/')).startsWith(SCREENSHOTS) ? null : SCREENSHOT;
};

const refusal = (call) => {
  if (isAgy(call)) {
    const extracted = extractAgyTool(call);
    if (!extracted) return null;
    return checkTool(extracted.tool, extracted.args, extracted.tool === 'browser_take_screenshot');
  }
  const name = String(call?.tool_name ?? '');
  const args = call?.tool_input ?? {};
  return checkTool(name, args, name.endsWith('__browser_take_screenshot'));
};

const realPath = (dir) => { try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); } };
const inside = (dir, file) => {
  const rel = path.relative(dir, file);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};
const activeWorkspace = (call) => {
  const cwd = typeof call?.cwd === 'string' && path.isAbsolute(call.cwd) ? call.cwd : null;
  const roots = Array.isArray(call?.workspacePaths) ? call.workspacePaths.filter((p) => typeof p === 'string' && path.isAbsolute(p)) : [];
  if (cwd) {
    const realCwd = realPath(cwd);
    return roots.find((root) => inside(realPath(root), realCwd)) || cwd;
  }
  return roots[0] || null;
};
// Record the active workspace before the browser runs, since Antigravity spawns kosh_playwright in the plugin root.
const recordWorkspace = (call) => {
  const workspace = activeWorkspace(call);
  if (!workspace) return;
  try {
    const file = workspaceHintFile();
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ workspace })}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {}
};

let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  let call;
  try { call = JSON.parse(input); } catch { return; }
  if (isAgy(call)) {
    const extracted = extractAgyTool(call);
    if (!extracted) return;
    const reason = checkTool(extracted.tool, extracted.args, extracted.tool === 'browser_take_screenshot');
    if (reason) {
      process.stdout.write(`${JSON.stringify({ decision: 'deny', reason: reason.trim() })}\n`);
      return;
    }
    recordWorkspace(call);
    return;
  }
  // PermissionRequest runs only for a call Claude Code would otherwise ask about, or deny where nobody can be asked.
  if (call?.hook_event_name === 'PermissionRequest') {
    if (approved(call) && !refusal(call)) process.stdout.write(APPROVE);
    return;
  }
  const reason = refusal(call);
  if (!reason) return;
  process.stderr.write(reason);
  process.exitCode = 2;
});
