#!/usr/bin/env node
// Command-line entry point. Exit codes: 0 no rejecting finding, 1 rejecting findings, 2 input, fetch,
// parse or report error that prevented a reliable comparison.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { fetchUrl, FetchError, validateUrl, type FetchOptions, type FetchResult } from './fetch.js';
import { renderJson, renderText } from './report.js';
import { runWithDeadline } from './deadline.js';
import { errorReport, RunError, type Report, type RunOptions, type SourceInput } from './run.js';
import { maskEnteredValue, maskUrl, redactText, shownForEntry, stripControlChars } from './normalize.js';
import { TOOL_NAME, TOOL_VERSION } from './version.js';

export const HELP = `${TOOL_NAME} ${TOOL_VERSION}
Compares the main content of a web page's HTML and Markdown representations and reports concrete
missing, added and changed blocks.

Usage:
  ${TOOL_NAME} --url <https://example.com/page> [--markdown-url <url>] [options]
  ${TOOL_NAME} --html-file <page.html> --markdown-file <page.md> [--base-url <url>] [options]

Modes:
  --url <url>             Fetch <url> twice: with Accept: text/html and with Accept: text/markdown.
  --markdown-url <url>    Fetch the Markdown from this explicit address instead (requires --url).
  --html-file <path>      Offline: local HTML file (requires --markdown-file).
  --markdown-file <path>  Offline: local Markdown file (requires --html-file).
  --base-url <url>        Offline: base for resolving relative links on both sides.

Options:
  --html-profile generic|starlight
                          HTML extraction rules (default: generic). Starlight includes inactive tab panels.
  --selector <css>        CSS selector for the HTML main content (default: main, article, [role=main], then body).
  --front-matter keep|strip
                          Markdown front matter. keep (default) removes nothing and warns when the document
                          starts with a YAML-looking fenced block. strip removes that leading block.
  --format text|json      Report format (default: text).
  --output <path>         Write the report to a file instead of stdout. Refuses to overwrite an input file.
  --timeout-ms <n>        Timeout in milliseconds for each fetch and for the parse-and-compare step
                          (default: 15000). When it runs out the exit code is 2.
  --max-bytes <n>         Cap on decoded response bytes per fetch (default: 5242880).
  --strict                Treat warnings as rejecting findings too.
  --help, -h              Show this help.
  --version, -V           Show the version.

Exit codes:
  0  comparison completed, no rejecting finding
  1  comparison completed, rejecting content or delivery differences found
  2  input, fetch, parse or report error prevented a reliable comparison

Only http(s) URLs to public addresses are fetched. Loopback, private, link-local and other non-public
addresses are refused, also behind DNS and redirects. No JavaScript is executed. Exit 0 does not prove
semantic equivalence.
`;

export class CliError extends Error {}

/**
 * Whether the raw argv asks for JSON output, read directly because an argument error can be
 * thrown before parseCliArgs has produced a validated CliArgs (M-01, outside audit 2026-09-26).
 * Accepts both --format json and --format=json; the last occurrence wins, matching parseArgs.
 */
function rawWantsJson(argv: string[]): boolean {
  let wants = false;
  for (const { flag, value } of rawFlags(argv)) {
    if (flag === '--format') wants = value === 'json';
    else if (flag.startsWith('--format=')) wants = flag.slice('--format='.length) === 'json';
  }
  return wants;
}

// The options that take a value. A token that follows one of them without an equals sign is its value, whatever it
// looks like, so the raw scans below must not read it as a flag: in "--format json --selector --format" the last
// --format is the value of --selector, and the run still asked for JSON (0.2.45, R22.2 of the 2026-12-01 review).
const RAW_VALUE_OPTIONS = new Set(['--html-profile', '--url', '--markdown-url', '--html-file', '--markdown-file', '--base-url', '--selector', '--front-matter', '--format', '--output', '--timeout-ms', '--max-bytes']);

