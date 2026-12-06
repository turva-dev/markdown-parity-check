// Regression tests for release 0.2.52: the follow-up items S1, T1 and O1 that 0.2.51 left open.
//
// T1: a table the page hides (hidden, aria-hidden) still shows the content a browser moves out in front of it (foster
// parenting): text, a paragraph or any other element that the table model has no place for. Up to 0.2.51 the hidden
// table hid that content, on the HTML side and after a raw "<table hidden>" in the Markdown, while a browser shows it.
// Every expectation below was read from a real browser's tree builder (DOMParser in the desktop app's built-in browser,
// 2026-12-06), with the Markdown rendered by micromark with GFM and raw HTML, not from the tool's own output. A test
// whose name ends in "(control)" is a shape a browser hides, or one 0.2.51 already read right; it passes on both builds.
// A column group moves what it cannot hold in front of the table too, and a table read as inline text (inside a span)
// shows what a hidden row or row group moves out.
//
// O1: an end tag such as </div> is ignored by a browser when an element that bounds its scope (template, object,
// marquee, applet, a cell, a caption, a table) is open inside the element of that name; the end tag of a table part
// searches table scope, which only a table and a template bound. Up to 0.2.51 htmlparser2 popped through on both sides,
// so "<div hidden><template></div>" ended the hidden div and the next paragraph was compared, while a browser keeps it
// in the template. The O1 expectations were read the same way, with the elements the tool leaves out by design
// (template, object, svg and the rest of its skip list) counted as not shown.
//
// S1: a path of more than 25 segments is shown as its first 8 segments, "(N more)" and its last 16. Up to 0.2.51 every
// finding carried its whole path, so 30 000 paragraphs under 800 wrapper elements made a 154 MB JSON report from a
// 244 kB page; the size test below is deterministic and does not time the run.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderJson } from '../src/report.js';
import { run, type RunOptions, type SourceInput } from '../src/run.js';

const opts: RunOptions = { strict: true, mode: 'offline' };
const src = (body: string): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base: null });
const page = (body: string): string => `<!doctype html><html><head><title>T</title></head><body><main><h1>T</h1>${body}</main></body></html>`;
const compare = (html: string, md: string) => run(src(page(html)), src(md), opts);
/** Whether the marker word reached the comparison: a finding names it. */
const sees = (r: ReturnType<typeof run>): boolean => JSON.stringify(r.findings).includes('ZQK');

