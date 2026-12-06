// Regression tests for release 0.2.53: the table shapes that 0.2.52 left open (Tek-959, open for Erik after check round 3).
//
// A browser reads the start tag of a row, cell, row group, caption, column group or table by the insertion mode the
// innermost table part sets, and first closes back to it: a row or cell start tag closes an element written directly in
// a table, a row group or a row; a row or cell start tag in a cell closes the cell; one in a caption closes the caption;
// a <table> start tag directly in a table part ends the open table; and a <table> start tag closes an open paragraph
// with an inline element such as span open in it. A row or cell start tag outside any table is ignored. htmlparser2
// closes only the innermost element and only for some of these tags, and opens a row or cell outside a table, so up to
// 0.2.52 "<table><div hidden><tr><td>x" kept x in the hidden div. A Markdown table is a <table> start tag as well. A
// browser also gives a cell written directly in a table a row and a row group of its own, which a later </tr> or
// </tbody> closes together with the cell; htmlparser2 has no such elements and ignored the end tag. A browser closes an
// open paragraph for the start tag of a list item, a div, a center, a section and the other elements of that rule, also
// with an inline element such as span open in it; htmlparser2 closes it for some of them and only while the paragraph
// is the innermost element, so up to 0.2.52 "<p hidden>a<li>x" kept x in the hidden paragraph. A <table> start tag
// after such an element leaves the paragraph alone, because the browser has closed it already. A Markdown paragraph,
// heading, list or other block is written as such a start tag, so it ends a raw <p> an earlier block left open.
// Every expectation below was read from a real browser's tree builder (DOMParser in the desktop app's built-in browser,
// 2026-12-06), with the Markdown rendered by micromark with GFM and raw HTML and the tool's skip list counted as not
// shown, not from the tool's own output. A test whose name ends in "(control)" is a shape 0.2.52 already read right; it
// passes on both builds.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractHtml } from '../src/html.js';
import { blockStartPops, impliedEndPops, strayTablePart, tableStartPops } from '../src/endtag.js';
import { run, type RunOptions, type SourceInput } from '../src/run.js';

const opts: RunOptions = { strict: true, mode: 'offline' };
const src = (body: string): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base: null });
const page = (body: string): string => `<!doctype html><html><head><title>T</title></head><body><main><h1>T</h1>${body}</main></body></html>`;
const compare = (html: string, md: string) => run(src(page(html)), src(md), opts);
/** Whether the marker word reached the comparison: a finding names it. */
const sees = (r: ReturnType<typeof run>): boolean => JSON.stringify(r.findings).includes('ZQK');

