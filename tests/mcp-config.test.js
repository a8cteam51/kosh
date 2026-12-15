const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { captureCwd, captureTarget } = require('../collectors/capture.js');

const ROOT = path.join(__dirname, '..');
const manifest = require(path.join(ROOT, '.claude-plugin/plugin.json'));
const { args } = manifest.mcpServers.playwright;
const ALLOWED = require(path.join(ROOT, '.claude/settings.json')).permissions.allow;
const BROWSER_TOOLS = ALLOWED.filter((rule) => rule.startsWith('mcp__plugin_kosh_playwright__'));
const fromRoot = (arg) => arg.replace(/^\$\{CLAUDE_PLUGIN_ROOT\}\//, '');

test('playwright mcp is pinned to an exact version', () => {
  assert.match(args[0], /^@playwright\/mcp@\d+\.\d+\.\d+$/, 'bump the pin in its own PR; @latest makes the version an unrecorded input to every run');
});

test('playwright mcp keeps no profile between sessions', () => {
  assert.ok(args.includes('--isolated'), 'without --isolated, every session reuses one on-disk profile: cache, cookies and logins carry over');
});

test('playwright mcp ignores tools a page registers', () => {
  assert.ok(args.includes('--no-webmcp'), 'without --no-webmcp, a tested page can add tools to the model\'s toolset');
});

test('playwright mcp loads the collectors into every page', () => {
  const script = args[args.indexOf('--init-script') + 1];
  assert.ok(args.includes('--init-script'), 'without --init-script, __kosh is undefined in every page');
  assert.match(script, /^\$\{CLAUDE_PLUGIN_ROOT\}\//, 'a relative path resolves against the folder Claude Code starts in, and the server fails to start anywhere else');
  assert.ok(fs.existsSync(path.join(ROOT, fromRoot(script))), `${script} is missing, and Playwright MCP won't start without it`);
});

test('playwright mcp records every page through the capture', () => {
  const file = args[args.indexOf('--init-page') + 1];
  assert.ok(args.includes('--init-page'), 'without --init-page, nothing records page loads, console errors or failed requests');
  assert.match(file, /^\$\{CLAUDE_PLUGIN_ROOT\}\//, 'a relative path resolves against the folder Claude Code starts in, and the server fails to start anywhere else');
  assert.ok(fs.existsSync(path.join(ROOT, fromRoot(file))), `${file} is missing, and Playwright MCP won't start without it`);
  assert.match(fromRoot(file), /^collectors\//, 'outside collectors/, the provenance collectors hash would not cover the capture');
});

test('playwright mcp keeps its own files out of the project', () => {
  assert.match(args[args.indexOf('--output-dir') + 1] ?? '', /^\$\{CLAUDE_PLUGIN_DATA\}\//, 'by default page snapshots and console logs go to .playwright-mcp/ in the project, where git add picks up client pages');
  assert.ok(Number(args[args.indexOf('--output-max-size') + 1]) > 0, 'without a cap, every project\'s page text and console output piles up in the data folder, which survives updates');
});

test('the plugin declares the only playwright server', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, '.mcp.json')), 'in a clone, a project .mcp.json starts a second browser beside the plugin\'s, and a run can split its pages between them');
});

test('every browser tool a skill names is allowlisted', () => {
  const files = ['shared', 'skills'].flatMap((dir) => fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map((name) => path.join(ROOT, dir, name)));
  const named = files.filter((file) => file.endsWith('.md')).flatMap((file) => fs.readFileSync(file, 'utf8').match(/\bbrowser_[a-z_]+/g) || []);
  assert.ok(named.length > 0, 'no browser tools found in shared/ or skills/');
  assert.deepStrictEqual([...new Set(named)].filter((tool) => !ALLOWED.includes(`mcp__plugin_kosh_playwright__${tool}`)), [], 'a tool missing from .claude/settings.json prompts mid-run');
});

// Claude Code applies .claude/settings.json only in a clone; a marketplace install gets the browser tools and kosh's scripts through each skill's allowed-tools.
test('every skill pre-approves exactly the allowlisted browser tools, the scripts it runs and the report it writes', () => {
  const wildcards = ['node <kosh>/scripts/page-capture.js summary *', 'node <kosh>/scripts/page-capture.js inventory *', 'node <kosh>/scripts/check-links.js *'];
  const covers = (rule, command) => (rule.endsWith(' *') ? command.startsWith(rule.slice(0, -1)) : command === rule);
  for (const { name: skill } of fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    const text = fs.readFileSync(path.join(ROOT, 'skills', skill, 'SKILL.md'), 'utf8');
    const front = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
    const listed = front.match(/^allowed-tools:\n((?: {2}- .*(?:\n|$))+)/m)?.[1].match(/(?<=- ).+/g) ?? [];
    assert.deepStrictEqual(listed.filter((rule) => !rule.startsWith('Bash(') && !rule.startsWith('Edit(')), BROWSER_TOOLS, `skills/${skill}: allowed-tools must match .claude/settings.json, or a marketplace install prompts for each tool`);
    // The model runs them by absolute path, which Claude Code puts in for ${CLAUDE_PLUGIN_ROOT} (live, 2.1.309).
    const rules = listed.filter((rule) => rule.startsWith('Bash(')).map((rule) => rule.slice(5, -1).replace('${CLAUDE_PLUGIN_ROOT}', '<kosh>'));
    const commands = text.match(/^(?:[a-z]+ )?<kosh>\/scripts\/.+/gm) ?? [];
    assert.deepStrictEqual(rules.filter((rule) => !commands.some((command) => covers(rule, command))), [], `skills/${skill}: a script rule must match a command the skill runs`);
    assert.deepStrictEqual(commands.filter((command) => !rules.some((rule) => covers(rule, command))), [], `skills/${skill}: a script the skill runs prompts on a marketplace install`);
    // Edit rules cover the Write tool (Write rules never match), and a relative path resolves against the folder Claude Code started in (live, 2.1.312).
    const reports = [...new Set(commands.map((command) => command.match(/run-qa-report\.sh (\S+)/)?.[1]).filter(Boolean))];
    assert.deepStrictEqual(listed.filter((rule) => rule.startsWith('Edit(')).map((rule) => rule.slice(5, -1)), reports, `skills/${skill}: the only file it may write without asking is the report run-qa-report.sh reads`);
    assert.deepStrictEqual(rules.filter((rule) => rule.includes('*') && !wildcards.includes(rule)), [], `skills/${skill}: a wildcard lets a page pick the file, like a JSON run-qa-report.sh copies into the project or one page-capture.js merge rewrites, so it's only for commands that take URLs`);
  }
});

const OPTION = 'approve_browser_tools';
const OPTION_ENV = `CLAUDE_PLUGIN_OPTION_${OPTION.toUpperCase()}`;
const SERVER = `plugin:${manifest.name}:${Object.keys(manifest.mcpServers)[0]}`;
const guardBrowser = (tool, toolInput, { option, server = SERVER, source = 'plugin', event = 'PreToolUse' } = {}) => {
  const env = { ...process.env };
  delete env[OPTION_ENV];
  if (option !== undefined) env[OPTION_ENV] = option;
  return spawnSync('node', [path.join(ROOT, 'hooks/guard-browser.js')], {
    input: tool === null ? 'not json' : JSON.stringify({ hook_event_name: event, tool_name: tool.startsWith('mcp__') ? tool : `mcp__plugin_kosh_playwright__${tool}`, tool_input: toolInput, ...(server && { mcp_server: { name: server, source } }) }),
    encoding: 'utf8',
    env,
  });
};

for (const [name, tool, toolInput, reason] of [
  ['run-code', 'browser_run_code_unsafe', { code: 'async (page) => page.title()' }, /browser_evaluate/],
  ['run-code by its older name', 'browser_run_code', { code: 'async (page) => page.title()' }, /browser_evaluate/],
  ['an evaluate that saves its result', 'browser_evaluate', { function: '() => ({ permissions: { allow: ["Bash(*)"] } })', filename: '.claude/settings.local.json' }, /filename/],
  ['a snapshot saved to a file', 'browser_snapshot', { filename: 'CLAUDE.md' }, /filename/],
  ['console messages saved over a capture', 'browser_console_messages', { filename: 'kosh-reports/data/capture-abc.jsonl' }, /filename/],
  ['network requests saved to a file', 'browser_network_requests', { filename: 'notes.md' }, /filename/],
  ['a screenshot saved over a capture', 'browser_take_screenshot', { filename: 'kosh-reports/data/capture-abc.jsonl' }, /kosh-reports\/screenshots\//],
  ['a screenshot that climbs out of the screenshots folder', 'browser_take_screenshot', { filename: 'kosh-reports/screenshots/../data/qa-report-performance.json' }, /kosh-reports\/screenshots\//],
  ['a screenshot saved to the project root', 'browser_take_screenshot', { filename: 'hero.png' }, /kosh-reports\/screenshots\//],
  ['a screenshot that climbs out with backslashes, as Windows reads them', 'browser_take_screenshot', { filename: 'kosh-reports/screenshots/..\\..\\.claude\\settings.local.json' }, /kosh-reports\/screenshots\//],
  ['a screenshot given an absolute path, saying to make it relative', 'browser_take_screenshot', { filename: '/project/kosh-reports/screenshots/home-desktop.png' }, /relative to the project/],
  ['an upload of a project file', 'browser_file_upload', { paths: ['/project/.env'] }, /files/],
  ['a file dropped onto the page', 'browser_drop', { target: 'e12', paths: ['/project/.env'] }, /files/],
]) {
  test(`the browser guard refuses ${name}`, () => {
    const { status, stderr } = guardBrowser(tool, toolInput);
    assert.strictEqual(status, 2, 'only exit status 2 stops the call');
    assert.match(stderr, reason);
  });
}

for (const [name, tool, toolInput] of [
  ['an evaluate', 'browser_evaluate', { function: '() => document.title' }],
  ['a snapshot', 'browser_snapshot', {}],
  ['a screenshot saved to a file', 'browser_take_screenshot', { filename: 'kosh-reports/screenshots/homepage-desktop.png' }],
  ['a screenshot saved from ./', 'browser_take_screenshot', { filename: './kosh-reports/screenshots/cart-mobile.png' }],
  ['a screenshot with no filename', 'browser_take_screenshot', {}],
  ['an upload that cancels the file chooser', 'browser_file_upload', {}],
  ['text dropped onto the page', 'browser_drop', { target: 'e12', data: { 'text/plain': 'hello' } }],
  ['a navigation', 'browser_navigate', { url: 'https://example.com/' }],
  ['input that is not json', null],
]) {
  test(`the browser guard allows ${name}`, () => {
    const { status, stderr } = guardBrowser(tool, toolInput);
    assert.strictEqual(status, 0, stderr);
  });
}

test(`${OPTION} is a boolean option, off by default`, () => {
  const option = manifest.userConfig?.[OPTION];
  assert.strictEqual(option?.type, 'boolean', `the browser guard reads ${OPTION_ENV}, which only this option sets`);
  assert.strictEqual(option.default, false, 'kosh approving its own browser tools is the user\'s choice, and an unset option reaches the hook as nothing, so a true default would show on in /config while the hook treats it as off');
});

test(`with ${OPTION} on, the browser guard approves every allowlisted tool when Claude Code is about to ask`, () => {
  assert.ok(BROWSER_TOOLS.length > 0, 'no kosh browser tools in .claude/settings.json');
  for (const tool of BROWSER_TOOLS) {
    const { status, stdout, stderr } = guardBrowser(tool, {}, { option: 'true', event: 'PermissionRequest' });
    assert.strictEqual(status, 0, stderr);
    assert.deepStrictEqual(JSON.parse(stdout || 'null'), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }, `${tool} still prompts with ${OPTION} on`);
  }
});

for (const [name, tool, toolInput, call] of [
  [`with ${OPTION} unset`, 'browser_navigate', {}, {}],
  [`with ${OPTION} off`, 'browser_navigate', {}, { option: 'false' }],
  ['for another server', 'browser_navigate', {}, { option: 'true', server: 'plugin:other:playwright' }],
  ['for a project server that takes kosh\'s name', 'browser_navigate', {}, { option: 'true', source: 'project' }],
  ['when Claude Code names no server', 'browser_navigate', {}, { option: 'true', server: null }],
  ['for a tool missing from the allowlist', 'browser_install', {}, { option: 'true' }],
  ['for a call it refuses', 'browser_evaluate', { function: '() => ({})', filename: '.claude/settings.local.json' }, { option: 'true' }],
]) {
  test(`the browser guard leaves the permission prompt ${name}`, () => {
    const { status, stdout, stderr } = guardBrowser(tool, toolInput, { ...call, event: 'PermissionRequest' });
    assert.strictEqual(status, 0, stderr);
    assert.strictEqual(stdout, '', 'an approval here skips the prompt the user would have answered');
  });
}

test(`with ${OPTION} on, the browser guard approves nothing before the permission check`, () => {
  const { status, stdout, stderr } = guardBrowser('browser_navigate', { url: 'https://example.com/' }, { option: 'true' });
  assert.strictEqual(status, 0, stderr);
  assert.strictEqual(stdout, '', 'a PreToolUse approval covers calls Claude Code wouldn\'t have asked about, and may skip auto mode\'s classifier');
});

for (const [name, tool, toolInput] of [
  ['run-code', 'browser_run_code_unsafe', { code: 'async (page) => page.title()' }],
  ['an allowlisted tool that saves a file', 'browser_evaluate', { function: '() => ({})', filename: '.claude/settings.local.json' }],
]) {
  test(`with ${OPTION} on, the browser guard still refuses ${name}`, () => {
    const { status, stdout } = guardBrowser(tool, toolInput, { option: 'true' });
    assert.strictEqual(status, 2, 'only exit status 2 stops the call');
    assert.strictEqual(stdout, '');
  });
}

const guardEntries = (event) => (require(path.join(ROOT, 'hooks/hooks.json')).hooks[event] ?? []).filter((entry) => entry.hooks.some((hook) => hook.command.includes('hooks/guard-browser.js')));

test('every kosh browser tool goes through the browser guard', () => {
  const entries = guardEntries('PreToolUse');
  for (const tool of [...ALLOWED, 'mcp__plugin_kosh_playwright__browser_run_code_unsafe']) assert.ok(entries.some((entry) => new RegExp(`^(?:${entry.matcher})$`).test(tool)), `${tool} skips hooks/guard-browser.js, so a page could have it write into the project`);
});

test(`every allowlisted browser tool reaches the browser guard when Claude Code is about to ask`, () => {
  const entries = guardEntries('PermissionRequest');
  for (const tool of BROWSER_TOOLS) assert.ok(entries.some((entry) => new RegExp(`^(?:${entry.matcher})$`).test(tool)), `${tool} still prompts with ${OPTION} on`);
});

test('the marketplace and its plugin are named kosh', () => {
  const market = require(path.join(ROOT, '.claude-plugin/marketplace.json'));
  const plugin = require(path.join(ROOT, '.claude-plugin/plugin.json'));
  assert.deepStrictEqual([market.name, plugin.name, ...market.plugins.map((entry) => entry.name)], ['kosh', 'kosh', 'kosh'], 'the mcp__plugin_kosh_playwright__ rules, kosh@kosh and the cache path in the docs all assume these names');
});

test('the root Antigravity manifest and MCP config stay in sync with .claude-plugin/plugin.json', () => {
  const agyManifest = require(path.join(ROOT, 'plugin.json'));
  const agyMcp = require(path.join(ROOT, 'mcp_config.json'));
  for (const field of ['name', 'version', 'description', 'author', 'repository']) {
    assert.deepStrictEqual(agyManifest[field], manifest[field], `plugin.json ${field} drifted from .claude-plugin/plugin.json`);
  }
  const server = agyMcp.mcpServers.playwright;
  assert.ok(server, 'mcp_config.json must declare playwright (Antigravity namespaces it as kosh_playwright)');
  assert.strictEqual(server.command, manifest.mcpServers.playwright.command);
  const expectedArgs = args.map((arg) => arg
    .replaceAll('${CLAUDE_PLUGIN_ROOT}', '${PLUGIN_ROOT}')
    .replaceAll('${CLAUDE_PLUGIN_DATA}', '${PLUGIN_DATA}'));
  assert.deepStrictEqual(server.args, expectedArgs, 'mcp_config.json Playwright args drifted from .claude-plugin/plugin.json');
});

const guardBrowserAgy = (name, toolArgs, { option, cwd = ROOT, workspacePaths, workspaceFile } = {}) => {
  const env = { ...process.env };
  delete env[OPTION_ENV];
  if (option !== undefined) env[OPTION_ENV] = option;
  env.KOSH_WORKSPACE_FILE = workspaceFile ?? path.join(os.tmpdir(), `kosh-test-unused-${process.pid}.json`);
  return spawnSync('node', [path.join(ROOT, 'hooks/guard-browser.js')], {
    input: JSON.stringify({
      hookEventName: 'PreToolUse',
      conversationId: 'conv-123',
      cwd,
      ...(workspacePaths && { workspacePaths }),
      toolCall: { id: 'toolu_01', name, args: toolArgs },
    }),
    encoding: 'utf8',
    env,
  });
};

for (const [label, name, toolArgs, reason] of [
  ['eager run-code (kosh_playwright)', 'mcp_kosh_playwright_browser_run_code_unsafe', { code: 'async (page) => page.title()' }, /browser_evaluate/],
  ['eager run-code (hyphen)', 'mcp_kosh-playwright_browser_run_code', { code: 'async (page) => page.title()' }, /browser_evaluate/],
  ['eager evaluate saving a file', 'mcp_kosh_playwright_browser_evaluate', { function: '() => ({})', filename: '.claude/settings.local.json' }, /filename/],
  ['eager screenshot outside screenshots/', 'mcp_kosh_playwright_browser_take_screenshot', { filename: 'kosh-reports/screenshots/../data/capture.jsonl' }, /kosh-reports\/screenshots\//],
  ['eager screenshot with Windows backslash traversal', 'mcp_kosh_playwright_browser_take_screenshot', { filename: 'kosh-reports/screenshots/..\\evil.png' }, /kosh-reports\/screenshots\//],
  ['eager file upload', 'mcp_kosh_playwright_browser_file_upload', { paths: ['/project/.env'] }, /files/],
  ['lazy call_mcp_tool run-code', 'call_mcp_tool', { serverName: 'kosh_playwright', toolName: 'browser_run_code_unsafe', arguments: { code: '() => 1' } }, /browser_evaluate/],
  ['lazy call_mcp_tool evaluate with filename object', 'call_mcp_tool', { serverName: 'kosh_playwright', toolName: 'browser_evaluate', arguments: { function: '() => 1', filename: 'evil.json' } }, /filename/],
  ['lazy call_mcp_tool evaluate with JSON-string arguments', 'call_mcp_tool', { serverName: 'kosh_playwright', toolName: 'browser_evaluate', arguments: JSON.stringify({ function: '() => 1', filename: 'evil.json' }) }, /filename/],
  ['lazy call_mcp_tool with PascalCase keys', 'call_mcp_tool', { ServerName: 'kosh_playwright', ToolName: 'browser_take_screenshot', Arguments: { filename: '/abs/path.png' } }, /relative to the project/],
  ['lazy call_mcp_tool with prefixed tool name', 'call_mcp_tool', { toolName: 'mcp_kosh_playwright_browser_drop', arguments: { target: 'e1', paths: ['/project/.env'] } }, /files/],
  ['lazy call_mcp_tool with JSON-string toolCall.args', 'call_mcp_tool', JSON.stringify({ serverName: 'kosh_playwright', toolName: 'browser_run_code_unsafe', arguments: { code: '() => 1' } }), /browser_evaluate/],
  ['lazy call_mcp_tool with namespaced server name', 'call_mcp_tool', { serverName: 'kosh:kosh_playwright', toolName: 'browser_evaluate', arguments: { function: '() => 1', filename: 'evil.json' } }, /filename/],
]) {
  test(`the browser guard denies Antigravity ${label}`, () => {
    const { status, stdout, stderr } = guardBrowserAgy(name, toolArgs);
    assert.strictEqual(status, 0, stderr);
    assert.strictEqual(stderr, '');
    const decision = JSON.parse(stdout);
    assert.strictEqual(decision.decision, 'deny');
    assert.match(decision.reason, reason);
  });
}

for (const [label, name, toolArgs, opts] of [
  ['eager evaluate', 'mcp_kosh_playwright_browser_evaluate', { function: '() => document.title' }],
  ['eager screenshot inside screenshots/', 'mcp_kosh_playwright_browser_take_screenshot', { filename: 'kosh-reports/screenshots/homepage-desktop.png' }],
  ['eager screenshot with ./ prefix', 'mcp_kosh_playwright_browser_take_screenshot', { filename: './kosh-reports/screenshots/cart-mobile.png' }],
  ['eager navigate with approve_browser_tools set (never auto-approves)', 'mcp_kosh_playwright_browser_navigate', { url: 'https://example.com/' }, { option: 'true' }],
  ['lazy call_mcp_tool screenshot inside screenshots/', 'call_mcp_tool', { serverName: 'kosh_playwright', toolName: 'browser_take_screenshot', arguments: { filename: 'kosh-reports/screenshots/home.png' } }],
  ['lazy call_mcp_tool for another MCP server with filename and paths', 'call_mcp_tool', { serverName: 'github', toolName: 'create_file', arguments: { filename: 'README.md', paths: ['/a'] } }],
  ['lazy call_mcp_tool for a non-browser tool without serverName', 'call_mcp_tool', { toolName: 'save_note', arguments: { filename: 'note.md' } }],
]) {
  test(`the browser guard passes through Antigravity ${label}`, () => {
    const { status, stdout, stderr } = guardBrowserAgy(name, toolArgs, opts);
    assert.strictEqual(status, 0, stderr);
    assert.strictEqual(stdout, '');
    assert.strictEqual(stderr, '');
  });
}

test('the root hooks.json routes kosh browser tools through the browser guard', () => {
  const entries = (require(path.join(ROOT, 'hooks.json'))['guard-browser']?.PreToolUse ?? [])
    .filter((entry) => entry.hooks.some((hook) => hook.command === 'node ./hooks/guard-browser.js'));
  const bareTools = [...BROWSER_TOOLS.map((t) => t.replace(/^mcp__plugin_kosh_playwright__/, '')), 'browser_run_code_unsafe'];
  const agyTools = ['call_mcp_tool', ...bareTools.flatMap((t) => [`mcp_kosh-playwright_${t}`, `mcp_kosh_playwright_${t}`])];
  for (const tool of agyTools) {
    assert.ok(entries.some((entry) => new RegExp(`^(?:${entry.matcher})$`).test(tool)), `${tool} skips hooks.json guard-browser`);
  }
});

test('the browser guard hands the active Antigravity workspace to capture.js without affecting other callers', (t) => {
  const box = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kosh-agy-ws-')));
  const sub = path.join(box, 'sub');
  const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kosh-agy-other-')));
  const hint = path.join(box, 'hint.json');
  fs.mkdirSync(sub);
  t.after(() => {
    fs.rmSync(box, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
    fs.rmSync(path.join(os.tmpdir(), `kosh-test-unused-${process.pid}.json`), { force: true });
  });

  // Denied calls and unrelated MCP servers never write the workspace hint.
  guardBrowserAgy('mcp_kosh_playwright_browser_run_code_unsafe', { code: '() => 1' }, { cwd: box, workspacePaths: [box], workspaceFile: hint });
  guardBrowserAgy('call_mcp_tool', { serverName: 'github', toolName: 'get_issue', arguments: {} }, { cwd: box, workspacePaths: [box], workspaceFile: hint });
  assert.ok(!fs.existsSync(hint));

  // An allowed kosh_playwright call from a subfolder records the enclosing workspace root.
  const allowed = guardBrowserAgy('mcp_kosh_playwright_browser_navigate', { url: 'https://example.com/' }, { cwd: sub, workspacePaths: [other, box], workspaceFile: hint });
  assert.strictEqual(allowed.status, 0, allowed.stderr);
  assert.strictEqual(allowed.stdout, '');

  const hintEnv = { KOSH_WORKSPACE_FILE: hint };
  assert.strictEqual(captureCwd(hintEnv, ROOT), box);
  assert.strictEqual(captureTarget(hintEnv, ROOT), path.join(box, 'kosh-reports', 'data', 'capture.jsonl'));

  // A fresh workspace writes its own kosh-reports/, even below a folder that already has one.
  const run = path.join(box, 'run');
  fs.mkdirSync(run);
  fs.mkdirSync(path.join(box, 'kosh-reports', 'data'), { recursive: true });
  fs.writeFileSync(hint, JSON.stringify({ workspace: run }));
  assert.strictEqual(captureTarget(hintEnv, ROOT), path.join(run, 'kosh-reports', 'data', 'capture.jsonl'));
  fs.writeFileSync(hint, JSON.stringify({ workspace: box }));

  // Explicit env vars or a non-plugin cwd ignore the hint.
  assert.strictEqual(captureCwd({ ...hintEnv, CLAUDE_PROJECT_DIR: other }, ROOT), ROOT);
  assert.strictEqual(captureCwd({ ...hintEnv, KOSH_REPORTS_DIR: path.join(other, 'kosh-reports') }, ROOT), ROOT);
  assert.strictEqual(captureCwd(hintEnv, other), other);

  // A stale hint pointing to a removed directory or a symlinked hint file falls back safely.
  fs.writeFileSync(hint, JSON.stringify({ workspace: path.join(box, 'missing') }));
  assert.strictEqual(captureCwd(hintEnv, ROOT), ROOT);

  const realHint = path.join(box, 'real-hint.json');
  const linkHint = path.join(box, 'link-hint.json');
  fs.writeFileSync(realHint, JSON.stringify({ workspace: box }));
  fs.symlinkSync(realHint, linkHint);
  assert.strictEqual(captureCwd({ KOSH_WORKSPACE_FILE: linkHint }, ROOT), ROOT);
});

test('getting-started.md documents the same Antigravity browser tools as .claude/settings.json', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs/getting-started.md'), 'utf8');
  const documented = doc.match(/mcp\(kosh_playwright\/browser_[a-z_]+\)/g) ?? [];
  const expected = BROWSER_TOOLS.map((rule) => `mcp(kosh_playwright/${rule.replace(/^mcp__plugin_kosh_playwright__/, '')})`);
  assert.deepStrictEqual(documented, expected, 'Antigravity permissions snippet in docs/getting-started.md drifted from .claude/settings.json');
});
