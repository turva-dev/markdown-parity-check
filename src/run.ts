// Orchestration: takes resolved inputs (already fetched or read), runs extraction and comparison, and
// builds the report object. No argument parsing and no I/O here.

import { AlignmentLimitError, type AlignmentLimits } from './align.js';
import { compare, type Coverage } from './compare.js';
import { extractHtml, HtmlExtractError, MAX_NESTING_DEPTH } from './html.js';
import { extractMarkdown, MarkdownExtractError } from './markdown.js';
import type { Extraction, Finding } from './model.js';
import { LinkTargetError } from './normalize.js';
import { redactFindings, shownAddress } from './report.js';
import { TOOL_VERSION } from './version.js';

export interface SourceMeta {
  kind: 'url' | 'file';
  /** Masked final URL (query values hidden, fragment dropped). */
  url?: string;
  requestedUrl?: string;
  file?: string;
  status?: number;
  contentType?: string | null;
  accept?: string;
  redirects?: number;
  bytes: number;
  /** Masked base URL used for link resolution, when known. */
  baseUrl?: string | null;
}

export interface SourceInput {
  meta: SourceMeta;
  body: string;
  /** Unmasked base URL for link resolution; never written to the report. */
  base: string | null;
  /** The base can hold text that the masking hides, after a redirect whose Location hides user information or from a typed
   * address that is shown in another form than the parsed one, so links resolved against it are shown as written
   * (fetchUrl sets shownFinalUrl then). */
  baseMasked?: boolean;
}

export interface RunOptions {
  htmlProfile?: 'generic' | 'starlight';
  selector?: string;
  /** Markdown front matter handling; 'keep' by default (nothing removed). */
  frontMatter?: 'keep' | 'strip';
  strict: boolean;
  mode: 'url' | 'offline';
  /** Lower alignment limits for a host with a smaller CPU or memory budget. Omitted: the CLI defaults
   * (DEFAULT_LIMITS). The limits never change a finding; they only decide when the run stops with an
   * error instead of completing. */
  limits?: Partial<RunLimits>;
}

/** Every resource limit of a run: the alignment limits plus the nesting depth both extractors accept. */
export type RunLimits = AlignmentLimits & { maxNestingDepth: number };

export { MAX_NESTING_DEPTH };

/** Parser stack exhaustion on hostile nesting is reported as a comparison error, never as a crash. */
function extractionError(side: 'HTML' | 'Markdown', err: unknown): RunError | null {
  if (err instanceof HtmlExtractError) return new RunError(err.message, err.value);
  if (err instanceof MarkdownExtractError) return new RunError(err.message);
  if (err instanceof LinkTargetError) return new RunError(err.message);
  if (err instanceof RangeError) return new RunError(`The ${side} could not be parsed within the call stack (${err.message}). It is nested too deeply to compare.`);
  return null;
}

export interface ExtractionMeta {
  strategy: string;
  confidence: 'high' | 'low';
  blockCount: number;
  notes: string[];
}

export interface Report {
  schemaVersion: 1;
  toolVersion: string;
  generatedAt: string;
  mode: 'url' | 'offline';
  sources: { html: SourceMeta; markdown: SourceMeta };
  extraction: { html: ExtractionMeta; markdown: ExtractionMeta } | null;
  summary: {
    result: 'pass' | 'fail' | 'error';
    strict: boolean;
    errors: number;
    warnings: number;
    infos: number;
    coverage: Coverage | null;
    exitCode: 0 | 1 | 2;
    /** Present when the comparison could not be completed reliably. */
    error?: string;
    /** The specific input value error names, capped and reported in its own field rather than only inside
     * the message sentence (V10-P3-01, the same split the hosted validator's diagnostics in src/worker.ts of turva-worker already use). */
    errorValue?: string;
  };
  findings: Finding[];
  limitations: string[];
}

export class RunError extends Error {
  /** Carries HtmlExtractError's own capped, separately-fielded reflected value (V10-P3-01) through to the
   * report, instead of only the sentence that already names it. */
  value?: string;
  constructor(message: string, value?: string) {
    super(message);
    this.name = 'RunError';
    this.value = value;
  }
}