describe('T1, HTML side: what a browser moves out of a hidden table is compared', () => {
  // [name, page body, the browser shows ZQK]
  const cases: [string, string, boolean][] = [
    ['a paragraph directly in a hidden table', '<table hidden><p>ZQK</p></table>', true],
    ['text directly in a hidden table', '<table hidden>ZQK<tr><td>c</td></tr></table>', true],
    ['text directly in a hidden row group', '<table><tbody hidden>ZQK<tr><td>c</td></tr></tbody></table>', true],
    ['a paragraph in a hidden row', '<table><tr hidden><p>ZQK</p><td>c</td></tr></table>', true],
    ['a paragraph directly in an aria-hidden table', '<table aria-hidden="true"><p>ZQK</p></table>', true],
    ['a paragraph in a hidden table inside a list item', '<ul><li><table hidden><p>ZQK</p></table></li></ul>', true],
    ['a list item in a hidden table inside a list', '<ul><table hidden><li>ZQK</li></table></ul>', true],
    ['a span holding a hidden table with a paragraph', '<p>a <span><table hidden><b>ZQK</b></table></span></p>', true],
    ['a cell directly in a hidden table (control)', '<table hidden><td>ZQK</td></table>', false],
    ['a cell directly in a hidden row group (control)', '<table><tbody hidden><td>ZQK</td></tbody></table>', false],
    ['a hidden div directly in a hidden table (control)', '<table hidden><div hidden>ZQK</div></table>', false],
    ['a caption of a hidden table (control)', '<table hidden><caption>ZQK</caption></table>', false],
    ['a hidden div around a table with a paragraph (control)', '<div hidden><table><p>ZQK</p></table></div>', false],
    ['a paragraph in a cell of a hidden table (control)', '<table hidden><tr><td><p>ZQK</p></td></tr></table>', false],
    ['a row inside a div in a hidden table (control)', '<table hidden><div><tr><td>ZQK</td></tr></div></table>', false],
    ['a paragraph of a hidden table nested in a cell of a hidden table (control)', '<table hidden><tr><td><table hidden><p>ZQK</p></table></td></tr></table>', false],
    ['a template in a hidden table (control)', '<table hidden><template><p>ZQK</p></template></table>', false],
    ['a cell of a row in a hidden row group (control)', '<table><tbody hidden><tr><td>ZQK</td></tr></tbody></table>', false],
    ['text directly in a visible table (control)', '<table>ZQK<tr><td>c</td></tr></table>', true],
    ['a cell of a visible table (control)', '<table><tr><td>ZQK</td></tr></table>', true],
    ['a paragraph in a column group', '<table><colgroup><p>ZQK</p></colgroup><tr><td>c</td></tr></table>', true],
    ['a paragraph in a column group of a hidden table', '<table hidden><colgroup><p>ZQK</p></colgroup></table>', true],
    ['a cell of a hidden table with a column group (control)', '<table hidden><colgroup><col></colgroup><tr><td>ZQK</td></tr></table>', false],
    ['a paragraph in a hidden row of a table inside a span', '<p>a <span><table><tr hidden><p>ZQK</p><td>c</td></tr></table></span></p>', true],
    ['a paragraph in a hidden row group of a table inside a span', '<p>a <span><table><tbody hidden><p>ZQK</p><tr><td>c</td></tr></tbody></table></span></p>', true],
    ['a cell of a hidden row of a table inside a span (control)', '<p>a <span><table><tr hidden><td>ZQK</td></tr></table></span></p>', false],
  ];
  for (const [name, body, shows] of cases) {
    it(`${shows ? 'reads' : 'leaves out'} ${name}`, () => {
      assert.equal(sees(compare(body, '# T\n')), shows);
    });
  }

  it('passes a Markdown copy that shows the paragraph a hidden table moves out', () => {
    const r = compare('<table hidden><p>ZQK tail</p><tr><td>secret cell</td></tr></table>', '# T\n\nZQK tail\n');
    assert.equal(r.summary.exitCode, 0, JSON.stringify(r.findings.map((f) => f.code)));
  });
});

