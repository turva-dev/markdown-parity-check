// Regression tests for release 0.2.49: a list after an indented code block is a list. micromark 4 read an ordered list that
// starts with a number other than 1, and an empty list item, as paragraph text when an indented code block came before it,
// because it treated the new list as interrupting a paragraph. CommonMark 0.31.2 opens a list there. The pairs below were
// reduced from a differential run against commonmark.js (Codex run K12, 2026-12-04, pairs B-472, B-2210 and B-4127 in
// its results) and the HTML side is what commonmark.js renders for the Markdown side.
// Every test fails on 0.2.48, except those whose name ends in "(control)", which pin behaviour that must not change.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractMarkdown } from '../src/markdown.js';
import { run, type RunOptions, type SourceInput } from '../src/run.js';

const fileSource = (body: string): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base: null });
const offline: RunOptions = { strict: true, mode: 'offline' };
const page = (main: string) => `<!doctype html><html><head><title>T</title></head><body><main>${main}</main></body></html>`;
const check = (html: string, md: string) => run(fileSource(page(html)), fileSource(md), offline);
const codes = (html: string, md: string) => check(html, md).findings.map((f) => f.code);
const types = (md: string) => extractMarkdown(md).blocks.map((b) => b.type + (b.list?.ordinal !== undefined ? '@' + b.list.ordinal : ''));

describe('a list after an indented code block (0.2.49)', () => {
  it('reads an ordered list that starts with 2 as a list', () => {
    const r = check('<pre><code>i\n</code></pre><ol start="2"><li>i</li></ol>', '    i\n2) i\n');
    assert.deepEqual(r.findings.map((f) => f.code), []);
    assert.equal(r.summary.exitCode, 0);
    assert.deepEqual(types('    i\n2) i\n'), ['code', 'listItem@2']);
  });

  it('reads both items of a list that starts with 3', () => {
    assert.deepEqual(codes('<pre><code>i\n</code></pre><ol start="3"><li>a</li><li>b</li></ol>', '    i\n3) a\n4) b\n'), []);
    assert.deepEqual(types('    i\n3) a\n4) b\n'), ['code', 'listItem@3', 'listItem@4']);
  });

  it('reads the list after a blank line too', () => {
    assert.deepEqual(codes('<pre><code>i\n</code></pre><ol start="2"><li>i</li></ol>', '    i\n\n2. i\n'), []);
  });

  it('reads a fenced code block inside the item as code', () => {
    assert.deepEqual(codes('<pre><code>m\n</code></pre><ol start="2"><li><pre><code>x\n</code></pre></li></ol>', '    m\n2) ~~~\n   x\n   ~~~\n'), []);
  });

  it('reads a list nested under an indented code block inside a list item', () => {
    assert.deepEqual(types('- a\n\n      c\n  2) i\n'), ['listItem', 'code', 'listItem@2']);
  });

  it('reads the reduced pairs B-935, B-2210 and B-4127 of the run as lists', () => {
    assert.deepEqual(codes('<pre><code>y\n</code></pre>\n<ol start="2">\n<li></li>\n<li>s</li>\n</ol>\n', '    y\n2.\n3. s'), []);
    assert.deepEqual(codes('<pre><code>a\n</code></pre>\n<ol start="5">\n<li>i</li>\n</ol>\n', '    a\n5) i'), []);
    assert.deepEqual(codes('<pre><code>~\n</code></pre>\n<ol start="11">\n<li>n</li>\n</ol>\n', '    ~\n11. n'), []);
  });

  it('opens a list with an empty first item', () => {
    const tree = extractMarkdown('    a\n-\n- b\n').blocks.map((b) => b.type + ':' + b.text);
    assert.deepEqual(tree, ['code:a', 'listItem:b']);
  });

  it('a list that starts with 1 after an indented code block (control)', () => {
    assert.deepEqual(codes('<pre><code>i\n</code></pre><ol><li>i</li></ol>', '    i\n1) i\n'), []);
  });

  it('a paragraph is still not interrupted by a list that starts with 2 (control)', () => {
    assert.deepEqual(types('p\n2) i\n'), ['paragraph']);
    assert.deepEqual(types('p\n\n2) i\n'), ['paragraph', 'listItem@2']);
  });

  it('an empty item still does not interrupt a paragraph (control)', () => {
    assert.deepEqual(extractMarkdown('p\n-\n').blocks.map((b) => b.type), ['heading']);
  });

  it('a list after a blockquote (control)', () => {
    assert.deepEqual(types('> a\n2) b\n'), ['paragraph', 'listItem@2']);
  });
});
