// Regression tests for release 0.2.51, second group: four findings of the outside review of 2026-12-05 where a page
// owner could hide content from the comparison and still get a PASS under --strict (F25, F30, F34, F36). Each test is
// written so that it fails on 0.2.50, except a test whose name ends in "(control)", which pins what 0.2.50 already
// read right. Both sides are exercised: the HTML page and a raw HTML block in the Markdown.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractHtml, HtmlExtractError } from '../src/html.js';
import { extractMarkdown } from '../src/markdown.js';
import { run, type SourceInput } from '../src/run.js';

const BASE = 'https://docs.example.com/';
const input = (body: string): SourceInput => ({ body, base: BASE, meta: { kind: 'file', file: 'fixture', bytes: Buffer.byteLength(body) } });
const compare = (html: string, md: string, profile: 'generic' | 'starlight' = 'generic') => run(input(html), input(md), { mode: 'offline', strict: true, htmlProfile: profile });
const texts = (html: string, profile: 'generic' | 'starlight' = 'generic') => extractHtml(html, { baseUrl: BASE, profile }).blocks.map((b) => b.text);
const mdTexts = (md: string) => extractMarkdown(md, { baseUrl: BASE }).blocks.map((b) => b.text);

describe('F25: a base element the browser does not act on', () => {
  const page = (head: string, body = '') => `<!doctype html><html><head>${head}</head><body>${body}<main><p><a href="/pay">Pay</a></p></main></body></html>`;
  const attacker = '<base href="https://attacker.example/">';
  for (const wrapper of ['svg', 'math', 'noscript', 'template']) {
    it(`a base inside <${wrapper}> does not move the relative link${wrapper === 'template' ? ' (control)' : ''}`, () => {
      const html = page('', `<${wrapper}>${attacker}</${wrapper}>`);
      assert.equal(extractHtml(html, { baseUrl: BASE }).blocks[0]!.links[0]!.resolved, 'https://docs.example.com/pay');
      const report = compare(html, '[Pay](https://attacker.example/pay)\n');
      assert.notEqual(report.summary.exitCode, 0, JSON.stringify(report.findings));
      assert.equal(compare(html, '[Pay](https://docs.example.com/pay)\n').summary.exitCode, 0);
    });
    it(`a base inside <${wrapper}> in a raw HTML block of the Markdown does not move the relative link (control)`, () => {
      const md = `<${wrapper}>${attacker}</${wrapper}>\n\n<p><a href="/pay">Pay</a></p>\n`;
      const link = extractMarkdown(md, { baseUrl: BASE }).blocks.flatMap((b) => b.links).find((l) => l.rawHref === '/pay');
      assert.equal(link?.resolved, 'https://docs.example.com/pay');
    });
  }
  it('a real base after an inert one is the base', () => {
    const html = page(`<svg>${attacker}</svg><base href="https://real.example/docs/">`);
    assert.equal(extractHtml(html, { baseUrl: BASE }).blocks[0]!.links[0]!.resolved, 'https://real.example/pay');
  });
  it('a base below an HTML integration point of svg or math is a real base (control)', () => {
    const real = '<base href="https://real.example/docs/">';
    for (const inner of [`<svg><foreignObject>${real}</foreignObject></svg>`, `<math><mi>${real}</mi></math>`, `<svg><desc>${real}</desc></svg>`, `<svg><title>${real}</title></svg>`,
      `<math><annotation-xml encoding="text/html">${real}</annotation-xml></math>`]) {
      assert.equal(extractHtml(page('', inner), { baseUrl: BASE }).blocks[0]!.links[0]!.resolved, 'https://real.example/pay', inner);
    }
  });
  it('a base inside annotation-xml without an HTML encoding, in an HTML title, or in a nested svg stays inert', () => {
    const fake = '<base href="https://attacker.example/">';
    for (const inner of [`<math><annotation-xml encoding="application/x-tex">${fake}</annotation-xml></math>`, `<svg><foreignObject><svg>${fake}</svg></foreignObject></svg>`,
      `<title>${fake}</title>`]) {
      assert.equal(extractHtml(page('', inner), { baseUrl: BASE }).blocks[0]!.links[0]!.resolved, 'https://docs.example.com/pay', inner);
    }
  });
  it('a real base in the head still works (control)', () => {
    const html = page('<base href="https://real.example/docs/">');
    assert.equal(extractHtml(html, { baseUrl: BASE }).blocks[0]!.links[0]!.resolved, 'https://real.example/pay');
  });
});