describe('T1, Markdown side: blocks after a raw "<table hidden>" are placed where a browser places them', () => {
  // [name, Markdown, the browser shows ZQK]
  const cases: [string, string, boolean][] = [
    ['a paragraph', '# T\n\n<table hidden>\n\nZQK tail\n', true],
    ['a raw paragraph', '# T\n\n<table hidden>\n\n<p>ZQK tail</p>\n', true],
    ['a blockquote', '# T\n\n<table hidden>\n\n> ZQK tail\n', true],
    ['a list', '# T\n\n<table hidden>\n\n- ZQK tail\n', true],
    ['a GFM table', '# T\n\n<table hidden>\n\n| ZQK |\n| --- |\n| tail |\n', true],
    ['a paragraph inside a div opened after it', '# T\n\n<table hidden>\n\n<div>\n\nZQK tail\n', true],
    ['a heading', '# T\n\n<table hidden>\n\n## ZQK tail\n', true],
    ['indented code', '# T\n\n<table hidden>\n\n    ZQK tail\n', true],
    ['a paragraph after a row group', '# T\n\n<table hidden><tbody>\n\nZQK tail\n', true],
    ['a paragraph after a row', '# T\n\n<table hidden><tr>\n\nZQK tail\n', true],
    ['a paragraph inside a link opened after it', '# T\n\n<table hidden>\n\n<a href="/u">\n\nZQK tail\n', true],
    ['a paragraph in the blockquote that holds the table', '# T\n\n> <table hidden>\n>\n> ZQK tail\n', true],
    ['a paragraph after the list whose item opened a hidden div', '# T\n\n<table hidden>\n\n- <div hidden>\n\nZQK tail\n', true],
    ['a paragraph after the blockquote that holds the table, whose end tag the table keeps from closing it', '# T\n\n> <table hidden>\n\nZQK tail\n', true],
    ['a paragraph after a cell (control)', '# T\n\n<table hidden><tr><td>\n\nZQK tail\n', false],
    ['a blockquote after a cell (control)', '# T\n\n<table hidden><td>\n\n> ZQK tail\n', false],
    ['a paragraph after a caption (control)', '# T\n\n<table hidden><caption>\n\nZQK tail\n', false],
    ['a paragraph inside a hidden div opened after it (control)', '# T\n\n<table hidden>\n\n<div hidden>\n\nZQK tail\n', false],
    ['a paragraph in a hidden div inside a blockquote opened after it (control)', '# T\n\n<table hidden>\n\n> <div hidden>\n>\n> ZQK tail\n', false],
    ['a paragraph after a table inside a hidden div (control)', '# T\n\n<div hidden>\n\n<table>\n\nZQK tail\n', false],
    ['a blockquote after a table inside a hidden div (control)', '# T\n\n<div hidden>\n\n<table>\n\n> ZQK tail\n', false],
    ['a paragraph after the hidden table ended (control)', '# T\n\n<table hidden>\n\n</table>\n\nZQK tail\n', true],
    ['a paragraph after a column group', '# T\n\n<table hidden><colgroup>\n\nZQK tail\n', true],
    ['a paragraph after a column group and a column', '# T\n\n<table hidden><colgroup><col>\n\nZQK tail\n', true],
    ['a paragraph inside a hidden div opened after a column group (control)', '# T\n\n<table hidden><colgroup>\n\n<div hidden>\n\nZQK tail\n', false],
  ];
  for (const [name, md, shows] of cases) {
    it(`${shows ? 'reads' : 'leaves out'} ${name}`, () => {
      assert.equal(sees(compare('', md)), shows);
    });
  }

  it('gives a paragraph moved in front of the table the link it sits in', () => {
    const r = compare('<p><a href="/u">ZQK tail</a></p>', '# T\n\n<table hidden>\n\n<a href="/u">\n\nZQK tail\n');
    assert.equal(r.summary.exitCode, 0, JSON.stringify(r.findings.map((f) => f.code)));
  });

  it('passes a page that shows the GFM table written after a raw hidden table', () => {
    const r = compare('<table><thead><tr><th>ZQK</th></tr></thead><tbody><tr><td>tail</td></tr></tbody></table>', '# T\n\n<table hidden>\n\n| ZQK |\n| --- |\n| tail |\n');
    assert.equal(r.summary.exitCode, 0, JSON.stringify(r.findings.map((f) => f.code)));
  });
});