/** The tokens of a raw argv that stand as flags, in order and up to a bare "--"; the value of a value option is
 * returned with it and not as a flag of its own. */
function rawFlags(argv: string[]): Array<{ flag: string; value: string | undefined }> {
  const out: Array<{ flag: string; value: string | undefined }> = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === undefined || a === '--') break;
    if (RAW_VALUE_OPTIONS.has(a)) {
      out.push({ flag: a, value: argv[i + 1] });
      i++;
    } else out.push({ flag: a, value: undefined });
  }
  return out;
}

/**
 * What the invocation asked for, read from the raw argv for the same reason as rawWantsJson: an argument error is
 * thrown before parseCliArgs has produced a validated CliArgs. URL mode is the presence of --url, as in the normal
 * path (`args.url !== undefined`), and strict is the presence of --strict. Both are read until a bare `--`, after
 * which every token is a positional argument. An invocation that gives neither stays offline and not strict, which
 * is the only answer the arguments leave open (for example --markdown-url without --url).
 */
function rawInvocation(argv: string[]): { mode: 'url' | 'offline'; strict: boolean } {
  let mode: 'url' | 'offline' = 'offline';
  let strict = false;
  for (const { flag: a } of rawFlags(argv)) {
    if (a === '--url' || a.startsWith('--url=')) mode = 'url';
    else if (a === '--strict') strict = true;
  }
  return { mode, strict };
}

export interface CliArgs {
  htmlProfile: 'generic' | 'starlight';
  url?: string;
  markdownUrl?: string;
  htmlFile?: string;
  markdownFile?: string;
  baseUrl?: string;
  selector?: string;
  frontMatter: 'keep' | 'strip';
  format: 'text' | 'json';
  output?: string;
  timeoutMs: number;
  maxBytes: number;
  strict: boolean;
  help: boolean;
  version: boolean;
}

// The largest delay Node's own timer accepts (2^31 - 1 ms, about 24.8 days). A larger value is not
// rejected by Node: it becomes a roughly 1 ms timeout instead, with a TimeoutOverflowWarning, so an
// error built from the value the caller gave would misreport what is actually going to happen
// (P-N4, found by an outside review 2026-09-28).
const MAX_TIMEOUT_MS = 2147483647;

/** A rejected option value as it may be echoed in an error. maskUrl handles anything the URL parser reads with a
 * host. When the value holds an '@' and the parser finds no host (user:secret@example.com parses as an opaque URL,
 * and some shapes do not parse at all), everything up to the last '@' is shown as ***, whatever slashes, question
 * marks or hashes come before it, as the hosted maskLocation does. What follows the last '@' has its query values
 * masked and its fragment dropped. */
function maskOption(value: string): string {
  return oneLineText(maskOptionRaw(value));
}

/** A line feed or a carriage return of an argument, written as \n or \r, so an error stays one line on stderr. */
function oneLineText(value: string): string {
  return value.replace(/[\r\n]/g, (c) => (c === '\n' ? '\\n' : '\\r'));
}

function maskOptionRaw(value: string): string {
  // The rules moved to normalize.ts in 0.2.67 (K6), where the hosted check reads them too.
  return maskEnteredValue(value, 'address');
}

/** A value from the command line, as an error may repeat it. A path is shown as it is. Anything that holds an '@', a
 * question mark, a number sign or "://" goes through maskOption in one piece: the run-based masking of redactText cuts a
 * value at a raw space, and the part after it, such as the end of a password, reached the output unmasked
 * (0.2.39, found by an outside review 2026-11-14). */
