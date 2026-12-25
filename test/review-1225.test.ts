// Regression tests for release 0.2.73, two rules that 0.2.72 broke.
//
// 1. A sentence of a report, a note or an error ends in a full stop where 0.2.72 joined two sentences with a semicolon.
//    The first tests read the sentences a run prints and the help. The last one reads the sources for the rest, because a
//    few messages need an input that the tool now reads another way first.
// 2. A delivery finding describes the Markdown response, so its value is in `after`, as the value of every other
//    finding on the Markdown side is. 0.2.72 had it in `before`, which is the HTML side, so a report read as if the HTML
//    request had returned the 404.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { HELP } from '../src/cli.js';
import { renderText } from '../src/report.js';
import { deliveryFindings, run, type RunOptions, type SourceInput, type SourceMeta } from '../src/run.js';
import { ROOT } from './helpers.js';

const src = (body: string): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base: null });
const page = (body: string): string => `<!doctype html><html><head><title>T</title></head><body><main><h1>T</h1>${body}</main></body></html>`;
const base: RunOptions = { strict: false, mode: 'offline' };
/** Every sentence of a run: messages, notes, limits and the lines of the text report, or the error that ended it. */
function sentences(html: string, md: string, extra: Partial<RunOptions>): string[] {
  try {
    const r = run(src(html), src(md), { ...base, ...extra });
    return [...r.findings.map((f) => f.message), ...(r.extraction?.html.notes ?? []), ...(r.extraction?.markdown.notes ?? []), ...r.limitations, ...renderText(r).split('\n')];
  } catch (err) {
    assert.ok(err instanceof Error);
    return [err.message];
  }
}
const SEMICOLON = /;(?: |$)/;