export const LIMITATIONS = [
  'Exit 0 means no rejecting difference was found in the extracted blocks. It does not prove semantic equivalence or factual correctness.',
  'JavaScript is not executed. Content that a page renders client-side is compared as served.',
  'Only the main content is compared. Page chrome (navigation, banners, footers directly under body) is removed from the HTML on purpose.',
  'Findings are quantitative: a missing paragraph is reported as missing, not interpreted.',
];

function meta(e: Extraction): ExtractionMeta {
  return { strategy: e.strategy, confidence: e.confidence, blockCount: e.blocks.length, notes: e.notes };
}

/** A doctype html at a position: any white space between the two words counts (0.2.47). Up to 0.2.46 the test read a
 * window of 32 characters, so a doctype with 20 white space characters or more between the words was not seen. The
 * regular expression is sticky, so each call reads from one position only and takes time in proportion to the white
 * space it meets. */
const DOCTYPE_HTML_AT = /<!doctype\s*html/iy;

/** The end of a comment once its opening and the two abrupt shapes are out of the way: "-->" or "--!>", whichever comes
 * first (0.2.51, F58). Global, so each call reads from the lastIndex it is given. */
const COMMENT_END = /--!?>/g;

/** White space of the HTML tokenizer: tab, line feed, form feed, carriage return and space. */
const isHtmlSpace = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\f' || c === '\r';

/** The end tags that start the document in a browser instead of being ignored before the root (HTML standard, the
 * "before html" and "before head" insertion modes). afterPrologue stops at them (0.2.51, F58). */
const ROOT_END_TAGS = new Set(['head', 'body', 'html', 'br']);

/** The index after the ">" that ends an end tag whose name is already read, or -1 when it is not closed. The attributes
 * of an end tag are tokenized like those of a start tag, so a ">" inside a quoted value does not end it. A "=" that
 * starts an attribute belongs to its name. One pass, no rescan (0.2.51, F58). */
function endOfEndTag(body: string, from: number): number {
  const n = body.length;
  let j = from;
  while (j < n) {
    const c = body[j]!;
    if (c === '>') return j + 1;
    if (isHtmlSpace(c) || c === '/') {
      j++;
      continue;
    }
    j++;
    while (j < n && !isHtmlSpace(body[j]) && body[j] !== '/' && body[j] !== '>' && body[j] !== '=') j++;
    let k = j;
    while (k < n && isHtmlSpace(body[k])) k++;
    if (body[k] !== '=') {
      j = k;
      continue;
    }
    k++;
    while (k < n && isHtmlSpace(body[k])) k++;
    const q = body[k];
    if (q === '"' || q === "'") {
      const close = body.indexOf(q, k + 1);
      if (close < 0) return -1;
      j = close + 1;
    } else {
      j = k;
      while (j < n && !isHtmlSpace(body[j]) && body[j] !== '>') j++;
    }
  }
  return -1;
}

function doctypeHtmlAt(body: string, i: number): boolean {
  DOCTYPE_HTML_AT.lastIndex = i;
  return DOCTYPE_HTML_AT.test(body);
}

/** The body after any comments, processing instructions (an XML declaration among them) and declarations other than
 * a doctype html that come before its first content (MP-19). An unclosed comment or instruction leaves the rest as it is. */
