// Report rendering: human-readable text and JSON. No ANSI colours anywhere.

import type { Finding } from './model.js';
import type { Report, SourceMeta } from './run.js';
import { TOOL_NAME } from './version.js';
import { maskBareUserinfo, maskUrl, movedUserinfoMask, redactText } from './normalize.js';

/** Reporting boundary: every string that leaves the tool goes through redactText. Internal comparison
 * has already happened on the original values. */
export function redactReport(report: Report): Report {
  return mapStrings(withSourceAddressesMasked(report), redactText, MASKED);
}

// The findings arrays that redactFindings has already masked, each with the strings it held then. The masking is not
// idempotent (https://*** reads as https://***/ a second time), so redactReport leaves those strings as they are. Any
// other string was put there afterwards and is masked (0.3.1; up to 0.3.0 the whole array was left as it was, so a finding
// that a caller added to it was shown unmasked).
const MASKED = new WeakMap<object, ReadonlySet<string>>();

function stringsOf(value: unknown): Set<string> {
  const out = new Set<string>();
  mapStrings(value, (s) => {
    out.add(s);
    return s;
  });
  return out;
}

/** An address in the form maskEnteredValue gives a typed value with white space: ***@ and the text after the last "@",
 * with ?*** in place of a query. Masking it a second time read ?*** as a parameter name and wrote ?***=*** (0.2.75). */