describe('O1, HTML side: an end tag a scope-bounding element keeps from closing', () => {
  // [name, page body, the browser shows ZQK]
  const cases: [string, string, boolean][] = [
    ['a paragraph after </div> inside a template', '<div><template></div><p>ZQK</p>', false],
    ['a paragraph after </section> inside an object', '<section><object></section><p>ZQK</p>', false],
    ['a paragraph after </li> inside a template', '<ul><li><template></li><p>ZQK</p>', false],
    ['a paragraph after </div> inside a marquee in a hidden div', '<div hidden><marquee></div><p>ZQK</p>', false],
    ['a paragraph after </div> inside a cell in a hidden div', '<div hidden><table><tr><td></div><p>ZQK</p>', false],
    ['a paragraph after </dd> inside a template in a hidden div', '<div hidden><dl><dd><template></dd></dl></div><p>ZQK</p>', false],
    ['a paragraph after </article> inside an applet in a hidden article', '<article hidden><applet></article><p>ZQK</p>', false],
    ['a paragraph after a </tr> that ends the cell and the row of a hidden table', '<table hidden><tr><td></tr><p>ZQK</p>', true],
    ['a paragraph after a </tr> that a nested table keeps from the outer row (control)', '<table hidden><tr><td><table></tr><p>ZQK</p>', false],
    ['a paragraph after the template, the object and the div all ended (control)', '<div hidden><template></div></template></div><p>ZQK</p>', true],
    ['a paragraph after the object and the div ended (control)', '<div hidden><object></div></object></div><p>ZQK</p>', true],
    ['a paragraph after a closed template in a hidden div (control)', '<div hidden><template></template></div><p>ZQK</p>', true],
    ['a paragraph after </div> that closes an open paragraph (control)', '<div hidden><p>x</div><p>ZQK</p>', true],
    ['a paragraph after </section> across a div and a span (control)', '<section hidden><div><span></section><p>ZQK</p>', true],
    ['a paragraph after the cell, the row, the table and the div ended (control)', '<div hidden><table><tr><td></div></td></tr></table></div><p>ZQK</p>', true],
    ['a paragraph after </div> across a cell written outside a table (control)', '<div hidden><td></div><p>ZQK</p>', true],
    ['a paragraph after </div> across a header cell written outside a table (control)', '<div hidden><th></div><p>ZQK</p>', true],
    ['a paragraph after </div> across a caption written outside a table (control)', '<div hidden><caption></div><p>ZQK</p>', true],
    ['text after </div> across a cell that a browser opens after closing the div (control)', '<table><tr><td>x<div hidden><td></div>ZQK</td></tr></table>', true],
    ['text after </div> across a header cell that a browser opens after closing the div (control)', '<table><tr><td>x<div hidden><th></div>ZQK</td></tr></table>', true],
    ['text after </div> across a cell opened in a div in a row (control)', '<table><tr><div hidden><td></div>ZQK</td></tr></table>', true],
    ['text after </div> across a caption that a browser opens after closing the div (control)', '<table><tr><td>x<div hidden><caption></div>ZQK</td></tr></table>', true],
    ['a paragraph after </div> across a second cell of a table in a hidden div', '<div hidden><table><tr><td><span><td></div><p>ZQK</p>', false],
  ];
  for (const [name, body, shows] of cases) {
    it(`${shows ? 'reads' : 'leaves out'} ${name}`, () => {
      assert.equal(sees(compare(body, '# T\n')), shows);
    });
  }
});