function afterPrologue(body: string): string {
  let i = 0;
  for (;;) {
    while (i < body.length && /\s/.test(body[i]!)) i++;
    let end: number;
    if (body.startsWith('<!--', i)) {
      // A comment ends as the HTML standard says, not at the first "-->" after the opening (0.2.51, F58 of the outside
      // review of 2026-12-05): "<!-->" and "<!--->" end at once, and "--!>" ends a comment like "-->". Looking only for
      // "-->" from i + 4 let a page that starts with one of these shapes swallow its own doctype and html tags.
      if (body[i + 4] === '>') {
        i += 5;
        continue;
      }
      if (body.startsWith('->', i + 4)) {
        i += 6;
        continue;
      }
      COMMENT_END.lastIndex = i + 4;
      const hit = COMMENT_END.exec(body);
      if (hit === null) break;
      i = hit.index + hit[0].length;
    } else if (body.startsWith('<?', i)) {
      end = body.indexOf('>', i + 2);
      if (end < 0) break;
      i = end + 1;
    } else if (body.startsWith('</', i)) {
      // A browser ignores an end tag in front of the root, and "</>" and "</" with no letter after it are a bogus
      // comment that ends at the first ">". An end tag that starts the document (head, body, html, br) is not skipped
      // (0.2.51, F58).
      const next = body.charCodeAt(i + 2);
      if ((next >= 65 && next <= 90) || (next >= 97 && next <= 122)) {
        let j = i + 2;
        while (j < body.length && !isHtmlSpace(body[j]) && body[j] !== '/' && body[j] !== '>') j++;
        if (ROOT_END_TAGS.has(body.slice(i + 2, j).toLowerCase())) break;
        end = endOfEndTag(body, j);
        if (end < 0) break;
        i = end;
      } else {
        end = body.indexOf('>', i + 2);
        if (end < 0) break;
        i = end + 1;
      }
    } else if (body.startsWith('<!', i) && !doctypeHtmlAt(body, i)) {
      end = body.indexOf('>', i + 2);
      if (end < 0) break;
      i = end + 1;
    } else {
      break;
    }
  }
  return body.slice(i);
}

/** Findings about how the Markdown was delivered, produced by the URL mode before extraction. The value of each is on
 * the Markdown side, so it is in after (0.2.73): before is the HTML side in every finding. */
export function deliveryFindings(md: SourceMeta, body: string): Finding[] {
  const out: Finding[] = [];
  if (md.kind !== 'url') return out;
  const ct = (md.contentType ?? '').toLowerCase();
  const type = ct.split(';')[0]!.trim();
  // "<html/lang=en>" is an html start tag too: the tag name ends at white space, "/" or ">" (0.2.51, F58).
  const looksHtml = /^\s*(?:<!doctype\s*html|<html[\s/>])/i.test(afterPrologue(body));
  if (md.status !== undefined && md.status >= 400) {
    out.push({ code: 'DELIVERY_HTTP_ERROR', severity: 'error', direction: 'markdown_only', message: `The Markdown request returned HTTP ${md.status}. The error page is not treated as content.`, after: String(md.status) });
    return out;
  }
  if (type === 'text/html' || type === 'application/xhtml+xml' || looksHtml) {
    out.push({ code: 'DELIVERY_MARKDOWN_IS_HTML', severity: 'error', direction: 'markdown_only', message: `The request with Accept: text/markdown returned HTML (Content-Type ${md.contentType ?? 'missing'}). The site does not deliver a Markdown representation at this address.`, after: md.contentType ?? '' });
    return out;
  }
  if (type === 'text/markdown' || type === 'text/x-markdown') return out;
  if (type === 'text/plain') {
    out.push({ code: 'DELIVERY_CONTENT_TYPE_PLAIN', severity: 'warning', direction: 'markdown_only', message: 'The Markdown response is labelled text/plain rather than text/markdown.', after: md.contentType ?? '' });
    return out;
  }
  out.push({ code: 'DELIVERY_UNEXPECTED_CONTENT_TYPE', severity: 'error', direction: 'markdown_only', message: `The Markdown response has an unexpected Content-Type (${md.contentType ?? 'missing'}).`, after: md.contentType ?? '' });
  return out;
}

function count(findings: Finding[]) {
  let errors = 0;
  let warnings = 0;
  let infos = 0;
  for (const f of findings) {
    if (f.severity === 'error') errors++;
    else if (f.severity === 'warning') warnings++;
    else infos++;
  }
  return { errors, warnings, infos };
}

function baseReport(options: RunOptions, html: SourceMeta, markdown: SourceMeta): Report {
  return {
    schemaVersion: 1,
    toolVersion: TOOL_VERSION,
    generatedAt: new Date().toISOString(),
    mode: options.mode,
    sources: { html, markdown },
    extraction: null,
    summary: { result: 'error', strict: options.strict, errors: 0, warnings: 0, infos: 0, coverage: null, exitCode: 2 },
    findings: [],
    limitations: LIMITATIONS,
  };
}