describe('F30: lists keep content outside their items', () => {
  it('reads text, a paragraph and a heading inside a list', () => {
    const t = texts('<main><ul>Loose text<li>One</li><p>Paragraph in list</p><h3>Heading in list</h3><li>Two</li></ul></main>');
    for (const s of ['Loose text', 'One', 'Paragraph in list', 'Heading in list', 'Two']) assert.ok(t.some((x) => x.includes(s)), `${s} is missing: ${JSON.stringify(t)}`);
  });
  it('fails the comparison when the Markdown leaves the loose content out', () => {
    const html = '<main><p>Intro</p><ol><li>One</li><p>Do not skip this warning</p><li>Two</li></ol></main>';
    assert.notEqual(compare(html, 'Intro\n\n1. One\n2. Two\n').summary.exitCode, 0);
    assert.equal(compare(html, 'Intro\n\n1. One\n\nDo not skip this warning\n\n2. Two\n').summary.exitCode, 0);
  });
  it('reads items inside a div in a list and numbers them with the list', () => {
    const blocks = extractHtml('<main><ol><li>A</li><div><li>B</li><li>C</li></div><li>D</li></ol></main>').blocks;
    assert.deepEqual(blocks.map((b) => b.text), ['A', 'B', 'C', 'D']);
    assert.deepEqual(blocks.map((b) => b.list?.ordinal), [1, 2, 3, 4]);
    assert.ok(blocks.every((b) => b.list?.ordered === true && b.list.depth === 0));
  });
  it('keeps a hidden child out of a list (control)', () => {
    const t = texts('<main><ul><li>One</li><p hidden>Secret</p><div hidden><li>Gone</li></div></ul></main>');
    assert.deepEqual(t, ['One']);
  });
  it('a plain list reads as before (control)', () => {
    assert.deepEqual(texts('<main><ul><li>One<ul><li>Nested</li></ul></li><li>Two</li></ul></main>'), ['One', 'Nested', 'Two']);
  });
  it('reads the same content from a raw HTML block of the Markdown', () => {
    const t = mdTexts('Intro\n\n<ul>\n<li>One</li>\n<p>Paragraph in list</p>\n</ul>\n');
    assert.ok(t.some((x) => x.includes('Paragraph in list')), JSON.stringify(t));
  });
});