describe('HTML side: a table start tag closes what a browser closes', () => {
  // [name, page body, the browser shows ZQK]
  const cases: [string, string, boolean][] = [
    ['a row after a hidden div directly in a table', '<table><div hidden><tr><td>ZQK</td></tr></table>', true],
    ['a row after a hidden div directly in a row group', '<table><tbody><div hidden><tr><td>ZQK</td></tr></tbody></table>', true],
    ['a cell after a hidden div directly in a row', '<table><tr><div hidden><td>ZQK</td></tr></table>', true],
    ['text after </div> in a cell of a hidden row group that a div stood in front of', '<table><tbody hidden><tr><div><td></div>ZQK</td></tr></tbody></table>', false],
    ['a row after a marquee in a hidden div directly in a table', 'x<table><div hidden><marquee>y</div><tr>ZQK', true],
    ['a row after a hidden div in a caption', '<table><caption><div hidden><tr><td>ZQK</td></tr></table>', true],
    ['a cell after a div in a hidden cell', '<table><tr><td hidden><div><td>ZQK</td></tr></table>', true],
    ['a header cell after a hidden cell', '<table><tr><td hidden>a<th>ZQK</table>', true],
    ['a cell in a hidden head row group', '<table><thead hidden><td>ZQK</td></thead></table>', false],
    ['text after a table start tag in a hidden span directly in a table', '<table><span hidden><table></span>ZQK</table>', true],
    ['a cell of a table started in a hidden span directly in a row', '<table><tr><span hidden><table><tr><td>ZQK</td></tr></table>', true],
    ['text after a table start tag in a hidden span in a paragraph', '<p>a<span hidden><table></span>ZQK', true],
    ['a cell of a table started in a span in a hidden paragraph', '<p hidden>a<span><table><tr><td>ZQK</td></tr></table>', true],
    ['a cell of a table started in a marquee in a hidden paragraph (control)', '<p hidden>a<marquee><table><tr><td>ZQK</td></tr></table>', false],
    ['a cell of a table started in a hidden div in a cell (control)', '<table><tr><td><div hidden><table><tr><td>ZQK</td></tr></table>', false],
    ['a cell in a hidden row written outside a table', '<div><tr hidden><td>ZQK</td></tr></div>', true],
    ['a paragraph after a row written outside a table in a hidden div (control)', '<div hidden><tr><td>x</td></tr></div><p>ZQK</p>', true],
    ['text after a cell end tag written outside a table in a hidden div', '<div hidden><td><div></td></div>ZQK</div>', false],
    ['text after a row end tag that closes a cell written directly in a hidden table', '<table hidden><td>x</tr>ZQK', true],
    ['text after a row group end tag that closes a cell and a row in a hidden table', '<table hidden><tr><td>x</tbody>ZQK', true],
    ['text after a row group end tag in a cell of a head row group (control)', '<table hidden><thead><tr><td>x</tbody>ZQK', false],
    ['a cell of a table started in a hidden list item in a hidden paragraph (control)', '<p hidden>a<li hidden><table><tr><td>ZQK</td></tr></table>', false],
    ['a cell of a table started in a hidden list item in a paragraph (control)', '<p>a<li hidden><table><tr><td>ZQK</td></tr></table>', false],
    ['a cell of a table started in a hidden center in a hidden paragraph (control)', '<p hidden>a<center hidden><table><tr><td>ZQK</td></tr></table>', false],
    ['a cell of a table started in a list item in a hidden paragraph', '<p hidden>a<li><table><tr><td>ZQK</td></tr></table>', true],
    ['a cell of a table started in a div in a span in a hidden paragraph', '<p hidden>a<span><div><table><tr><td>ZQK</td></tr></table>', true],
  ];
  for (const [name, body, shows] of cases) {
    it(`${shows ? 'reads' : 'leaves out'} ${name}`, () => {
      assert.equal(sees(compare(body, '# T\n')), shows);
    });
  }

  it('reads a row after a div directly in a table as a row of the table', () => {
    const blocks = extractHtml(page('<table><div><tr><td>Moved</td></tr></div><tr><td>A</td></tr></table>')).blocks;
    assert.equal(blocks.filter((b) => b.text.includes('Moved')).length, 1);
    assert.equal(blocks.find((b) => b.type === 'table')?.text, 'Moved A');
  });
});

describe('Markdown side: a table start tag closes what a browser closes', () => {
  // [name, Markdown, the browser shows ZQK]
  const cases: [string, string, boolean][] = [
    ['a Markdown table after a raw table start tag that ended an open table and a hidden details', '# T\n\n<table><tbody>\n\n<details hidden>\n\n<table><tr>\n\n| ZQK |\n| --- |\n| x |\n', true],
    ['a Markdown table in a hidden row (control)', '# T\n\n<table hidden><tr>\n\n| ZQK |\n| --- |\n| x |\n', true],
    ['a raw row after a hidden div directly in a raw table', '# T\n\n<table>\n\n<div hidden>\n\n<tr><td>ZQK</td></tr>\n\n</table>\n', true],
    ['a paragraph after a hidden row written outside a table', '# T\n\n<tr hidden>\n\nZQK tail\n', true],
    ['a paragraph after a row end tag that closes a cell written directly in a hidden table', '# T\n\n<table hidden><td>\n\n</tr>\n\nZQK tail\n', true],
    ['a Markdown table in a hidden details after a hidden row (control)', '# T\n\n<details hidden>\n\n<table hidden><tr>\n\n| ZQK |\n| --- |\n| x |\n', false],
  ];
  for (const [name, md, shows] of cases) {
    it(`${shows ? 'reads' : 'leaves out'} ${name}`, () => {
      assert.equal(sees(compare('', md)), shows);
    });
  }
});