export function run(html: SourceInput, markdown: SourceInput, options: RunOptions): Report {
  const report = baseReport(options, html.meta, markdown.meta);

  const delivery = deliveryFindings(markdown.meta, markdown.body);
  if (delivery.some((f) => f.severity === 'error')) {
    report.findings = redactFindings(delivery);
    const c = count(delivery);
    report.summary = { ...report.summary, ...c, result: 'fail', exitCode: 1 };
    return report;
  }

  const maxDepth = options.limits?.maxNestingDepth ?? MAX_NESTING_DEPTH;
  if (typeof maxDepth !== 'number' || Number.isNaN(maxDepth) || maxDepth <= 0) throw new TypeError(`Limit maxNestingDepth must be a positive number (got ${String(maxDepth)}).`);
  const shownBase = (m: SourceMeta): string | undefined => {
    const address = m.url ?? m.baseUrl;
    return address ? shownAddress(address) : undefined;
  };
  let h: Extraction;
  try {
    h = extractHtml(html.body, { profile: options.htmlProfile, selector: options.selector, baseUrl: html.base, baseMasked: html.baseMasked ?? false, shownBase: shownBase(html.meta), maxDepth });
  } catch (err) {
    throw extractionError('HTML', err) ?? err;
  }
  let m: Extraction;
  try {
    m = extractMarkdown(markdown.body, { baseUrl: markdown.base, baseMasked: markdown.baseMasked ?? false, shownBase: shownBase(markdown.meta), frontMatter: options.frontMatter ?? 'keep', maxDepth });
  } catch (err) {
    throw extractionError('Markdown', err) ?? err;
  }
  report.extraction = { html: meta(h), markdown: meta(m) };
  if (h.blocks.length === 0) throw new RunError(`HTML main content is empty (strategy ${h.strategy}). There is nothing to compare.`);
  if (m.blocks.length === 0) throw new RunError('Markdown content is empty. There is nothing to compare.');
  checkLinkTargetTotal(h, 'HTML');
  checkLinkTargetTotal(m, 'Markdown');

  let result: ReturnType<typeof compare>;
  try {
    result = compare(h, m, { bothBases: html.base !== null && markdown.base !== null, limits: options.limits });
  } catch (err) {
    if (err instanceof AlignmentLimitError) throw new RunError(err.message);
    throw err;
  }
  const findings = [...delivery, ...result.findings];
  const c = count(findings);
  const failing = c.errors > 0 || (options.strict && c.warnings > 0);
  report.findings = redactFindings(findings);
  report.summary = { result: failing ? 'fail' : 'pass', strict: options.strict, ...c, coverage: result.coverage, exitCode: failing ? 1 : 0 };
  return report;
}

/** Upper bound on the link target characters of one document, every link counted. The comparison keeps the targets of
 * each block together, so a short Markdown that references one long target thousands of times, over many blocks, ran
 * the command line out of memory and stopped it with no report (0.2.50, F7 and F12 of the outside review of
 * 2026-12-05: 152 563 bytes of Markdown, one target referenced 2 000 times in each of 16 paragraphs, ended the process
 * with a heap out-of-memory error, exit code 134). 64 Mi characters are 128 MiB as UTF-16. */
export const MAX_LINK_TARGET_TOTAL = 64 * 1024 * 1024;

function checkLinkTargetTotal(e: Extraction, side: string): void {
  let total = 0;
  for (const b of e.blocks) {
    for (const l of b.links) {
      total += (l.resolved ?? l.rawHref).length + l.text.length;
      if (total > MAX_LINK_TARGET_TOTAL) throw new RunError(`Comparison limit exceeded: the link targets and link texts of the ${side} are longer than ${MAX_LINK_TARGET_TOTAL} characters together.`);
    }
  }
}

export function errorReport(options: RunOptions, html: SourceMeta | null, markdown: SourceMeta | null, message: string, value?: string): Report {
  const empty: SourceMeta = { kind: options.mode === 'url' ? 'url' : 'file', bytes: 0 };
  const r = baseReport(options, html ?? empty, markdown ?? empty);
  r.summary.error = message;
  if (value !== undefined) r.summary.errorValue = value;
  return r;
}