describe('0.2.73: sentences end in a full stop', () => {
  const cases: [string, string, string, Partial<RunOptions>, RegExp][] = [
    ['the limits of the result', page('<p>a</p>'), '# T\n\na\n', {}, /in the extracted blocks\. It does not prove semantic equivalence/],
    ['the extraction line', page('<p>a</p>'), '# T\n\na\n', {}, /^Extraction: HTML via main \(high confidence\), 2 block\(s\)\. Markdown 2 block\(s\)\.$/],
    ['an unknown limit', page('<p>a</p>'), '# T\n\na\n', { limits: { bogus: 1 } as never }, /^Unknown limit "bogus"\. The limits are maxAlignmentPairs,/],
    ['an uncertain alignment', page('<p>a b</p>'), '# T\n\na <span hidden>b\n', {}, /% token similarity\. The differences reported for this pair/],
    ['a page without main content', '<!doctype html><html><body><h1>T</h1><p>a</p></body></html>', '# T\n\na\n', {}, /element was found\. Page chrome may leak into the comparison\./],
    ['the note on the same page', '<!doctype html><html><body><h1>T</h1><p>a</p></body></html>', '# T\n\na\n', {}, /element was found\. The extraction fell back to <body> with lower confidence\.$/],
    ['a reversed list', page('<ol reversed><li>a</li><li>b</li></ol>'), '# T\n\n1. a\n2. b\n', {}, /^This list is reversed\. Its numbering is not compared/],
    ['a table cell that spans', page('<table><tr><th>A</th><th>B</th></tr><tr><td colspan="2">x</td></tr></table>'), '# T\n\n| A | B |\n| - | - |\n| x |  |\n', {}, /colspan attribute\. A plain row\/column reading/],
    ['a selector with two matches', '<main><section class="c"><h1>T</h1><p>a</p></section><section class="c"><p>b</p></section></main>', '# T\n\na\n', { selector: '.c' }, /matched 2 elements\. The first in document order was used\.$/],
    ['two main elements', '<main><h1>T</h1><p>a</p></main><main><p>b</p></main>', '# T\n\na\n', {}, /one another were found\. Only the first in document order was compared\./],
    ['an article in an article', '<article><h1>T</h1><p>a</p><article><p>b</p></article></article>', '# T\n\na\n\nb\n', {}, /nested inside the first\. The first was used\.$/],
    ['the Starlight profile', page('<p>a</p>'), '# T\n\na\n', { htmlProfile: 'starlight' }, /including inactive panels\. Expressive Code line boundaries/],
    ['a footnote', page('<p>a</p>'), '# T\n\na[^1]\n\n[^1]: Note.\n', {}, /^Footnote \[\^1\] is not compared\. Its text, numbers and links/],
    ['a raw HTML block', page('<p>a</p><p>raw</p>'), '# T\n\na\n\n<div>raw</div>\n', {}, /\(1 block\(s\)\)\. Markdown readers that do not render HTML/],
    ['an HTML page nested too deeply', page('<div><div><div><div><p>a</p></div></div></div></div>'), '# T\n\na\n', { limits: { maxNestingDepth: 5 } }, /^HTML nesting depth 8 exceeds the limit of 5 levels\. The comparison was not run\.$/],
    ['a parse stopped far past the limit', `<main>${'<div>'.repeat(20_000)}<p>a</p></main>`, '# T\n\na\n', {}, /exceeds the limit of 1024 levels\. The parse stopped at that depth and the comparison was not run\.$/],
    ['a Markdown document nested too deeply', '<main><p>a</p></main>', '> > > > > > > a\n', { limits: { maxNestingDepth: 4 } }, /^Markdown nesting depth 9 exceeds the limit of 4 levels\. The comparison was not run\.$/],
    ['strip without front matter', page('<p>a</p>'), '# T\n\na\n', { frontMatter: 'strip' }, /does not start with a fenced block\. Nothing was stripped\.$/],
    ['possible front matter', page('<p>a</p>'), '---\ntitle: T\n---\n\n# T\n\na\n', {}, /\(nothing is removed by default\)\. Pass --front-matter strip/],
    ['a link target past the limit', page(`<p><a href="/${'x'.repeat(8200)}">a</a></p>`), '# T\n\na\n', {}, /more than the limit of 8192\. The comparison was not run\.$/],
    ['an empty HTML side', '<main></main>', '# T\n', {}, /^HTML main content is empty \(strategy main\)\. There is nothing to compare\.$/],
    ['an empty Markdown side', page('<p>a</p>'), '\n', {}, /^Markdown content is empty\. There is nothing to compare\.$/],
  ];
  for (const [name, html, md, extra, wanted] of cases) {
    it(name, () => {
      const all = sentences(html, md, extra);
      assert.ok(all.some((s) => wanted.test(s)), `no sentence matches ${wanted}: ${all.join(' | ').slice(0, 1500)}`);
      assert.deepEqual(all.filter((s) => SEMICOLON.test(s)), []);
    });
  }
  it('the help', () => {
    assert.match(HELP, /fenced block\. strip removes that leading block\./);
    assert.match(HELP, /are fetched\. Loopback, private,/);
    assert.deepEqual(HELP.split('\n').filter((s) => SEMICOLON.test(s)), []);
  });
  it('leaves no semicolon between two clauses in a quoted text that stands on one line of a source file', () => {
    const dir = path.join(ROOT, 'src');
    const quoted = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
    const hits: string[] = [];
    let read = 0;
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      for (const [i, line] of fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/).entries()) {
        if (/^\s*(?:\/\/|\/?\*)/.test(line)) continue;
        for (const [text] of line.matchAll(quoted)) {
          if (!/[a-z] [a-z]/.test(text)) continue;
          read++;
          if (/; (?:\$\{|--|[A-Za-z]+[ '][A-Za-z])/.test(text)) hits.push(`${name}:${i + 1}`);
        }
      }
    }
    assert.ok(read > 150, `only ${read} quoted texts were read`);
    assert.deepEqual(hits, []);
  });
});

describe('0.2.73: a delivery finding carries its value on the Markdown side', () => {
  const meta = (contentType: string | undefined, status = 200): SourceMeta => ({ kind: 'url', url: 'https://example.com/p', status, contentType, bytes: 1, redirects: 0 }) as SourceMeta;
  const cases: [string, SourceMeta, string, string, string][] = [
    ['an HTTP error', meta('text/html', 404), 'x', 'DELIVERY_HTTP_ERROR', '404'],
    ['an HTML page', meta('text/html;charset=utf-8'), '<html>', 'DELIVERY_MARKDOWN_IS_HTML', 'text/html;charset=utf-8'],
    ['plain text', meta('text/plain'), 'x', 'DELIVERY_CONTENT_TYPE_PLAIN', 'text/plain'],
    ['another type', meta('application/pdf'), 'x', 'DELIVERY_UNEXPECTED_CONTENT_TYPE', 'application/pdf'],
    ['no type', meta(undefined), 'x', 'DELIVERY_UNEXPECTED_CONTENT_TYPE', ''],
  ];
  for (const [name, m, body, code, value] of cases) {
    it(name, () => {
      const [f, ...rest] = deliveryFindings(m, body);
      assert.equal(rest.length, 0);
      assert.deepEqual([f?.code, f?.direction, f?.before, f?.after], [code, 'markdown_only', undefined, value]);
      assert.doesNotMatch(f?.message ?? ';', SEMICOLON);
    });
  }
  it('prints the status of the Markdown request after the word after', () => {
    const md: SourceInput = { meta: meta('text/html', 404), body: 'x', base: null };
    const text = renderText(run(src(page('<p>a</p>')), md, { strict: false, mode: 'url' }));
    assert.match(text, /before: \(none\)\n\s+after: {2}404\n/);
  });
});