describe('an element that closes a paragraph', () => {
  // [name, page body or Markdown, Markdown side, the browser shows ZQK]
  const cases: [string, string, boolean, boolean][] = [
    ['a list item in a hidden paragraph', '<p hidden>a<li>ZQK', false, true],
    ['a center in a hidden paragraph', '<p hidden>a<center>ZQK', false, true],
    ['a summary in a hidden paragraph', '<p hidden>a<summary>ZQK', false, true],
    ['a definition in a hidden paragraph', '<p hidden>a<dd>ZQK', false, true],
    ['a div after a hidden span in a hidden paragraph', '<p hidden>a<span hidden>b<div>ZQK', false, true],
    ['a section after a span in a hidden paragraph', '<p hidden>a<span>b<section>ZQK', false, true],
    ['a list item after a paragraph in a hidden list item', '<ul><li hidden><p>a<li>ZQK', false, true],
    ['a div after a hidden b in a paragraph (control)', '<p>a<b hidden>b<div>ZQK', false, false],
    ['text after a table after a hidden b in a paragraph (control)', '<p>a<b hidden>b<table><tr><td>x</td></tr></table>ZQK', false, false],
    ['a div after a hidden form in a span in a paragraph (control)', '<p>a<span>b<form hidden>c<div>ZQK', false, false],
    ['text after a select that holds a div in a hidden paragraph (control)', '<p hidden>a<select>b<div>c</select>ZQK', false, false],
    ['a Markdown paragraph after a raw hidden heading (control)', '# T\n\n<h2 hidden>w1\n\nZQK tail\n', true, false],
    ['a Markdown heading in a list item after a raw hidden heading (control)', '# T\n\n<h2 hidden>w1\n\n- ## ZQK\n', true, false],
    ['a Markdown heading in a blockquote after a raw hidden heading (control)', '# T\n\n<h2 hidden>w1\n\n> ## ZQK\n', true, false],
    ['a paragraph after a raw list item in a hidden paragraph', '# T\n\n<p hidden>a<li>\n\nZQK tail\n', true, true],
    ['a paragraph after a raw div in a span in a hidden paragraph', '# T\n\n<p hidden>a<span>b<div>\n\nZQK tail\n', true, true],
    ['a Markdown table after a raw hidden list item in a hidden paragraph (control)', '# T\n\n<p hidden>a<li hidden>\n\n| ZQK |\n| --- |\n| x |\n', true, false],
    ['a Markdown paragraph after a raw hidden paragraph left open', '# T\n\n<p hidden>a\n\nZQK tail\n', true, true],
    ['a Markdown heading after a raw hidden paragraph left open', '# T\n\n<p hidden>a\n\n## ZQK\n', true, true],
    ['a Markdown list after a raw hidden paragraph left open', '# T\n\n<p hidden>a\n\n- ZQK\n', true, true],
  ];
  for (const [name, text, md, shows] of cases) {
    it(`${shows ? 'reads' : 'leaves out'} ${name}`, () => {
      assert.equal(sees(md ? compare('', text) : compare(text, '# T\n')), shows);
    });
  }
  // The stack is innermost first, as htmlparser2 keeps it.
  it('closes the paragraph with what is open in it', () => {
    assert.equal(blockStartPops(['p', 'body'], 'li'), 1);
    assert.equal(blockStartPops(['span', 'p', 'body'], 'div'), 2);
    // Since 0.2.54 a formatting element closes with the paragraph and the parser opens it again (Tek-961).
    assert.equal(blockStartPops(['b', 'p', 'body'], 'div'), 2);
  });
  it('leaves the paragraph to htmlparser2 across another such element or a button', () => {
    assert.equal(blockStartPops(['li', 'p', 'body'], 'div'), null);
    assert.equal(blockStartPops(['button', 'p', 'body'], 'div'), null);
    assert.equal(blockStartPops(['form', 'span', 'p', 'body'], 'div'), null);
    assert.equal(blockStartPops(['select', 'p', 'body'], 'div'), null);
  });
  it('does nothing without a paragraph, for a table start tag or while svg or math is open', () => {
    assert.equal(blockStartPops(['span', 'body'], 'div'), null);
    assert.equal(blockStartPops(['p', 'body'], 'table'), null);
    assert.equal(blockStartPops(['p', 'svg', 'body'], 'div'), null);
    assert.equal(blockStartPops(['p', 'body'], 'span'), null);
  });
  it('leaves a paragraph a browser has closed already to a later table start tag', () => {
    assert.equal(tableStartPops(['li', 'p', 'body'], 'table'), 0);
    // Since 0.2.54 the table start tag closes the paragraph with a formatting element in it (Tek-961).
    assert.equal(tableStartPops(['b', 'p', 'body'], 'table'), 2);
  });
});

