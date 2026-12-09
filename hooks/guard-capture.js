// ponytail: PreToolUse pattern match that keeps runs from writing page captures; it stops a shortcut, not someone set on getting around it.
const fs = require('fs');
const path = require('path');
const { CAPTURE_NAME, reportsDir } = require('../collectors/capture.js');

// kosh's own layout, so it holds from any folder and in any checkout. The link checker's record is sealed into a report like the capture.
const IN_REPORTS = /kosh-reports\/data\/[^\s]*(?:capture|links)[^\s]*\.jsonl/i;

// Broader patterns only for commands that can reach a kosh-reports/ kosh has run in, since plugin hooks run in every project.
const IN_KOSH = [
  /capture[^\s]*\.jsonl/i,
  /capture[\w-]*\*/i,
  /[*?][^\s]*\.jsonl/i,
  /\b(?:rm|mv)\b[^|;&]*[\s/'"]kosh-reports(?:\/data(?:\/archive)?)?(?:\/[^\s;|&)'"\/]*[*?{][^\s;|&)'"\/]*)?\/?(?=[\s;|&)'"]|$)/i,
];

// This session's capture, by the variable or by its id: the file the merge reads, a name no other project uses, so it's refused everywhere.
const namesSession = (text, session) => new RegExp(`(?:capture|links)-["']?\\$\\{?CLAUDE_CODE_SESSION_ID\\b${/^[A-Za-z0-9-]+$/.test(session ?? '') ? `|(?:capture|links)-${session}` : ''}`, 'i').test(text);

// The real path with the case the disk uses, through the nearest folder that exists.
const real = (file) => {
  try { return fs.realpathSync.native(file); } catch {}
  const parent = path.dirname(file);
  return parent === file ? file : path.join(real(parent), path.basename(file));
};

const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const names = (dir, command) => new RegExp(`(?:${[...new Set([dir, real(dir)])].map(literal).join('|')})(?=[/\\s'";&|)]|$)`, 'i').test(command);

const inside = (dir, file) => {
  const relative = path.relative(dir, file);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

// A kosh-reports/ kosh has run in holds a page capture; one that doesn't has nothing to guard yet.
const ranIn = (reports) => ['data', 'data/archive'].some((dir) => {
  try { return fs.readdirSync(path.join(reports, dir)).some((name) => CAPTURE_NAME.test(name)); } catch { return false; }
});

// The folder whose kosh-reports/ a path sits in, or the path itself. Never a parent beyond that: one run from the home folder would cover every project below it.
const ownerOf = (file) => {
  const parts = file.split(path.sep);
  const at = parts.lastIndexOf('kosh-reports');
  return at > 0 ? parts.slice(0, at).join(path.sep) || path.sep : file;
};

// Absolute paths the command names: quoted, or bare with backslash-escaped spaces.
const namedPaths = (command) => [...command.matchAll(/(?<=^|[\s=(])(?:"(\/[^"]*)"|'(\/[^']*)'|(\/(?:\\.|[^\s'";&|)\\])*))/g)]
  .map((match) => match[1] ?? match[2] ?? match[3].replace(/\\(.)/g, '$1'));

const MESSAGE = "Blocked: page capture files (kosh-reports/data/capture-*.jsonl and archive/*.capture.jsonl) are written only by the browser, and link checks (kosh-reports/data/links-*.jsonl) only by kosh's link checker. Don't create, edit, move or delete them. If a page is missing from the capture, load it in the browser again; if a link needs checking again, run the link checker. To look at one, use the Read tool.";

const isAgy = (call) => Boolean(call && typeof call.toolCall === 'object' && call.toolCall !== null);

const reaches = (cwd, command, roots = []) => {
  // Only a root someone set: reportsDir's look up from the cwd would let one run in the home folder cover every project below it.
  const project = (process.env.KOSH_REPORTS_DIR || process.env.CLAUDE_PROJECT_DIR) && reportsDir(process.env, cwd);
  if (project && ranIn(project) && (inside(real(path.dirname(project)), cwd) || names(path.dirname(project), command))) return true;
  for (const root of roots) {
    if (ranIn(path.join(root, 'kosh-reports')) && (inside(real(root), cwd) || names(root, command))) return true;
  }
  return [cwd, ...namedPaths(command).map(real)].some((file) => ranIn(path.join(ownerOf(file), 'kosh-reports')));
};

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

const normalize = (call) => {
  if (isAgy(call)) {
    const name = call.toolCall.name;
    const args = parseArgs(call.toolCall.args);
    const roots = Array.isArray(call.workspacePaths) ? call.workspacePaths.filter((p) => typeof p === 'string') : [];
    if (['write_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content'].includes(name)) {
      const file = typeof args.Path === 'string' ? args.Path : args.TargetFile;
      return { kind: 'write', file, cwd: call.cwd, roots };
    }
    if (name === 'run_command') {
      const cwd = typeof args.Cwd === 'string' && args.Cwd ? path.resolve(call.cwd || process.cwd(), args.Cwd) : call.cwd;
      return { kind: 'shell', command: args.CommandLine, cwd, roots };
    }
    return null;
  }
  const args = call?.tool_input ?? {};
  if (['Write', 'Edit', 'MultiEdit'].includes(call?.tool_name)) {
    return { kind: 'write', file: args.file_path, session: call.session_id, cwd: call.cwd, roots: [] };
  }
  if (call?.tool_name === 'Bash') {
    return { kind: 'shell', command: args.command, session: call.session_id, cwd: call.cwd, roots: [] };
  }
  return null;
};

const blocked = (call) => {
  const norm = normalize(call);
  if (!norm) return false;
  if (norm.kind === 'write') return typeof norm.file === 'string' && (IN_REPORTS.test(norm.file) || namesSession(norm.file, norm.session));
  if (typeof norm.command !== 'string') return false;
  if (IN_REPORTS.test(norm.command) || namesSession(norm.command, norm.session)) return true;
  return IN_KOSH.some((pattern) => pattern.test(norm.command)) && reaches(real(norm.cwd || process.cwd()), norm.command, norm.roots);
};

let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  let call;
  try { call = JSON.parse(input); } catch { return; }
  if (!blocked(call)) return;
  if (isAgy(call)) {
    process.stdout.write(`${JSON.stringify({ decision: 'deny', reason: MESSAGE })}\n`);
    return;
  }
  process.stderr.write(`${MESSAGE}\n`);
  process.exitCode = 2;
});