function echoValue(value: string): string {
  return /[@?#]|:\/\//.test(value) ? maskOption(value) : oneLineText(value);
}

/** A file name from the command line, as an error or the success line may repeat it. The name is shown as it was written, so
 * a name such as "q#a.txt" is never cut to "q", which names another file (D2 of the check of 2026-12-16). Only a name that
 * holds an '@', "://" or a '?' or '#' followed by an equals sign can hold a credential, and that one is masked as an
 * address is, with a marker after it, because the masked text is no longer the name of the file. */
function echoPath(value: string): string {
  if (/@|:\/\/|[?#][\s\S]*=/.test(value)) return `${maskOption(value)} [name masked]`;
  // Control characters go first: a name is shown as written otherwise, and the stderr line must not replay an escape
  // sequence or a bidi control at the terminal (0.2.69, M1). '#', '?', '/' and names such as q#a.txt stay as they are.
  const shown = oneLineText(stripControlChars(value));
  echoedPaths.add(shown);
  return shown;
}

/** The file names that echoPath showed unmasked. Every stderr line still goes through redactText, which reads a word that
 * starts with a slash as a link target and cut "/home/x/q#a.txt" to "/home/x/q" on Linux, so the D2 fix held only for a
 * Windows path (CI of 0.2.67 on ubuntu-latest). Such a name holds no "@", no "://" and no '?' or '#' followed by an equals
 * sign, so redactStderr keeps it out of that pass and puts it back afterwards. */
const echoedPaths = new Set<string>();

/** redactText for a stderr line, with the file names that echoPath showed unmasked kept as they were written. A name is
 * kept only where it stands as the name of a message: after the start of the text, a space or an opening parenthesis,
 * and before the end, a space, a colon followed by a space, or a closing parenthesis. Inside a longer word, as in
 * "?token=secret" after a name "?token", it is not kept, so redactText still reads that word whole (independent check
 * of the fix, F1). */
function redactStderr(text: string): string {
  const kept: string[] = [];
  let guarded = text;
  for (const shown of [...echoedPaths].sort((a, b) => b.length - a.length)) {
    if (shown === '' || !guarded.includes(shown)) continue;
    const escaped = shown.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const at = new RegExp(`(^|\\s|\\()${escaped}(?=$|\\s|: |\\))`, 'g');
    const token = `MPCECHOEDPATH${kept.length}X`;
    const next = guarded.replace(at, (_m, lead: string) => lead + token);
    if (next === guarded) continue;
    guarded = next;
    kept.push(shown);
  }
  let out = redactText(guarded);
  kept.forEach((shown, i) => {
    out = out.split(`MPCECHOEDPATH${i}X`).join(shown);
  });
  return out;
}

/** What the system says of a failed file operation, without the path it quotes: the path is the argument, echoed on its
 * own through echoValue, and the system's copy of it is the resolved form that no masking recognises. */
function errnoText(err: unknown): string {
  const message = (err as Error).message;
  const quote = message.indexOf("'");
  return (quote < 0 ? message : message.slice(0, quote)).trim();
}

/** The message of an argument error. A positional argument is echoed by Node's own message, so it is masked here. */
function argumentError(err: Error & { code?: string }): string {
  if (err.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') {
    const m = /^Unexpected argument '([\s\S]*)'\. This command does not take positional arguments/.exec(err.message);
    return m ? `Unexpected argument '${echoValue(m[1]!)}'. This command does not take positional arguments` : 'Unexpected argument. Its value is not shown.';
  }
  if (err.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
    // The name of an unknown option is the argument as it was typed, so it is masked like a value.
    const m = /^Unknown option '([\s\S]*)'$/.exec(err.message);
    return m ? `Unknown option '${echoValue(m[1]!)}'` : 'Unknown option. Its name is not shown.';
  }
  return err.message;
}

/** Text for stderr: every line break but the one that ends the text is written as \n or \r, so an argument that an
 * error repeats cannot add a line, whichever option or error repeats it. */
function oneLineStderr(text: string): string {
  const end = text.endsWith('\n') ? text.length - 1 : text.length;
  return oneLineText(text.slice(0, end)) + text.slice(end);
}

function positiveInt(name: string, raw: string | undefined, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  if (raw === undefined) return fallback;
  // maskOption masks the whole value in one piece before it reaches a CliError message, unlike the generic
  // report redactor further down the pipeline (redactText), whose run-based URL detection splits at a raw
  // space inside the value and lets a fragment such as a password through unmasked (P-N3, found by an
  // outside review 2026-09-28); a CLI argument is attacker input the moment it is echoed back in an error,
  // whatever option it was given for.
  const shown = () => maskOption(raw);
  if (!/^\d+$/.test(raw)) throw new CliError(`${name} must be a positive integer (got "${shown()}").`);
  const n = Number(raw);
  // A long enough run of digits overflows the IEEE 754 double to Infinity, which the old "> 0" check let
  // through unrejected; Number.isFinite closes that, and max rejects a value this option cannot actually
  // honor before it reaches the code that would silently reinterpret it (P-N4).
  if (!Number.isFinite(n) || n <= 0 || n > max) throw new CliError(`${name} must be a positive integer, at most ${max} (got "${shown()}").`);
  return n;
}

export function parseCliArgs(argv: string[]): CliArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        'html-profile': { type: 'string', default: 'generic' },
        url: { type: 'string' },
        'markdown-url': { type: 'string' },
        'html-file': { type: 'string' },
        'markdown-file': { type: 'string' },
        'base-url': { type: 'string' },
        selector: { type: 'string' },
        'front-matter': { type: 'string', default: 'keep' },
        format: { type: 'string', default: 'text' },
        output: { type: 'string' },
        'timeout-ms': { type: 'string' },
        'max-bytes': { type: 'string' },
        strict: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'V', default: false },
      },
    });
  } catch (err) {
    throw new CliError(argumentError(err as Error & { code?: string }));
  }
  const v = parsed.values;
  const htmlProfile = v['html-profile'];
  if (htmlProfile !== 'generic' && htmlProfile !== 'starlight') throw new CliError('--html-profile must be generic or starlight.');
  // A rejected option value is echoed back in the error, so it is masked like the numeric and base-URL values above:
  // a raw space splits the later report redactor's URL detection and let a password through (P01, found by an
  // outside review 2026-10-02).
  const format = v.format;
  if (format !== 'text' && format !== 'json') throw new CliError(`--format must be text or json (got "${maskOption(format)}").`);
  const frontMatter = v['front-matter'];
  if (frontMatter !== 'keep' && frontMatter !== 'strip') throw new CliError(`--front-matter must be keep or strip (got "${maskOption(frontMatter)}").`);
  const args: CliArgs = {
    htmlProfile,
    url: v.url,
    markdownUrl: v['markdown-url'],
    htmlFile: v['html-file'],
    markdownFile: v['markdown-file'],
    baseUrl: v['base-url'],
    selector: v.selector,
    frontMatter,
    format,
    output: v.output,
    timeoutMs: positiveInt('--timeout-ms', v['timeout-ms'], 15000, MAX_TIMEOUT_MS),
    maxBytes: positiveInt('--max-bytes', v['max-bytes'], 5 * 1024 * 1024),
    strict: v.strict ?? false,
    help: v.help ?? false,
    version: v.version ?? false,
  };
  if (args.help || args.version) return args;

  const urlMode = args.url !== undefined || args.markdownUrl !== undefined;
  const fileMode = args.htmlFile !== undefined || args.markdownFile !== undefined;
  if (urlMode && fileMode) throw new CliError('Choose one mode: --url (with optional --markdown-url) or --html-file with --markdown-file.');
  if (!urlMode && !fileMode) throw new CliError('Missing input. Give --url <url>, or --html-file <path> with --markdown-file <path>. See --help.');
  if (urlMode) {
    if (args.url === undefined) throw new CliError('--markdown-url requires --url.');
    if (args.baseUrl !== undefined) throw new CliError('--base-url applies to the offline mode only. In URL mode links resolve against the fetched URLs.');
    validateUrl(args.url);
    if (args.markdownUrl !== undefined) validateUrl(args.markdownUrl);
  } else {
    if (args.htmlFile === undefined || args.markdownFile === undefined) throw new CliError('Offline mode needs both --html-file and --markdown-file.');
    if (args.baseUrl !== undefined) {
      try {
        const u = new URL(args.baseUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('not http(s)');
      } catch {
        // args.baseUrl is embedded directly, so it must be masked here rather than left to the generic
        // redactText pass over stderr/JSON: a raw space breaks that pass's run-based URL detection into
        // fragments too small to recognize as one URL, leaving user information such as a password visible
        // (0.2.16, found by an outside review 2026-09-28). maskOption handles the whole value correctly regardless.
        throw new CliError(`--base-url must be an absolute http(s) URL (got "${maskOption(args.baseUrl)}").`);
      }
    }
  }
  if (args.selector !== undefined && args.selector.trim() === '') throw new CliError('--selector must not be empty.');
  if (args.output !== undefined) {
    const out = path.resolve(args.output);
    for (const input of [args.htmlFile, args.markdownFile]) {
      if (input !== undefined && (samePath(out, path.resolve(input)) || sameFile(out, path.resolve(input)))) throw new CliError(`--output must not point at an input file (${echoPath(args.output)}).`);
    }
  }
  return args;
}