describe('the table start rule itself', () => {
  // The stack is innermost first, as htmlparser2 keeps it.
  it('closes back to the table, the row group or the row', () => {
    assert.equal(tableStartPops(['div', 'table', 'body'], 'tr'), 1);
    assert.equal(tableStartPops(['span', 'div', 'tbody', 'table'], 'tr'), 2);
    assert.equal(tableStartPops(['div', 'tr', 'tbody', 'table'], 'td'), 1);
  });
  it('closes a cell with what is open in it, and then the row for a row start tag', () => {
    assert.equal(tableStartPops(['div', 'td', 'tr', 'tbody', 'table'], 'td'), 2);
    assert.equal(tableStartPops(['div', 'td', 'tr', 'tbody', 'table'], 'tr'), 3);
  });
  it('ends the open table for a table start tag directly in a table part, and nests one in a cell', () => {
    assert.equal(tableStartPops(['span', 'tr', 'tbody', 'table', 'body'], 'table'), 4);
    assert.equal(tableStartPops(['div', 'td', 'tr', 'table'], 'table'), 0);
  });
  it('closes an open paragraph in button scope for a table start tag', () => {
    assert.equal(tableStartPops(['span', 'p', 'body'], 'table'), 2);
    assert.equal(tableStartPops(['marquee', 'p', 'body'], 'table'), 0);
  });
  it('leaves a template, svg, math and a row written outside a table to htmlparser2', () => {
    assert.equal(tableStartPops(['div', 'template', 'table'], 'tr'), null);
    assert.equal(tableStartPops(['td', 'tr', 'table', 'svg'], 'tr'), null);
    assert.equal(tableStartPops(['div', 'body'], 'td'), null);
  });
  it('closes a cell for an end tag of the row or row group a browser opened for it', () => {
    assert.equal(impliedEndPops(['div', 'td', 'table'], 'tr'), 2);
    assert.equal(impliedEndPops(['td', 'tr', 'table'], 'tbody'), 2);
    assert.equal(impliedEndPops(['tr', 'table'], 'tbody'), 1);
    assert.equal(impliedEndPops(['td', 'tr', 'table'], 'tr'), null);
    assert.equal(impliedEndPops(['td', 'tr', 'thead', 'table'], 'tbody'), null);
    assert.equal(impliedEndPops(['div', 'body'], 'tr'), null);
  });
  it('finds a row or cell start tag outside any table', () => {
    assert.equal(strayTablePart(['div', 'body'], 'tr'), true);
    assert.equal(strayTablePart(['div', 'table'], 'tr'), false);
    assert.equal(strayTablePart(['div', 'body'], 'table'), false);
  });
});