const ENTRY_MASK = /^\*\*\*@[^@?#]*(?:\?\*\*\*)?$/;

/** An address of the sources as a report shows it. An address that maskUrl accepts is masked the way the CLI masks it before
 * the report (0.2.47): a query value or a fragment that holds a space was shown from the space on. maskBareUserinfo
 * before maskUrl (0.2.50, F57 of the outside review of 2026-12-05): user:secret@host.example#a=b is a URL with the scheme
 * "user" and an opaque path for maskUrl, which kept the user information, and the masked fragment then hid the shape that
 * the report masking reads as a scheme-less credential. */
export function shownAddress(address: string): string {
  return ENTRY_MASK.test(address) ? address : movedUserinfoMask(address) ?? maskUrl(maskBareUserinfo(address));
}

/** The source addresses (url, requestedUrl and baseUrl of each side) read through movedUserinfoMask first. A library
 * caller passes meta.baseUrl as it is, and redactText showed https://CORP\erik:secret@host/dir/ whole (n6 of the
 * independent rerun of 0.2.41, 2026-11-22). Only fields that are there are touched. */
function withSourceAddressesMasked(report: Report): Report {
  if (!report || typeof report !== 'object' || !report.sources) return report;
  const mask = (s: SourceMeta | undefined): SourceMeta | undefined => {
    if (!s || typeof s !== 'object') return s;
    const out: SourceMeta = { ...s };
    for (const k of ['url', 'requestedUrl', 'baseUrl'] as const) {
      const v = out[k];
      if (typeof v === 'string') out[k] = shownAddress(v);
    }
    return out;
  };
  return { ...report, sources: { ...report.sources, html: mask(report.sources.html)!, markdown: mask(report.sources.markdown)! } };
}

/** The findings with every string masked as the report masks it. run applies it to the findings of the object it
 * returns, which docs/reference.md says are already masked (0.2.50, F4 and F59 of the outside review of 2026-12-05: a footnote
 * identifier and a Content-Type value stood there raw, control characters included). The rendered reports leave
 * them as they are, because masking them a second time changes some shapes: https://*** gains a slash. */
export function redactFindings<T extends object>(findings: T): T {
  const out = mapStrings(findings, redactText);
  MASKED.set(out, stringsOf(out));
  return out;
}

/** Marks findings that redactFindings masked in another thread. The command line runs run in a worker thread, and the
 * copy that comes back through postMessage is a new object that MASKED does not hold, so renderJson and renderText
 * masked it a second time (0.2.50, first independent check of 2026-12-06: an excerpt with "(/" printed "(///"). Only
 * src/deadline.ts calls it, with the findings of a report that run returned in the worker. */
export function adoptMaskedFindings<T extends object>(findings: T): T {
  if (findings && typeof findings === 'object') MASKED.set(findings, stringsOf(findings));
  return findings;
}

/** A copy of the value with fn applied to every string in it, however deep. In an object or array of `done` the strings
 * that it holds there are kept as they are. */
function mapStrings<T>(value: T, fn: (s: string) => string, done?: WeakMap<object, ReadonlySet<string>>): T {
  const walk = (v: unknown, kept: ReadonlySet<string> | undefined): unknown => {
    if (typeof v === 'string') return kept?.has(v) ? v : fn(v);
    if (v && typeof v === 'object') {
      const own = done?.get(v) ?? kept;
      if (Array.isArray(v)) return v.map((x) => walk(x, own));
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = walk(val, own);
      return out;
    }
    return v;
  };
  return walk(value, undefined) as T;
}

/** A value that came from a page or from an argument stays on its own line of the text report. A line feed or a
 * carriage return in a link target, which an attribute can write as &#10; or &#13;, started a line that looked like a
 * finding (0.2.39, found by an outside review 2026-11-14). The break is shown as \n or \r, the way JSON shows it. */
function oneLine(s: string): string {
  return s.replace(/[\r\n]/g, (c) => (c === '\n' ? '\\n' : '\\r'));
}

export function renderJson(input: Report): string {
  return JSON.stringify(redactReport(input), null, 2) + '\n';
}

function fmtInt(n: number): string {
  return n.toLocaleString('en-US');
}

function source(label: string, s: SourceMeta): string {
  if (s.kind === 'url') {
    const parts = [`HTTP ${s.status ?? '?'}`, s.contentType ?? 'no content-type', `Accept: ${s.accept ?? '?'}`, `${s.redirects ?? 0} redirect(s)`, `${fmtInt(s.bytes)} bytes`];
    return `${label} ${s.url ?? '?'} (${parts.join(', ')})`;
  }
  return `${label} ${s.file ?? '?'} (file, ${fmtInt(s.bytes)} bytes${s.baseUrl ? `, base ${s.baseUrl}` : ''})`;
}

function findingLines(i: number, f: Finding): string[] {
  const lines = [`${String(i).padStart(3)}. [${f.severity}] ${f.code}: ${f.message}`];
  if (f.html) {
    const loc = [f.html.line !== undefined ? `line ${f.html.line}` : null, f.html.path ?? null, f.html.blockIndex !== undefined ? `block #${f.html.blockIndex}` : null].filter(Boolean).join(', ');
    lines.push(`       HTML      ${loc}${f.html.excerpt !== undefined ? `  "${f.html.excerpt}"` : ''}`);
  }
  if (f.markdown) {
    const loc = [f.markdown.line !== undefined ? `line ${f.markdown.line}` : null, f.markdown.blockIndex !== undefined ? `block #${f.markdown.blockIndex}` : null].filter(Boolean).join(', ');
    lines.push(`       Markdown  ${loc}${f.markdown.excerpt !== undefined ? `  "${f.markdown.excerpt}"` : ''}`);
  }
  if (f.before !== undefined || f.after !== undefined) {
    lines.push(`       before: ${f.before ?? '(none)'}`);
    lines.push(`       after:  ${f.after ?? '(none)'}`);
  }
  return lines;
}

export function renderText(input: Report): string {
  const report = mapStrings(redactReport(input), oneLine);
  const out: string[] = [];
  const s = report.summary;
  out.push(`${TOOL_NAME} ${report.toolVersion} (${report.mode} mode${s.strict ? ', strict' : ''})`);
  if (s.result === 'error') {
    // errorValue (V10-P3-01) is the specific input value the message names, already capped where it was
    // built; shown as its own labelled part rather than folded back into the sentence.
    out.push(`Result: ERROR. ${s.error ?? 'The comparison could not be completed.'}${s.errorValue !== undefined ? ` (value: "${s.errorValue}")` : ''}`);
  } else {
    out.push(`Result: ${s.result.toUpperCase()} (${s.errors} error(s), ${s.warnings} warning(s), ${s.infos} info)`);
  }
  out.push('');
  out.push(source('HTML:    ', report.sources.html));
  out.push(source('Markdown:', report.sources.markdown));
  if (report.extraction) {
    const e = report.extraction;
    out.push(`Extraction: HTML via ${e.html.strategy} (${e.html.confidence} confidence), ${e.html.blockCount} block(s). Markdown ${e.markdown.blockCount} block(s).`);
    for (const n of [...e.html.notes, ...e.markdown.notes]) out.push(`  note: ${n}`);
  }
  if (s.coverage) {
    const c = s.coverage;
    out.push(`Coverage: ${c.htmlMatched}/${c.htmlBlocks} HTML block(s) aligned (${(c.htmlRatio * 100).toFixed(0)} %), ${c.markdownMatched}/${c.markdownBlocks} Markdown block(s) aligned (${(c.markdownRatio * 100).toFixed(0)} %).`);
  }
  out.push('');
  if (report.findings.length === 0) {
    out.push(s.result === 'error' ? 'No findings (comparison not completed).' : 'No findings.');
  } else {
    out.push(`Findings (${report.findings.length}):`);
    report.findings.forEach((f, i) => out.push(...findingLines(i + 1, f)));
  }
  out.push('');
  out.push('Limitations:');
  for (const l of report.limitations) out.push(`  - ${l}`);
  return out.join('\n') + '\n';
}