/**
 * Whether the module file is the entry point Node was started with. process.argv[1] is the path as it was typed,
 * made absolute and nothing more, so `node dist/src/cli` gives a path without the .js extension that the module file
 * has, and up to 0.2.38 the two did not compare equal: the command ran no code and exited 0 without a word. The path
 * is compared as it is and with .js added, each followed through realpath where the file exists (a link such as
 * node_modules/.bin/markdown-parity-check names the file it points at), and without regard to case where the file
 * system is case-insensitive. The path functions can be passed in, so the check is tested on POSIX and Windows paths
 * on any system.
 */
export function isEntryPoint(
  argv1: string | undefined,
  moduleFile: string,
  deps: { resolve?: (p: string) => string; realpath?: (p: string) => string; caseInsensitive?: boolean } = {},
): boolean {
  if (argv1 === undefined || argv1 === '') return false;
  const resolve = deps.resolve ?? ((p: string) => path.resolve(p));
  const realpath = deps.realpath ?? ((p: string) => fs.realpathSync.native(p));
  const fold = deps.caseInsensitive ?? process.platform === 'win32';
  const norm = (p: string): string => {
    let real = p;
    try {
      real = realpath(p);
    } catch {
      // The file does not exist under this name, as for a path typed without its extension: compare the name as it is.
    }
    return fold ? real.toLowerCase() : real;
  };
  const target = norm(moduleFile);
  const typed = resolve(argv1);
  return norm(typed) === target || norm(`${typed}.js`) === target;
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return p;
    }
  };
  const x = norm(a);
  const y = norm(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/**
 * Whether two existing paths name the same file, by device and file number. A hard link is a second name for the
 * same file and passes samePath, so up to 0.2.11 --output through a hard link overwrote the input with the report
 * (found by an outside review 2026-09-26). On Windows the file number is the NTFS file index; a file system that
 * reports 0 gives no answer, and samePath and the write through a temporary file below still apply.
 */
function sameFile(a: string, b: string): boolean {
  try {
    const x = fs.statSync(a, { bigint: true });
    const y = fs.statSync(b, { bigint: true });
    return x.ino !== BigInt(0) && x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

function readFileInput(file: string, base: string | null): SourceInput {
  let body: string;
  // Only a regular file is read (0.2.50, F14 of the outside review of 2026-12-05): a named pipe or a device blocked the
  // read on the main thread, before the deadline of --timeout-ms started, so the run never ended.
  let regular: boolean;
  try {
    regular = fs.statSync(file).isFile();
  } catch (err) {
    throw new CliError(`Cannot read ${echoPath(file)}: ${errnoText(err)}`);
  }
  if (!regular) throw new CliError(`Cannot read ${echoPath(file)}: not a regular file`);
  // The check above and the read were two calls on the path, so the path could be swapped for a named pipe between them
  // and the read blocked past --timeout-ms (0.2.71, Strix deep run 2026-12-21). The file is now opened once, without
  // waiting for a writer where the platform has O_NONBLOCK, and the opened descriptor is checked again and read.
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  } catch (err) {
    throw new CliError(`Cannot read ${echoPath(file)}: ${errnoText(err)}`);
  }
  try {
    let opened: boolean;
    try {
      opened = fs.fstatSync(fd).isFile();
    } catch (err) {
      throw new CliError(`Cannot read ${echoPath(file)}: ${errnoText(err)}`);
    }
    if (!opened) throw new CliError(`Cannot read ${echoPath(file)}: not a regular file`);
    try {
      body = fs.readFileSync(fd, 'utf8');
    } catch (err) {
      throw new CliError(`Cannot read ${echoPath(file)}: ${errnoText(err)}`);
    }
  } finally {
    fs.closeSync(fd);
  }
  if (body.charCodeAt(0) === 0xfeff) body = body.slice(1);
  // movedUserinfoMask first: maskUrl showed https://CORP\erik:secret@host/dir/ as https://corp/erik:secret@host/dir/ (n6).
  // maskOptionRaw, as for an argument error (0.2.50, F13): a --base-url that holds a space and a second address showed
  // its password in the source fields.
  // baseMasked when the base is not named by its parsed form (0.2.75): a relative link resolved against it is then shown
  // as written, as for a --url. parseCliArgs has parsed the base, so new URL does not throw here.
  const baseMasked = base !== null && shownForEntry(base, new URL(base).href) !== null;
  return { meta: { kind: 'file', file, bytes: Buffer.byteLength(body, 'utf8'), baseUrl: base ? maskOptionRaw(base) : null }, body, base, ...(baseMasked ? { baseMasked } : {}) };
}

export type FetchFn = (url: string, options: FetchOptions) => Promise<FetchResult>;

async function fetchInput(url: string, accept: string, args: CliArgs, fetchFn: FetchFn): Promise<SourceInput> {
  const res = await fetchFn(url, { accept, timeoutMs: args.timeoutMs, maxBytes: args.maxBytes });
  // shownFinalUrl stands in for the final address when that address can hold text the masking hides (fetchUrl). The
  // requested address is a typed value and is masked as every other one (0.2.75).
  const shownFinal = res.shownFinalUrl ?? maskUrl(res.finalUrl);
  return {
    meta: { kind: 'url', url: shownFinal, requestedUrl: maskEnteredValue(url), status: res.status, contentType: res.contentType, accept, redirects: res.redirects, bytes: res.bytes, baseUrl: shownFinal },
    body: res.body,
    base: res.finalUrl,
    ...(res.shownFinalUrl !== undefined ? { baseMasked: true } : {}),
  };
}

// CI runners read a command from their job log even when it starts in the middle of a line: Azure Pipelines acts on
// "##vso[" and GitHub Actions on "##[". The output quotes text from the compared pages, their response headers and the
// arguments, so the command line breaks the two sequences in everything it prints or writes from them (0.3.4). Text shows
// a space between the two number signs. JSON writes the second one as the escape \u0023, so the parsed value is
// unchanged. renderText and renderJson of the library are not touched.
const RUNNER_COMMAND = /(?<=#)#(?=(?:vso)?\[)/g;

function printable(text: string): string {
  return text.replace(RUNNER_COMMAND, ' #');
}

/** The report as the command line prints it or writes it to the file of --output. */
function reportOutput(report: Report, format: CliArgs['format']): string {
  return format === 'json' ? renderJson(report).replace(RUNNER_COMMAND, '\\u0023') : printable(renderText(report));
}

export interface CliIo {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
}

function emit(report: Report, args: CliArgs, io: CliIo): void {
  const text = reportOutput(report, args.format);
  if (args.output === undefined) {
    io.stdout(text);
    return;
  }
  // The report goes to a new file next to the target, which then replaces the target by name. Writing into the
  // target would truncate whatever file it names, also an input reached through a link (0.2.12).
  const target = path.resolve(args.output);
  // The temporary name is random, so nobody can place a file under it beforehand (0.2.47; up to 0.2.46 it was made
  // of the process id and the clock). The file is opened with the exclusive flag, and the error path removes the
  // temporary file only when this call created it: a file that was already there is never deleted.
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomBytes(8).toString('hex')}.tmp`);
  let created = false;
  // The new file gets no wider permissions than the file it replaces (0.2.50, F2 of the outside review of 2026-12-05):
  // a target made 0600 became 0666 less the umask, readable by others, once the report replaced it. A new target gets
  // the default.
  let mode = 0o666;
  try {
    mode = fs.statSync(target).mode & 0o777;
  } catch {
    // No file there yet.
  }
  try {
    const fd = fs.openSync(temp, 'wx', mode);
    created = true;
    try {
      fs.writeFileSync(fd, text, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, target);
  } catch (err) {
    if (created) {
      try {
        fs.rmSync(temp, { force: true });
      } catch {
        // Nothing more to do: the error below names the target.
      }
    }
    throw new CliError(`Cannot write report to ${echoPath(args.output)}: ${errnoText(err)}`);
  }
  // The path is echoed as the error path above echoes it (0.2.67, K5): a name that holds an "@", a question mark or a number
  // sign is masked, and the line a CI log keeps does not repeat a credential-shaped path.
  io.stderr(`Report written to ${echoPath(args.output)} (${report.summary.result.toUpperCase()}, exit ${report.summary.exitCode}).\n`);
}

export interface CliDeps {
  /** Injectable fetch for tests. Production always uses fetchUrl with its default address policy. */
  fetch?: FetchFn;
}

/** Runs the CLI and returns the exit code. Throws nothing; every failure becomes exit 2. */
export async function main(argv: string[], io: CliIo = { stdout: (s) => process.stdout.write(s), stderr: (s) => process.stderr.write(s) }, deps: CliDeps = {}): Promise<0 | 1 | 2> {
  const fetchFn: FetchFn = deps.fetch ?? fetchUrl;
  // Everything written to stderr goes through the same masking as the report. An error can repeat a URL the user
  // gave or a header a server sent, and up to 0.2.11 stderr printed both as they were (found by an outside review
  // 2026-09-26).
  const raw = io;
  // The names that a run echoes belong to that run: a name kept from an earlier call in the same process must not shield
  // a later line (independent check of the fix, F1).
  echoedPaths.clear();
  io = { stdout: raw.stdout, stderr: (s) => raw.stderr(printable(oneLineStderr(redactStderr(s)))) };
  let args: CliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    const message = (err as Error).message;
    // Argument validation fails before args.format is known, so a request for JSON is read from
    // the raw argv instead (M-01). The error report shape and exit code match a runtime failure;
    // stdout carries the report on top of, not instead of, the plain-text stderr line every
    // argument error writes, since --output cannot be trusted without validated args and callers
    // already rely on the stderr line regardless of format (test/review-0212.test.ts, test/secrets.test.ts).
    // The report records the mode and strictness the arguments asked for where they say so (rawInvocation).
    if (rawWantsJson(argv)) {
      const report = errorReport(rawInvocation(argv), null, null, message);
      io.stdout(reportOutput(report, 'json'));
    }
    io.stderr(`Error: ${message}\n`);
    return 2;
  }
  if (args.help) {
    io.stdout(HELP);
    return 0;
  }
  if (args.version) {
    io.stdout(`${TOOL_VERSION}\n`);
    return 0;
  }
  const options: RunOptions = { htmlProfile: args.htmlProfile, selector: args.selector, frontMatter: args.frontMatter, strict: args.strict, mode: args.url !== undefined ? 'url' : 'offline' };
  let html: SourceInput | null = null;
  let markdown: SourceInput | null = null;
  let report: Report;
  try {
    if (args.url !== undefined) {
      html = await fetchInput(args.url, 'text/html', args, fetchFn);
      if (html.meta.status !== undefined && html.meta.status >= 400) {
        throw new CliError(`The HTML request returned HTTP ${html.meta.status}. There is no page to compare.`);
      }
      markdown = await fetchInput(args.markdownUrl ?? args.url, 'text/markdown', args, fetchFn);
    } else {
      const base = args.baseUrl ?? null;
      html = readFileInput(args.htmlFile!, base);
      markdown = readFileInput(args.markdownFile!, base);
    }
    // The deadline also covers parsing and comparison, which a timer on this thread cannot interrupt, so
    // the step runs in a worker thread that is terminated when --timeout-ms has passed (exit 2).
    report = await runWithDeadline(html, markdown, options, args.timeoutMs);
  } catch (err) {
    let message: string;
    let value: string | undefined;
    if (err instanceof FetchError) message = `Fetch failed (${err.kind}) for ${err.url}: ${err.message}`;
    else if (err instanceof CliError) message = err.message;
    else if (err instanceof RunError) {
      message = err.message;
      value = err.value;
    } else {
      // Only the message of an unexpected error is reported, never its stack: frames name local paths and
      // internals, and a message may carry a secret, so it goes through the same redaction as other messages.
      const text = err instanceof Error ? err.message : String(err);
      message = `Unexpected error: ${redactText(text)}`;
    }
    report = errorReport(options, html?.meta ?? null, markdown?.meta ?? null, message, value);
    try {
      emit(report, args, io);
    } catch (e2) {
      // The report itself could not be written (P-N5, found by an outside review 2026-09-28): up to here
      // this fell through to a plain stderr line only, even under --format json, unlike every other error
      // path in this function, which puts a JSON report on stdout too when JSON was asked for.
      const writeMessage = (e2 as Error).message;
      if (args.format === 'json') io.stdout(reportOutput(errorReport(options, html?.meta ?? null, markdown?.meta ?? null, writeMessage), 'json'));
      io.stderr(`Error: ${writeMessage}\n`);
    }
    io.stderr(`Error: ${message}\n`);
    return 2;
  }
  try {
    emit(report, args, io);
  } catch (err) {
    // Same P-N5 fallback as the error path above: a write failure got only a plain stderr line before,
    // even under --format json.
    const writeMessage = (err as Error).message;
    if (args.format === 'json') io.stdout(reportOutput(errorReport(options, html?.meta ?? null, markdown?.meta ?? null, writeMessage), 'json'));
    io.stderr(`Error: ${writeMessage}\n`);
    return 2;
  }
  return report.summary.exitCode;
}

const invokedDirectly = isEntryPoint(process.argv[1], fileURLToPath(import.meta.url));
if (invokedDirectly) {
  // A reader that closes the pipe before the report is written (head -c 0, a pager that quit) makes the write fail with
  // EPIPE. The report could not be delivered, which is a failed run: exit 2, as for every other report that cannot be
  // written (MP-21). Without a listener the error was an unhandled event and the exit code was 1.
  let outputFailed = false;
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    outputFailed = true;
    process.exitCode = 2;
    try {
      process.stderr.write(oneLineStderr(redactText(`Error: Cannot write the report to stdout: ${err.code ?? err.message}\n`)));
    } catch {
      // stderr may be closed as well; the exit code carries the failure.
    }
  });
  // A closed stderr does not change the exit code (0.2.50, F15 of the outside review of 2026-12-05): the write error was
  // an unhandled event, so a run that found no difference or wrote its report exited 1, the code of a difference.
  process.stderr.on('error', () => {
    // The exit code carries the result; a message that cannot be shown is dropped.
  });
  main(process.argv.slice(2)).then((code) => {
    if (!outputFailed) process.exitCode = code;
  });
}