describe('O1, Markdown side: an end tag in a raw HTML block a scope-bounding element keeps from closing', () => {
  // [name, Markdown, the browser shows ZQK]
  const cases: [string, string, boolean][] = [
    ['a paragraph after </div> inside a template in a hidden div', '# T\n\n<div hidden>\n\n<template>\n\n</div>\n\nZQK tail\n', false],
    ['a paragraph after </div> inside an object in a hidden div', '# T\n\n<div hidden>\n\n<object>\n\n</div>\n\nZQK tail\n', false],
    ['a paragraph after </details> inside a marquee in hidden details', '# T\n\n<details hidden>\n\n<marquee>\n\n</details>\n\nZQK tail\n', false],
    ['a paragraph after </section> inside an applet in a hidden section', '# T\n\n<section hidden>\n\n<applet>\n\n</section>\n\nZQK tail\n', false],
    ['a paragraph after </div> inside a template in a blockquote', '# T\n\n> <div hidden>\n>\n> <template>\n>\n> </div>\n\nZQK tail\n', false],
    ['a paragraph after </div> inside a cell in a hidden div', '# T\n\n<div hidden>\n\n<table><tr><td>\n\n</div>\n\nZQK tail\n', false],
    ['a paragraph after a </tr> that ends the cell and the row of a hidden table', '# T\n\n<table hidden><tr><td>\n\n</tr>\n\nZQK tail\n', true],
    ['a paragraph after a </tr> that a nested table keeps from the outer row (control)', '# T\n\n<table hidden><tr><td>\n\n<table><tr><td>\n\n</tr>\n\nZQK tail\n', false],
    ['a paragraph after both divs ended (control)', '# T\n\n<div hidden>\n\n<div>\n\n</div>\n\n</div>\n\nZQK tail\n', true],
    ['a paragraph after the hidden div ended (control)', '# T\n\n<div hidden>\n\n</div>\n\nZQK tail\n', true],
    ['a paragraph after </div> across a cell written outside a table (control)', '# T\n\n<div hidden>\n\n<td>\n\n</div>\n\nZQK tail\n', true],
    ['text after </div> across a cell that a browser opens after closing the div (control)', '# T\n\n<table><tr><td>x<div hidden><td></div>ZQK</td></tr></table>\n', true],
  ];
  for (const [name, md, shows] of cases) {
    it(`${shows ? 'reads' : 'leaves out'} ${name}`, () => {
      assert.equal(sees(compare('', md)), shows);
    });
  }

  it('passes a page that keeps the paragraph after the cell end tag in front of the hidden table', () => {
    const r = compare('<p>ZQK tail</p>', '# T\n\n<table hidden><tr><td>\n\n</tr>\n\nZQK tail\n');
    assert.equal(r.summary.exitCode, 0, JSON.stringify(r.findings.map((f) => f.code)));
  });
});

describe('S1: a deep path is shown short', () => {
  const deep = (n: number, inner: string): string => '<div>'.repeat(n) + inner + '</div>'.repeat(n);
  const pathOfMissing = (body: string): string | undefined => compare(body, '# T\n').findings.find((f) => f.code === 'BLOCK_MISSING')?.html?.path;

  it('shows the first 8 and the last 16 segments of a path of 42, and the count left out', () => {
    const want = ['main', ...Array<string>(7).fill('div')].join(' > ') + ' > (18 more) > ' + [...Array<string>(15).fill('div'), 'p'].join(' > ');
    assert.equal(pathOfMissing(deep(40, '<p>ZQK</p>')), want);
  });

  it('shortens a path of 26 segments by 2', () => {
    const want = ['main', ...Array<string>(7).fill('div')].join(' > ') + ' > (2 more) > ' + [...Array<string>(15).fill('div'), 'p'].join(' > ');
    assert.equal(pathOfMissing(deep(24, '<p>ZQK</p>')), want);
  });

  it('keeps the segment positions in the shown tail', () => {
    const r = compare(deep(30, '<p>x</p><p>ZQK2</p>'), '# T\n\nx\n');
    const second = r.findings.find((f) => f.code === 'BLOCK_MISSING')?.html?.path ?? '';
    assert.ok(second.endsWith(' > div > p:nth-of-type(2)'), second);
    assert.ok(second.includes(' > (8 more) > '), second);
  });

  it('keeps a path of 25 segments whole (control)', () => {
    assert.equal(pathOfMissing(deep(23, '<p>ZQK</p>')), ['main', ...Array<string>(23).fill('div'), 'p'].join(' > '));
  });

  it('keeps a shallow path as it was (control)', () => {
    assert.equal(pathOfMissing('<section><p>ZQK</p></section>'), 'main > section > p');
  });

  it('keeps the report of 2 000 blocks under 800 wrapper elements under 3 MB', () => {
    const body = '<div>'.repeat(800) + '<p>a</p>'.repeat(2000) + '</div>'.repeat(800);
    const r = compare(body, '# T\n\nx\n');
    assert.equal(r.findings.filter((f) => f.code === 'BLOCK_MISSING').length >= 2000, true);
    const size = renderJson(r).length;
    assert.ok(size < 3_000_000, `report ${size} characters`);
  });
});