describe('F30: tables keep content a browser moves out of them', () => {
  it('reads text and elements directly inside a table, a row group and a row, before the table', () => {
    const html = '<main><table>Text in table<caption>Cap</caption><tbody><p>In group</p><tr><p>In row</p><td>A</td></tr></tbody></table></main>';
    const t = texts(html);
    assert.deepEqual(t, ['Text in table', 'In group', 'In row', 'Cap', 'A']);
  });
  it('fails the comparison when the Markdown leaves a foster-parented warning out', () => {
    const html = '<main><p>Intro</p><table><p>Price changed today</p><tr><td>A</td></tr></table></main>';
    assert.notEqual(compare(html, 'Intro\n\n| A |\n| - |\n').summary.exitCode, 0);
  });
  it('reads a cell outside a row and a hidden element stays out', () => {
    const t = texts('<main><table><td>Orphan</td><p hidden>Secret</p><tr><td>A</td></tr></table></main>');
    // The browser gives the cell a row of its own, so it is part of the table (0.3.0).
    assert.deepEqual(t, ['Orphan A']);
  });
  it('a row after an element directly in a table is read once, as a row of the table', () => {
    // A browser closes the div at the row start tag, so the row is the table's (0.2.53; up to 0.2.52 the tool kept the
    // row inside the div and read it in front of the table).
    const t = extractHtml('<main><table><div><tr><td>Moved</td></tr></div><tr><td>A</td></tr></table></main>').blocks;
    assert.equal(t.filter((b) => b.text.includes('Moved')).length, 1);
    assert.equal(t.find((b) => b.type === 'table')?.text, 'Moved A');
  });
  it('a normal table reads as before (control)', () => {
    const blocks = extractHtml('<main><table><caption>Cap</caption><thead><tr><th>H</th></tr></thead><tbody><tr><td>A</td></tr></tbody></table></main>').blocks;
    assert.deepEqual(blocks.map((b) => b.type), ['paragraph', 'table']);
  });
  it('reads the same content from a raw HTML block of the Markdown', () => {
    const t = mdTexts('Intro\n\n<table><p>Moved note</p><tr><td>A</td></tr></table>\n');
    assert.ok(t.some((x) => x.includes('Moved note')), JSON.stringify(t));
  });
});

describe('F34: the diff marker of an Expressive Code line goes to a visible span', () => {
  const block = (lines: string) => `<div class="expressive-code"><figure><pre data-language="js"><code>${lines}</code></pre></figure></div>`;
  const line = (cls: string, inner: string) => `<div class="ec-line${cls}"><div class="code">${inner}</div></div>`;
  it('a hidden span in front of the code does not swallow the marker', () => {
    const html = block(line(' del', '<span hidden>x</span><span>rm -rf data</span>') + line(' ins', '<span aria-hidden="true">y</span><span>ls</span>'));
    const code = extractHtml(`<main>${html}</main>`, { profile: 'starlight' }).blocks.find((b) => b.type === 'code')?.code;
    assert.equal(code, '-rm -rf data\n+ls');
    assert.equal(compare(`<main>${html}</main>`, '```diff\n-rm -rf data\n+ls\n```', 'starlight').summary.exitCode, 0);
    assert.notEqual(compare(`<main>${html}</main>`, '```diff\nrm -rf data\nls\n```', 'starlight').summary.exitCode, 0);
  });
  it('a skipped button wrapper in front of the code does not swallow it either', () => {
    const html = block(line(' del', '<button><span>Copy</span></button><span>rm -rf data</span>'));
    assert.equal(extractHtml(`<main>${html}</main>`, { profile: 'starlight' }).blocks.find((b) => b.type === 'code')?.code, '-rm -rf data');
  });
  it('a visible first span gets the marker as before (control)', () => {
    const html = block(line(' del', '<span>rm -rf data</span>'));
    assert.equal(extractHtml(`<main>${html}</main>`, { profile: 'starlight' }).blocks.find((b) => b.type === 'code')?.code, '-rm -rf data');
  });
});

describe('F36: an image with alt text between Starlight tab controls is refused', () => {
  const tabs = (extra: string) => `<starlight-tabs>${extra}<div><ul role="tablist"><li><a role="tab" id="t1" href="#p1">npm</a></li></ul></div><div role="tabpanel" id="p1" aria-labelledby="t1"><p>Install</p></div></starlight-tabs>`;
  const build = (extra: string) => () => extractHtml(`<main>${tabs(extra)}</main>`, { profile: 'starlight' });
  it('refuses an image with alt text, also inside a wrapper', () => {
    assert.throws(build('<img src="/warn.png" alt="Critical security warning">'), HtmlExtractError);
    assert.throws(build('<div><img src="/warn.png" alt="Critical security warning"></div>'), /Unexpected content/);
  });
  it('accepts an image without alt text, with blank alt text, and a hidden image (control)', () => {
    build('<img src="/a.png">')();
    build('<img src="/a.png" alt="  ">')();
    build('<img src="/a.png" alt="Hidden note" hidden>')();
  });
});
