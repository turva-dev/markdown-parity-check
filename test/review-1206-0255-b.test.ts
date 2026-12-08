// Regression tests for release 0.2.55, item B: a template in a table that a raw Markdown block leaves open (K3), and a table
// or a table part inside svg or math (K4).
//
// K3. A raw block such as "<table>", "<template>", "<tr>" leaves the three open. In a browser the tr is read in the
// template's own insertion mode ("in template" switches to the table-body mode), so the row, and every block written
// after it, is part of the template's contents, which the HTML side leaves out. The Markdown side placed what came after
// as a browser places content written while a row is the current node, in front of the last table, with the template
// ignored, so text the browser hides showed (tr, tbody, thead, tfoot, colgroup, with or without an element around the
// tag). placement() now takes the last table that has no template above it.
//
// K4. A tr, td, th, caption, row group or column group in svg or math is an element of that namespace and no part of a
// table. The tree carries no namespace, so the parser records which elements it opened in svg or math (FOREIGN_NODES)
// and the readers ask it: a row of math inside a cell is no row of the table, what a hidden table moves out in front of it
// is not read as table parts when they are foreign, a foreign td after a hidden foreign td nests in it (htmlparser2
// closed the first one), and a </tbody> or </tr> with svg or math open in a cell closes the cell, the row and the implied
// row group as the insertion mode, which did not change when the foreign element opened, reads it.
// Every expectation was read from a real browser's tree builder (DOMParser in the desktop app's built-in browser,
// 2026-12-06), with the Markdown rendered by micromark with GFM and raw HTML, and svg content counted as not shown because
// the tool leaves it out by design (src/html.ts SKIP_TAGS). A test whose name ends in "(control)" is a shape 0.2.54
// already read right; it passes on both builds.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Element, Text, type ParentNode } from 'domhandler';
import { impliedEndPops, parseHtmlDocument } from '../src/endtag.js';
import * as endtag from '../src/endtag.js';
import { extractHtml } from '../src/html.js';
import { extractMarkdown } from '../src/markdown.js';
import { run, type RunOptions, type SourceInput } from '../src/run.js';

const opts: RunOptions = { strict: true, mode: 'offline' };
const src = (body: string): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base: null });
const page = (body: string): string => '<!doctype html><html><head><title>T</title></head><body><main><h1>T</h1>' + body + '</main></body></html>';
const compare = (html: string, md: string) => run(src(page(html)), src(md), opts);
/** Whether the marker word reached the comparison: a finding names it. */
const sees = (r: ReturnType<typeof run>): boolean => JSON.stringify(r.findings).includes('ZQK');

describe('K3: a template in a table that a raw block leaves open', () => {
  // [name, Markdown, the browser shows ZQK]
  const cases: [string, string, boolean][] = [
    ['tr in a template in a table', '# T\n<table>\n<template>\n<tr>\n\nZQK\n', false],
    ['tr in a desc in a template in a table', '# T\n<table>\n<template>\n<desc><tr></desc>\n\nZQK\n', false],
    ['tbody in a template in a table', '# T\n<table>\n<template>\n<tbody>\n\nZQK\n', false],
    ['tbody in a desc in a template in a table', '# T\n<table>\n<template>\n<desc><tbody></desc>\n\nZQK\n', false],
    ['thead in a template in a table', '# T\n<table>\n<template>\n<thead>\n\nZQK\n', false],
    ['thead in a desc in a template in a table', '# T\n<table>\n<template>\n<desc><thead></desc>\n\nZQK\n', false],
    ['tfoot in a template in a table', '# T\n<table>\n<template>\n<tfoot>\n\nZQK\n', false],
    ['tfoot in a desc in a template in a table', '# T\n<table>\n<template>\n<desc><tfoot></desc>\n\nZQK\n', false],
    ['colgroup in a template in a table', '# T\n<table>\n<template>\n<colgroup>\n\nZQK\n', false],
    ['colgroup in a desc in a template in a table', '# T\n<table>\n<template>\n<desc><colgroup></desc>\n\nZQK\n', false],
    ['col in a template in a table (control)', '# T\n<table>\n<template>\n<col>\n\nZQK\n', false],
    ['col in a desc in a template in a table (control)', '# T\n<table>\n<template>\n<desc><col></desc>\n\nZQK\n', false],
    ['td in a template in a table (control)', '# T\n<table>\n<template>\n<td>\n\nZQK\n', false],
    ['td in a desc in a template in a table (control)', '# T\n<table>\n<template>\n<desc><td></desc>\n\nZQK\n', false],
    ['th in a template in a table (control)', '# T\n<table>\n<template>\n<th>\n\nZQK\n', false],
    ['th in a desc in a template in a table (control)', '# T\n<table>\n<template>\n<desc><th></desc>\n\nZQK\n', false],
    ['caption in a template in a table (control)', '# T\n<table>\n<template>\n<caption>\n\nZQK\n', false],
    ['caption in a desc in a template in a table (control)', '# T\n<table>\n<template>\n<desc><caption></desc>\n\nZQK\n', false],
    ['table in a template in a table (control)', '# T\n<table>\n<template>\n<table>\n\nZQK\n', false],
    ['table in a desc in a template in a table (control)', '# T\n<table>\n<template>\n<desc><table></desc>\n\nZQK\n', false],
    ['tr in a template that a later raw block closes (control)', '# T\n<table>\n<template>\n<tr>\n\nx\n\n</template>\n\nZQK\n', true],
    ['tr in a template that a later raw block closes with the table (control)', '# T\n<table>\n<template>\n<tr>\n\nx\n\n</template>\n</table>\n\nZQK\n', true],
    ['tr in a template inside a table (control)', '# T\n<table>\n<template>\n<table>\n<tr>\n\nx\n\n</table>\n\nZQK\n', false],
    ['tr in a template with a list after it', '# T\n<table>\n<template>\n<tr>\n\n- ZQK\n', false],
    ['tr in a template with a table after it', '# T\n<table>\n<template>\n<tr>\n\n| a | b |\n|---|---|\n| ZQK | x |\n', false],
    ['tbody in a template that a later raw block closes (control)', '# T\n<table>\n<template>\n<tbody>\n\nx\n\n</template>\n\nZQK\n', true],
    ['tbody in a template that a later raw block closes with the table (control)', '# T\n<table>\n<template>\n<tbody>\n\nx\n\n</template>\n</table>\n\nZQK\n', true],
    ['tbody in a template inside a table (control)', '# T\n<table>\n<template>\n<table>\n<tbody>\n\nx\n\n</table>\n\nZQK\n', false],
    ['tbody in a template with a list after it', '# T\n<table>\n<template>\n<tbody>\n\n- ZQK\n', false],
    ['tbody in a template with a table after it', '# T\n<table>\n<template>\n<tbody>\n\n| a | b |\n|---|---|\n| ZQK | x |\n', false],
    ['tfoot in a template that a later raw block closes (control)', '# T\n<table>\n<template>\n<tfoot>\n\nx\n\n</template>\n\nZQK\n', true],
    ['tfoot in a template that a later raw block closes with the table (control)', '# T\n<table>\n<template>\n<tfoot>\n\nx\n\n</template>\n</table>\n\nZQK\n', true],
    ['tfoot in a template inside a table (control)', '# T\n<table>\n<template>\n<table>\n<tfoot>\n\nx\n\n</table>\n\nZQK\n', false],
    ['tfoot in a template with a list after it', '# T\n<table>\n<template>\n<tfoot>\n\n- ZQK\n', false],
    ['tfoot in a template with a table after it', '# T\n<table>\n<template>\n<tfoot>\n\n| a | b |\n|---|---|\n| ZQK | x |\n', false],
    ['colgroup in a template that a later raw block closes (control)', '# T\n<table>\n<template>\n<colgroup>\n\nx\n\n</template>\n\nZQK\n', true],
    ['colgroup in a template that a later raw block closes with the table (control)', '# T\n<table>\n<template>\n<colgroup>\n\nx\n\n</template>\n</table>\n\nZQK\n', true],
    ['colgroup in a template inside a table (control)', '# T\n<table>\n<template>\n<table>\n<colgroup>\n\nx\n\n</table>\n\nZQK\n', false],
    ['colgroup in a template with a list after it', '# T\n<table>\n<template>\n<colgroup>\n\n- ZQK\n', false],
    ['colgroup in a template with a table after it', '# T\n<table>\n<template>\n<colgroup>\n\n| a | b |\n|---|---|\n| ZQK | x |\n', false],
    ['td in a template that a later raw block closes (control)', '# T\n<table>\n<template>\n<td>\n\nx\n\n</template>\n\nZQK\n', true],
    ['td in a template that a later raw block closes with the table (control)', '# T\n<table>\n<template>\n<td>\n\nx\n\n</template>\n</table>\n\nZQK\n', true],
    ['td in a template inside a table (control)', '# T\n<table>\n<template>\n<table>\n<td>\n\nx\n\n</table>\n\nZQK\n', false],
    ['td in a template with a list after it (control)', '# T\n<table>\n<template>\n<td>\n\n- ZQK\n', false],
    ['td in a template with a table after it (control)', '# T\n<table>\n<template>\n<td>\n\n| a | b |\n|---|---|\n| ZQK | x |\n', false],
    ['a row in a template in a row group', '# T\n<table>\n<tbody>\n<template>\n<tr>\n\nZQK\n', false],
    ['a cell in a template in a row (control)', '# T\n<table>\n<tr>\n<template>\n<td>\n\nZQK\n', false],
    ['a row in a template in a cell', '# T\n<table>\n<tr>\n<td>\n<template>\n<tr>\n\nZQK\n', false],
    ['a row in a template in a hidden table', '# T\n<table hidden>\n<template>\n<tr>\n\nZQK\n', false],
    ['a row in a template outside a table (control)', '# T\n<template>\n<tr>\n\nZQK\n', false],
    ['a row in a table in a template (control)', '# T\n<template>\n<table>\n<tr>\n\nZQK\n', false],
    ['text after a table in a template that a raw block closes (control)', '# T\n<template>\n<table>\n<tr>\n\nx\n\n</table>\n</template>\n\nZQK\n', true],
  ];
  for (const [name, md, shows] of cases) {
    it(`${shows ? 'reads' : 'leaves out'} ${name}`, () => {
      assert.equal(sees(compare('', md)), shows);
    });
  }

  it('leaves out everything a template holds when the Markdown shape of gmd2-210 opens one in a row', () => {
    // From the 0.2.54 release truth set (gmd2-210): a template opened in a cell, a desc and a colgroup after it.
    const md = '# T\n\n# ZQAA\n\n<table><tr>ZQBA <td>ZQCA \n\n1. <details><abbr hidden>ZQDA <template>ZQEA <strike><th>ZQFA <summary>ZQGA \n   ZQHA ZQIA\n   <section><em>ZQJA \n2. <div><desc><colgroup></dl>ZQKA </desc>\n\n   ZQLA ZQMA\n3. ### ZQNA\n\n<dl hidden></section>ZQOA \n\nZQZZ tail\n';
    const found = JSON.stringify(compare('', md).findings);
    for (const m of ['ZQAA', 'ZQBA', 'ZQCA']) assert.ok(found.includes(m), m);
    for (const m of ['ZQDA', 'ZQEA', 'ZQFA', 'ZQGA', 'ZQHA', 'ZQIA', 'ZQJA', 'ZQKA', 'ZQLA', 'ZQMA', 'ZQNA', 'ZQOA', 'ZQZZ']) assert.ok(!found.includes(m), m);
  });
});

describe('K4: a table or a table part in svg or math, HTML side', () => {
  // [name, page body, the browser shows ZQK]
  const cases: [string, string, boolean][] = [
    ['tr start tag in svg in a row (round 5 shape) (control)', '<table><tr><svg><tr>x<tr>ZQK', false],
    ['tbody start tag in svg in a row (round 5 shape) (control)', '<table><tr><svg><tbody>x<tr>ZQK', false],
    ['thead start tag in svg in a row (round 5 shape) (control)', '<table><tr><svg><thead>x<tr>ZQK', false],
    ['tfoot start tag in svg in a row (round 5 shape) (control)', '<table><tr><svg><tfoot>x<tr>ZQK', false],
    ['colgroup start tag in svg in a row (round 5 shape) (control)', '<table><tr><svg><colgroup>x<tr>ZQK', false],
    ['col start tag in svg in a row (round 5 shape) (control)', '<table><tr><svg><col>x<tr>ZQK', false],
    ['td start tag in svg in a row (round 5 shape) (control)', '<table><tr><svg><td>x<tr>ZQK', false],
    ['th start tag in svg in a row (round 5 shape) (control)', '<table><tr><svg><th>x<tr>ZQK', false],
    ['caption start tag in svg in a row (round 5 shape) (control)', '<table><tr><svg><caption>x<tr>ZQK', false],
    ['table start tag in svg in a row (round 5 shape) (control)', '<table><tr><svg><table>x<tr>ZQK', true],
    ['tr start tag in math in a row (round 5 shape) (control)', '<table><tr><math><tr>x<tr>ZQK', true],
    ['tbody start tag in math in a row (round 5 shape) (control)', '<table><tr><math><tbody>x<tr>ZQK', true],
    ['thead start tag in math in a row (round 5 shape) (control)', '<table><tr><math><thead>x<tr>ZQK', true],
    ['tfoot start tag in math in a row (round 5 shape) (control)', '<table><tr><math><tfoot>x<tr>ZQK', true],
    ['colgroup start tag in math in a row (round 5 shape) (control)', '<table><tr><math><colgroup>x<tr>ZQK', true],
    ['col start tag in math in a row (round 5 shape) (control)', '<table><tr><math><col>x<tr>ZQK', true],
    ['td start tag in math in a row (round 5 shape) (control)', '<table><tr><math><td>x<tr>ZQK', true],
    ['th start tag in math in a row (round 5 shape) (control)', '<table><tr><math><th>x<tr>ZQK', true],
    ['caption start tag in math in a row (round 5 shape) (control)', '<table><tr><math><caption>x<tr>ZQK', true],
    ['table start tag in math in a row (round 5 shape) (control)', '<table><tr><math><table>x<tr>ZQK', true],
    ['tr in math in a hidden table', '<table hidden>a<math><tr>ZQK</math>', true],
    ['tr in math in a hidden table, text after the math (control)', '<table hidden>a<math><tr>x</math>ZQK', true],
    ['tr in math in a hidden row (control)', '<table><tr hidden><math><tr>ZQK', true],
    ['tr in math in a hidden row group (control)', '<table><tbody hidden><math><g><tr>ZQK', true],
    ['td in math in a hidden table', '<table hidden>a<math><td>ZQK</math>', true],
    ['td in math in a hidden table, text after the math (control)', '<table hidden>a<math><td>x</math>ZQK', true],
    ['td in math in a hidden row (control)', '<table><tr hidden><math><td>ZQK', true],
    ['td in math in a hidden row group (control)', '<table><tbody hidden><math><g><td>ZQK', true],
    ['th in math in a hidden table', '<table hidden>a<math><th>ZQK</math>', true],
    ['th in math in a hidden table, text after the math (control)', '<table hidden>a<math><th>x</math>ZQK', true],
    ['th in math in a hidden row (control)', '<table><tr hidden><math><th>ZQK', true],
    ['th in math in a hidden row group (control)', '<table><tbody hidden><math><g><th>ZQK', true],
    ['tbody in math in a hidden table', '<table hidden>a<math><tbody>ZQK</math>', true],
    ['tbody in math in a hidden table, text after the math (control)', '<table hidden>a<math><tbody>x</math>ZQK', true],
    ['tbody in math in a hidden row (control)', '<table><tr hidden><math><tbody>ZQK', true],
    ['tbody in math in a hidden row group (control)', '<table><tbody hidden><math><g><tbody>ZQK', true],
    ['thead in math in a hidden table', '<table hidden>a<math><thead>ZQK</math>', true],
    ['thead in math in a hidden table, text after the math (control)', '<table hidden>a<math><thead>x</math>ZQK', true],
    ['thead in math in a hidden row (control)', '<table><tr hidden><math><thead>ZQK', true],
    ['thead in math in a hidden row group (control)', '<table><tbody hidden><math><g><thead>ZQK', true],
    ['tfoot in math in a hidden table', '<table hidden>a<math><tfoot>ZQK</math>', true],
    ['tfoot in math in a hidden table, text after the math (control)', '<table hidden>a<math><tfoot>x</math>ZQK', true],
    ['tfoot in math in a hidden row (control)', '<table><tr hidden><math><tfoot>ZQK', true],
    ['tfoot in math in a hidden row group (control)', '<table><tbody hidden><math><g><tfoot>ZQK', true],
    ['caption in math in a hidden table', '<table hidden>a<math><caption>ZQK</math>', true],
    ['caption in math in a hidden table, text after the math (control)', '<table hidden>a<math><caption>x</math>ZQK', true],
    ['caption in math in a hidden row (control)', '<table><tr hidden><math><caption>ZQK', true],
    ['caption in math in a hidden row group (control)', '<table><tbody hidden><math><g><caption>ZQK', true],
    ['colgroup in math in a hidden table', '<table hidden>a<math><colgroup>ZQK</math>', true],
    ['colgroup in math in a hidden table, text after the math (control)', '<table hidden>a<math><colgroup>x</math>ZQK', true],
    ['colgroup in math in a hidden row (control)', '<table><tr hidden><math><colgroup>ZQK', true],
    ['colgroup in math in a hidden row group (control)', '<table><tbody hidden><math><g><colgroup>ZQK', true],
    ['col in math in a hidden table (control)', '<table hidden>a<math><col>ZQK</math>', true],
    ['col in math in a hidden table, text after the math (control)', '<table hidden>a<math><col>x</math>ZQK', true],
    ['col in math in a hidden row (control)', '<table><tr hidden><math><col>ZQK', true],
    ['col in math in a hidden row group (control)', '<table><tbody hidden><math><g><col>ZQK', true],
    ['a second td in math after a hidden one', '<div><math><td hidden>a<td>ZQK</math></div>', false],
    ['a second td in math in a hidden table after a hidden one (control)', '<table hidden><math><td hidden>a<td>ZQK', false],
    ['a second td in svg after a hidden one, text after the svg (control)', '<div><svg><td hidden>a<td>x</svg>ZQK</div>', true],
    ['a second td in math after a hidden one, text after the math (control)', '<div><math><td hidden>a<td>x</math>ZQK</div>', true],
    ['a second th in math after a hidden one', '<div><math><th hidden>a<th>ZQK</math></div>', false],
    ['a second th in math in a hidden table after a hidden one (control)', '<table hidden><math><th hidden>a<th>ZQK', false],
    ['a second th in svg after a hidden one, text after the svg (control)', '<div><svg><th hidden>a<th>x</svg>ZQK</div>', true],
    ['a second th in math after a hidden one, text after the math (control)', '<div><math><th hidden>a<th>x</math>ZQK</div>', true],
    ['a second tr in math after a hidden one', '<div><math><tr hidden>a<tr>ZQK</math></div>', false],
    ['a second tr in math in a hidden table after a hidden one (control)', '<table hidden><math><tr hidden>a<tr>ZQK', false],
    ['a second tr in svg after a hidden one, text after the svg (control)', '<div><svg><tr hidden>a<tr>x</svg>ZQK</div>', true],
    ['a second tr in math after a hidden one, text after the math (control)', '<div><math><tr hidden>a<tr>x</math>ZQK</div>', true],
    ['a second a in math after a hidden one', '<div><math><a hidden>x<a>ZQK</math></div>', false],
    ['a second a in svg after a hidden one, text after the svg (control)', '<div><svg><a hidden>x<a>y</svg>ZQK</div>', true],
    ['a td in a hidden td in math in a cell', '<table><tr><td>a<math><td hidden>b<td>ZQK</math></td></tr></table>', false],
    ['a tr end tag after a row of math (control)', '<div><math><tr hidden>a</tr>ZQK</math></div>', true],
    ['a td end tag after a cell of math (control)', '<div><math><td hidden>a</td>ZQK</math></div>', true],
    ['a tbody end tag with <svg> open in a hidden cell', '<table><tr><td hidden><svg></tbody>ZQK', true],
    ['a tbody end tag with <svg> open in a hidden table', '<table hidden><td><svg></tbody>ZQK', true],
    ['a tbody end tag with <math> open in a hidden cell', '<table><tr><td hidden><math></tbody>ZQK', true],
    ['a tbody end tag with <math> open in a hidden table', '<table hidden><td><math></tbody>ZQK', true],
    ['a tbody end tag with <svg><g> open in a hidden cell', '<table><tr><td hidden><svg><g></tbody>ZQK', true],
    ['a tbody end tag with <svg><g> open in a hidden table', '<table hidden><td><svg><g></tbody>ZQK', true],
    ['a tbody end tag with <math><mi> open in a hidden cell', '<table><tr><td hidden><math><mi></tbody>ZQK', true],
    ['a tbody end tag with <math><mi> open in a hidden table', '<table hidden><td><math><mi></tbody>ZQK', true],
    ['a tbody end tag with <svg><foreignObject> open in a hidden cell', '<table><tr><td hidden><svg><foreignObject></tbody>ZQK', true],
    ['a tbody end tag with <svg><foreignObject> open in a hidden table', '<table hidden><td><svg><foreignObject></tbody>ZQK', true],
    ['a tr end tag with <svg> open in a hidden cell (control)', '<table><tr><td hidden><svg></tr>ZQK', true],
    ['a tr end tag with <svg> open in a hidden table', '<table hidden><td><svg></tr>ZQK', true],
    ['a tr end tag with <math> open in a hidden cell (control)', '<table><tr><td hidden><math></tr>ZQK', true],
    ['a tr end tag with <math> open in a hidden table', '<table hidden><td><math></tr>ZQK', true],
    ['a tr end tag with <svg><g> open in a hidden cell (control)', '<table><tr><td hidden><svg><g></tr>ZQK', true],
    ['a tr end tag with <svg><g> open in a hidden table', '<table hidden><td><svg><g></tr>ZQK', true],
    ['a tr end tag with <math><mi> open in a hidden cell (control)', '<table><tr><td hidden><math><mi></tr>ZQK', true],
    ['a tr end tag with <math><mi> open in a hidden table', '<table hidden><td><math><mi></tr>ZQK', true],
    ['a tr end tag with <svg><foreignObject> open in a hidden cell (control)', '<table><tr><td hidden><svg><foreignObject></tr>ZQK', true],
    ['a tr end tag with <svg><foreignObject> open in a hidden table', '<table hidden><td><svg><foreignObject></tr>ZQK', true],
    ['a tbody end tag with an explicit row group and svg open (control)', '<table><tbody><tr><td hidden><svg></tbody>ZQK', true],
    ['a tbody end tag of a tbody in math (control)', '<div hidden><math><tbody>a</tbody>ZQK</math></div>', false],
    ['a tbody end tag in a mi of a hidden cell', '<table><tr><td hidden><math><mi></tbody>ZQK', true],
  ];
  for (const [name, body, shows] of cases) {
    it(`${shows ? 'reads' : 'leaves out'} ${name}`, () => {
      assert.equal(sees(compare(body, '# T\n')), shows);
    });
  }

  const cells = (body: string): string[][] | undefined => extractHtml(page(body)).blocks.find((b) => b.type === 'table')?.cells;
  it('reads a row of math in a cell as no row of the table', () => {
    assert.deepEqual(cells('<table><tr><td>a<math><tr><td>b</td></tr></math></td><td>c</td></tr></table>'), [['ab', 'c']]);
  });
  it('reads a hidden row of math in a cell as hidden content of the cell (control)', () => {
    assert.deepEqual(cells('<table><tr><td>a<math><tr hidden><td>b</td></tr></math></td><td>c</td></tr></table>'), [['a', 'c']]);
  });
  it('reads a mi in a cell as part of the cell (control)', () => {
    assert.deepEqual(cells('<table><tr><td>a<math><mi>b</mi></math></td><td>c</td></tr></table>'), [['ab', 'c']]);
  });
  it('leaves the content of svg in a cell out, as it does by design (control)', () => {
    assert.deepEqual(cells('<table><tr><td>a<svg><tr><td>b</td></tr></svg></td><td>c</td></tr></table>'), [['a', 'c']]);
  });
});

describe('K4: a table or a table part in svg or math, Markdown raw blocks', () => {
  // [name, Markdown, the browser shows ZQK]
  const cases: [string, string, boolean][] = [
    ['tr in math in a hidden table, raw blocks (control)', '# T\n\n<table hidden>\n<math>\n<tr>\n\nZQK\n', true],
    ['tr in math in a hidden table, text in the block', '# T\n\n<table hidden>\n<math>\n<tr>\nZQK\n', true],
    ['tr in math in a hidden row, raw blocks (control)', '# T\n\n<table>\n<tr hidden>\n<math>\n<tr>\n\nZQK\n', true],
    ['td in math in a hidden table, raw blocks (control)', '# T\n\n<table hidden>\n<math>\n<td>\n\nZQK\n', true],
    ['td in math in a hidden table, text in the block', '# T\n\n<table hidden>\n<math>\n<td>\nZQK\n', true],
    ['td in math in a hidden row, raw blocks (control)', '# T\n\n<table>\n<tr hidden>\n<math>\n<td>\n\nZQK\n', true],
    ['th in math in a hidden table, raw blocks (control)', '# T\n\n<table hidden>\n<math>\n<th>\n\nZQK\n', true],
    ['th in math in a hidden table, text in the block', '# T\n\n<table hidden>\n<math>\n<th>\nZQK\n', true],
    ['th in math in a hidden row, raw blocks (control)', '# T\n\n<table>\n<tr hidden>\n<math>\n<th>\n\nZQK\n', true],
    ['tbody in math in a hidden table, raw blocks (control)', '# T\n\n<table hidden>\n<math>\n<tbody>\n\nZQK\n', true],
    ['tbody in math in a hidden table, text in the block', '# T\n\n<table hidden>\n<math>\n<tbody>\nZQK\n', true],
    ['tbody in math in a hidden row, raw blocks (control)', '# T\n\n<table>\n<tr hidden>\n<math>\n<tbody>\n\nZQK\n', true],
    ['caption in math in a hidden table, raw blocks (control)', '# T\n\n<table hidden>\n<math>\n<caption>\n\nZQK\n', true],
    ['caption in math in a hidden table, text in the block', '# T\n\n<table hidden>\n<math>\n<caption>\nZQK\n', true],
    ['caption in math in a hidden row, raw blocks (control)', '# T\n\n<table>\n<tr hidden>\n<math>\n<caption>\n\nZQK\n', true],
    ['colgroup in math in a hidden table, raw blocks (control)', '# T\n\n<table hidden>\n<math>\n<colgroup>\n\nZQK\n', true],
    ['colgroup in math in a hidden table, text in the block', '# T\n\n<table hidden>\n<math>\n<colgroup>\nZQK\n', true],
    ['colgroup in math in a hidden row, raw blocks (control)', '# T\n\n<table>\n<tr hidden>\n<math>\n<colgroup>\n\nZQK\n', true],
    ['a second td in math after a hidden one, in a raw block', '# T\n\n<div>\n<math>\n<td hidden>\n<td>\nZQK\n', false],
    ['a second td in math after a hidden one, in two raw blocks', '# T\n\n<div>\n<math>\n<td hidden>\n\n<td>\nZQK\n', false],
    ['a second td in math after a hidden one, then a paragraph (control)', '# T\n\n<div>\n<math>\n<td hidden>\n<td>\n\nZQK\n', true],
    ['a second tr in math after a hidden one, in a raw block', '# T\n\n<div>\n<math>\n<tr hidden>\n<tr>\nZQK\n', false],
    ['a second tr in math after a hidden one, in two raw blocks', '# T\n\n<div>\n<math>\n<tr hidden>\n\n<tr>\nZQK\n', false],
    ['a second tr in math after a hidden one, then a paragraph (control)', '# T\n\n<div>\n<math>\n<tr hidden>\n<tr>\n\nZQK\n', true],
    ['a tbody end tag with svg open in a hidden cell, raw blocks', '# T\n\n<table>\n<tr>\n<td hidden>\n<svg>\n</tbody>\n\nZQK\n', true],
    ['a tbody end tag with math open in a hidden cell, raw blocks', '# T\n\n<table>\n<tr>\n<td hidden>\n<math>\n</tbody>\n\nZQK\n', true],
    ['a tr end tag with svg open in a hidden cell, raw blocks (control)', '# T\n\n<table>\n<tr>\n<td hidden>\n<svg>\n</tr>\n\nZQK\n', true],
    ['a tr end tag with math open in a hidden cell, raw blocks (control)', '# T\n\n<table>\n<tr>\n<td hidden>\n<math>\n</tr>\n\nZQK\n', true],
  ];
  for (const [name, md, shows] of cases) {
    it(`${shows ? 'reads' : 'leaves out'} ${name}`, () => {
      assert.equal(sees(compare('', md)), shows);
    });
  }
});

describe('the parser itself, item B', () => {
  // FOREIGN_NODES is new in 0.2.55; read through the namespace, the file compiles against 0.2.54 too.
  const foreignNodes = (endtag as unknown as { FOREIGN_NODES?: WeakSet<object> }).FOREIGN_NODES;
  const find = (n: ParentNode, name: string): Element | null => {
    for (const c of n.children) {
      if (c instanceof Element) {
        if (c.name === name) return c;
        const f = find(c, name);
        if (f !== null) return f;
      }
    }
    return null;
  };
  it('records the elements opened in svg or math, and no other', () => {
    const doc = parseHtmlDocument('<body><div><math><tr><td>x</td></tr></math><svg><desc><p>y</p></desc></svg><table><tr><td>z', {}, true);
    assert.ok(foreignNodes?.has(find(doc, 'math')!));
    assert.ok(foreignNodes?.has(find(doc, 'tr')!), 'the tr in math');
    assert.ok(foreignNodes?.has(find(doc, 'desc')!));
    assert.ok(!foreignNodes?.has(find(doc, 'p')!), 'a p in a desc is HTML');
    assert.ok(!foreignNodes?.has(find(doc, 'div')!));
    assert.ok(!foreignNodes?.has(find(doc, 'table')!));
  });
  it('nests a td after a td in math and a tr after a tr, where htmlparser2 closes the first', () => {
    const doc = parseHtmlDocument('<body><math><td>a<td>b</math>', {}, true);
    const outer = find(doc, 'td')!;
    assert.equal(find(outer, 'td')?.name, 'td');
  });
  const foreignAt = (n: number) => (i: number): number => (i < n ? 2 : 0);
  // The third parameter is new in 0.2.55; the cast lets the file compile against 0.2.54, where the call ignores it.
  const implied = impliedEndPops as (open: readonly string[], name: string, foreignAt?: (i: number) => number) => number | null;
  it('counts the elements an end tag pops with svg or math open', () => {
    assert.equal(implied(['svg', 'td', 'tr', 'table'], 'tbody', foreignAt(1)), 3);
    assert.equal(implied(['g', 'svg', 'td', 'table'], 'tr', foreignAt(2)), 3);
    assert.equal(implied(['tbody', 'math', 'td', 'tr', 'table'], 'tbody', foreignAt(2)), null);
    assert.equal(implied(['tr', 'math', 'td', 'table'], 'tr', foreignAt(2)), null);
  });
  it('still ignores the end tag where nothing is told of the namespaces (control)', () => {
    assert.equal(impliedEndPops(['svg', 'td', 'tr', 'table'], 'tbody'), null);
    assert.equal(impliedEndPops(['td', 'tr', 'table'], 'tbody'), 2);
  });
});

describe("K4: a table start tag in an integration point of svg or math written in a table (check round 1)", () => {
  // An svg or math written directly in a table, a row group or a row is moved in front of the table while the insertion
  // mode stays the table's. A table or table part start tag read as an HTML tag in its integration point (mtext,
  // foreignObject, desc, annotation-xml with an HTML encoding) is read by that mode: a <table> start tag ends the open
  // table with the svg or math in it, a row or cell start tag closes back to the table context. 0.2.54 left every start
  // tag to htmlparser2 while svg or math was open, so the new table opened inside a hidden div. The first two Markdown
  // inputs are controls from the check round.
  // Read from the browser's tree builder on 2026-12-07, the same way as the rest of this file.
  // [side, input, the markers a browser shows, whether 0.2.54 read it right (control)]
  const cases: ['md' | 'html', string, string[], boolean][] = [
    ["md", "<table>ZQB1\n\n<math><mtext>ZQC1\n\n<div hidden>ZQD1\n\n<table><tr><td>ZQF1</td></tr></table>\n", ["ZQB1","ZQC1","ZQF1"], true],
    ["md", "<table><tbody><tr>ZQB1\n\n<div hidden>ZQC1\n\n<math><mtext>ZQD1\n\n<table><tr><td>ZQF1 ZQG1\n", ["ZQB1","ZQF1","ZQG1"], true],
    ["md", "<table><svg><desc>\n\n<div hidden>ZQA1</div>\n\n<table><tr><td>ZQC1</td></tr></table>\n", ["ZQC1"], false],
    ["md", "<table><tr><td><math><mtext>\n\n<div hidden>ZQA1\n\n<table><tr><td>ZQC1</td></tr></table>\n\nZQD1\n", [], true],
    ["md", "<table><caption><math><mtext>\n\n<div hidden>ZQA1\n\n<table><tr><td>ZQC1</td></tr></table>\n\nZQD1\n", [], true],
    ["md", "<table><math><mi>\n\n<div hidden>ZQA1\n\n<table><tr><td>ZQC1</td></tr></table>\n\nZQD1\n", ["ZQC1","ZQD1"], false],

    ["html", "<table>ZQB1<math><mtext>ZQC1<div hidden>ZQD1<table><tr><td>ZQF1</td></tr></table>", ["ZQB1","ZQC1","ZQF1"], false],
    ["html", "<table><tbody><tr>ZQB1<div hidden>ZQC1<math><mtext>ZQD1<table><tr><td>ZQF1 ZQG1", ["ZQB1","ZQF1","ZQG1"], false],
    ["html", "<table><tr><td><math><mtext><div hidden>ZQA1<table><tr><td>ZQH1</td></tr></table></div></mtext></math>ZQI1</td></tr></table>", ["ZQI1"], true],
    ["html", "<table><math><mtext><div hidden>ZQA1<tr><td>ZQB1</td></tr></table>", ["ZQB1"], false],
    ["html", "<table><svg><foreignObject><span hidden>ZQA1<td>ZQB1</td></table>", ["ZQB1"], false],
    ["html", "<table><svg><desc><span hidden>ZQA1<tbody><tr><td>ZQB1</td></tr></table>", ["ZQB1"], false],
    ["html", "<table><math><annotation-xml encoding=\"text/html\"><span hidden>ZQA1<table><tr><td>ZQB1</table>", ["ZQB1"], false],
    ["html", "<table><caption><math><mtext><span hidden>ZQA1<table><tr><td>ZQB1</table>ZQC1</caption></table>", [], true],
    ["html", "<table><math><mi><span hidden>ZQA1<table><tr><td>ZQB1</table>", ["ZQB1"], false],
    ["html", "<table><tr><math><mtext><p hidden>ZQA1<td>ZQB1</td></tr></table>ZQC1", ["ZQB1","ZQC1"], false],
    ["html", "<table><tbody><svg><foreignObject><div hidden>ZQA1<tr><td>ZQB1</td></tr></tbody></table>", ["ZQB1"], false],
    ["html", "<table><template><math><mtext><div hidden>ZQA1<table><tr><td>ZQB1</table></template></table>ZQC1", ["ZQC1"], true],
    ["html", "<table><math><mtext><table><tr><td><span hidden>ZQA1<table><tr><td>ZQB1</table></table>ZQC1", ["ZQC1"], true],
  ];
  for (const [side, input, expected, control] of cases) {
    it(`${side} ${JSON.stringify(input)}${control ? ' (control)' : ''}`, () => {
      const blocks = side === 'md' ? extractMarkdown(input).blocks : extractHtml(page(input)).blocks;
      const text = JSON.stringify(blocks);
      const markers = (input.match(/ZQ[A-Z]+[0-9]+/g) ?? []).filter((k, i, all) => all.indexOf(k) === i && text.includes(k)).sort();
      assert.deepEqual(markers, expected);
    });
  }
});

describe("K4: a table start tag in an integration point of svg or math in a cell, a caption, a column group or a nested table (check round 2)", () => {
  // The rule of check round 1 covered an svg or math written directly in a table, a row group or a row. The same shapes
  // in a cell, a caption or a column group, and a table opened inside the integration point, lost the text a browser
  // shows: a table part's start tag there closes the cell or caption with
  // the math in it, a column group is already closed by the text, and the nested table sets the mode as any table does.
  // A <table> start tag in an integration point inside a cell opens inside it, and a paragraph outside the math stays open.
  // Read from the browser's tree builder on 2026-12-07, the same way as the rest of this file.
  // [side, input, the markers a browser shows, whether 0.2.54 read it right (control)]
  const cases: ['md' | 'html', string, string[], boolean][] = [
    ["md", "<table><tr><td>\n\n<math><mtext>\n\n<div hidden>ZQA1\n\n<td>ZQB1\n", ["ZQB1"], true],
    ["md", "<table><tr><td>\n\n<math><mtext>\n\n<div hidden>ZQA1\n\n<tr><td>ZQB1\n", ["ZQB1"], true],
    ["md", "<table><caption>\n\n<math><mtext>\n\n<div hidden>ZQA1\n\n<tr><td>ZQB1\n", ["ZQB1"], true],
    ["md", "<table><tr><td>\n\n<math><mtext>\n\n<div hidden>ZQA1\n\n<table><tr><td>ZQB1\n\nZQC1\n", [], true],
    ["md", "<table><tr><td>\n\n<svg><desc>\n\n<div hidden>ZQA1\n\n<td>ZQB1\n", ["ZQB1"], true],
    ["md", "<table><tr><td>\n\nZQD1 <math><mtext> ZQE1\n\n<div hidden>ZQA1\n\n<td>ZQB1\n", ["ZQB1","ZQD1","ZQE1"], true],
    ["md", "<table><colgroup>\n\nZQD1 <math><mtext>\n\n<div hidden>ZQA1\n\n<td>ZQB1\n\n</table>\n\nZQC1\n", ["ZQB1","ZQC1","ZQD1"], true],
    ["md", "<table><colgroup>\n\nZQD1 <math><mtext>\n\n<div hidden>ZQA1\n\n<table>ZQB1\n\n</table>\n\nZQC1\n", ["ZQB1","ZQC1","ZQD1"], true],
    ["md", "<table><tr><td>\n\nZQD1 <math><mtext>\n\n<table>\n\n<div hidden>ZQA1\n\n<tr>ZQB1\n\n</table>\n\nZQC1\n", ["ZQB1","ZQC1","ZQD1"], true],
    ["md", "<table><tr><td>\n\nZQD1 <math><mtext>\n\n<table>\n\n<div hidden>ZQA1\n\n<table>ZQB1\n\n</table>\n\nZQC1\n", ["ZQB1","ZQC1","ZQD1"], true],
    ["html", "<table><colgroup><math><mtext><div hidden>ZQA1<td>ZQB1</td></table>ZQC1", ["ZQB1","ZQC1"], false],
    ["html", "<table><tr><td><math><mtext><table><div hidden>ZQA1<tr><td>ZQB1</table>ZQC1</td></tr></table>", ["ZQB1","ZQC1"], false],
    ["html", "<p>ZQA1<math><mtext><span hidden>ZQB1<table><tr><td>ZQC1</table></span></mtext></math>ZQD1</p>", ["ZQA1","ZQD1"], true],
    ["html", "<div hidden><p>ZQA1<math><mtext><p>ZQB1<table><tr><td>ZQC1</table>ZQD1</mtext></math></p></div>ZQE1", ["ZQE1"], true],
    ["html", "<table><tr><td><math><mtext><span hidden>ZQA1<td>ZQB1</td></tr></table>", ["ZQB1"], false],
    ["html", "<table><caption><svg><foreignObject><span hidden>ZQA1<tr><td>ZQB1</table>", ["ZQB1"], false],
  ];
  for (const [side, input, expected, control] of cases) {
    it(`${side} ${JSON.stringify(input)}${control ? ' (control)' : ''}`, () => {
      const blocks = side === 'md' ? extractMarkdown(input).blocks : extractHtml(page(input)).blocks;
      const text = JSON.stringify(blocks);
      const markers = (input.match(/ZQ[A-Z]+[0-9]+/g) ?? []).filter((k, i, all) => all.indexOf(k) === i && text.includes(k)).sort();
      assert.deepEqual(markers, expected);
    });
  }
});

describe("K4: a </p> or </br> end tag in svg or math (check round 3)", () => {
  // In foreign content a browser reads a </p> or </br> end tag by leaving the svg or math, up to the nearest HTML
  // element or integration point, and reading the tag there. A table part written after it belongs to the table around
  // the svg or math again: in "<table hidden><math></p><td>" the cell is in the hidden table.
  // Read from the browser's tree builder on 2026-12-07, the same way as the rest of this file.
  // [side, input, the markers a browser shows, whether 0.2.54 read it right (control)]
  const cases: ['md' | 'html', string, string[], boolean][] = [
    ["html", "<table hidden><math></p><td>ZQH1 ", [], true],
    ["html", "<table hidden><math></br><td>ZQH2 ", [], true],
    ["html", "<table hidden><svg></p><td>ZQH3 ", [], true],
    ["html", "<table hidden><svg></br><td>ZQH4 ", [], true],
    ["html", "<table hidden>ZQH5 <math></p>ZQH6 <td>ZQH7 ", ["ZQH5","ZQH6"], true],
    ["html", "<table hidden><math><mi></p><td>ZQH8 ", [], true],
    ["html", "<table hidden><math><mtext><b></p><td>ZQH9 ", [], true],
    ["html", "<table hidden><tr><td><math></p><td>ZQH10 ", [], true],
    ["html", "<table hidden><math><annotation-xml encoding=\"text/html\"></p><td>ZQH11 ", [], true],
    ["html", "<div hidden><math></p>ZQH12 </div>ZQH13 ", ["ZQH13"], true],
    ["html", "<p hidden><math></p>ZQH14 ", ["ZQH14"], true],
    ["html", "<p hidden><svg></br>ZQH15 ", [], true],
    ["html", "<math></br>ZQH16 <mi>ZQH17 ", ["ZQH16","ZQH17"], true],
    ["html", "<table hidden><math><svg></p><td>ZQH21 ", [], true],
    ["html", "<span hidden><svg><desc></p>ZQH22 </span>ZQH23 ", [], true],
    ["html", "<table hidden><caption><math></p><td>ZQH24 ", [], true],
    ["html", "<table hidden><math></P><td>ZQH25 ", [], true],
  ];
  for (const [side, input, expected, control] of cases) {
    it(`${side} ${JSON.stringify(input)}${control ? ' (control)' : ''}`, () => {
      const blocks = side === 'md' ? extractMarkdown(input).blocks : extractHtml(page(input)).blocks;
      const text = JSON.stringify(blocks);
      const markers = (input.match(/ZQ[A-Z]+[0-9]+/g) ?? []).filter((k, i, all) => all.indexOf(k) === i && text.includes(k)).sort();
      assert.deepEqual(markers, expected);
    });
  }
});

describe("K4: a </p> or </br> end tag in a math inside svg (check round 4)", () => {
  // A math start tag inside svg makes an SVG element named math in a browser, so a desc or foreignObject in it is an HTML
  // integration point and a </br> or </p> there stays inside the svg, whose content the tool leaves out. The parser reads
  // that math as MathML, so the end tag is read as 0.2.54 reads it, not taken out of the svg.
  // Read from the browser's tree builder on 2026-12-07: the marker is inside the svg in every row.
  // [side, input, the markers the tool shows, whether 0.2.54 read it right (control)]
  const cases: ['md' | 'html', string, string[], boolean][] = [
    ["html", "<svg><math><foreignObject></br>ZQH1", [], true],
    ["html", "<svg><math><desc></br>ZQH2", [], true],
    ["html", "<svg><math><foreignObject></p>ZQH3", [], true],
  ];
  for (const [side, input, expected, control] of cases) {
    it(`${side} ${JSON.stringify(input)}${control ? ' (control)' : ''}`, () => {
      const blocks = side === 'md' ? extractMarkdown(input).blocks : extractHtml(page(input)).blocks;
      const text = JSON.stringify(blocks);
      const markers = (input.match(/ZQ[A-Z]+[0-9]+/g) ?? []).filter((k, i, all) => all.indexOf(k) === i && text.includes(k)).sort();
      assert.deepEqual(markers, expected);
    });
  }
});

describe("K4: a table start tag in svg and math open inside each other (check round 9)", () => {
  // In a table, svg and math are put in front of the table, and an svg inside a math (or a math inside an svg) is an
  // element of the outer one's namespace, so a foreignObject, desc, mi or mtext in it is no integration point and a table
  // part's start tag there stays inside the svg or math. The parser reads the inner element in its own namespace, so the
  // start tag is left to htmlparser2, as in 0.2.54, rather than taken out of a table. In the first two rows the marker is
  // in a real svg, whose content the tool leaves out; in the third it is in a MathML element named svg, the limit the
  // README names for an element in math with the name of an element the tool leaves out. Read from the browser's tree
  // builder on 2026-12-07. All three rows pass on 0.2.54 and failed on the build of 0.2.55 before check round 9.
  // [side, input, the markers the tool shows, whether 0.2.54 read it right (control)]
  const cases: ['md' | 'html', string, string[], boolean][] = [
    ["html", "<table hidden><svg><math><mtext><tr>ZQW1", [], true],
    ["html", "<table hidden><tr><td><svg><math><mtext><tr>ZQW2", [], true],
    // Updated for ag-0257 Item 1(d): MathML <svg> is not skipped (Chrome 156, measured 2026-12-07).
    ["html", "<table hidden><math><svg><foreignObject><tr>ZQW3", ["ZQW3"], false],
  ];
  for (const [side, input, expected, control] of cases) {
    it(`${side} ${JSON.stringify(input)}${control ? ' (control)' : ''}`, () => {
      const blocks = side === 'md' ? extractMarkdown(input).blocks : extractHtml(page(input)).blocks;
      const text = JSON.stringify(blocks);
      const markers = (input.match(/ZQ[A-Z]+[0-9]+/g) ?? []).filter((k, i, all) => all.indexOf(k) === i && text.includes(k)).sort();
      assert.deepEqual(markers, expected);
    });
  }
});

describe("K4: a row and a cell in svg and math open inside each other (check round 10)", () => {
  // The same shape as check round 9 with a cell in the row: the parser opens the tr as an HTML element in what it takes
  // for an integration point, while in a browser the tr and the td are elements of the svg around them, so the text in
  // the cell stays in the svg (or, in the last row, in a MathML element named svg) and only the text after it is shown.
  // Read from the browser's tree builder on 2026-12-07. All four rows pass on 0.2.54; the first two failed on the build
  // of 0.2.55 after check round 9.
  // [side, input, the markers the tool shows, whether 0.2.54 read it right (control)]
  const cases: ['md' | 'html', string, string[], boolean][] = [
    ["html", "<table><svg><math><mtext><tr><td>ZQY1</td></tr></mtext></math></svg>ZQY2", ["ZQY2"], true],
    ["html", "<table><svg><math><mi><tr><td>ZQY3</td></tr></mi></math></svg>ZQY4", ["ZQY4"], true],
    ["html", "<table><tr><td><svg><math><mtext><tr><td>ZQY5</td></tr></mtext></math></svg>ZQY6", ["ZQY6"], true],
    // Updated for ag-0257 Item 1(d): MathML <svg> is not skipped (Chrome 156, measured 2026-12-07).
    ["html", "<table><math><svg><desc><tbody><tr>ZQY7</tr></tbody></desc></svg></math>ZQY8", ["ZQY7", "ZQY8"], false],
  ];
  for (const [side, input, expected, control] of cases) {
    it(`${side} ${JSON.stringify(input)}${control ? ' (control)' : ''}`, () => {
      const blocks = side === 'md' ? extractMarkdown(input).blocks : extractHtml(page(input)).blocks;
      const text = JSON.stringify(blocks);
      const markers = (input.match(/ZQ[A-Z]+[0-9]+/g) ?? []).filter((k, i, all) => all.indexOf(k) === i && text.includes(k)).sort();
      assert.deepEqual(markers, expected);
    });
  }
});

describe("Check round 10 of 0.2.55: the namespaces a browser gives svg and math, and the rules read in them", () => {
  // The regressions the check round found in the build of 0.2.55 (the rows taken from F1 to F16 and the reduced inputs),
  // and the fixes made in it: noscript is special; the self-closing slash of an element of svg or math, an integration
  // point included, is acknowledged and that of an HTML element is not; </foreignObject> closes the element only with an
  // SVG current node; an mglyph in a MathML text integration point is MathML; an integration point bounds the scope of a
  // select; a </template> with no HTML template open is ignored in HTML content; the adoption agency runs in an
  // integration point; the formatting elements are reconstructed in an SVG title; </colgroup> and </col> never close an
  // element of svg or math from HTML content; a table part in a select outside a table is ignored; and the table rules,
  // the start tags that leave foreign content and </p> and </br> read svg and math open inside each other by the
  // namespaces a browser gives them. Read from the browser's tree builder on 2026-12-07, in the page of this file.
  // The rows without (control) fail on 0.2.54.
  // [side, input, the markers the tool shows, whether 0.2.54 read it right (control)]
  const cases: ['md' | 'html', string, string[], boolean][] = [
    ["html", "<span>a<noscript>ZQA1</span>ZQA2", [], false],
    ["html", "<g><noscript></g>ZQA3", [], false],
    ["html", "<div><span><noscript></span></div>ZQA4", ["ZQA4"], true],
    ["html", "<svg><mi><title/><td><dialog/></td></mi><b>ZQB1", ["ZQB1"], true],
    ["html", "<svg><desc/><p>ZQB4</p></svg>", ["ZQB4"], false],
    ["html", "<svg><foreignObject/><div>ZQB6</div></svg>", ["ZQB6"], false],
    ["html", "<math><annotation-xml encoding=\"text/html\"/><div hidden></div>ZQB7", ["ZQB7"], true],
    ["html", "<svg><foreignObject><math></foreignObject><table>ZQC1", [], true],
    ["html", "<annotation-xml encoding=\"text/html\"><svg><foreignObject><math></foreignObject></annotation-xml>ZQC3", [], true],
    ["html", "<svg><desc><thead><b><p hidden></b></p></thead></desc><p hidden></p>ZQD1", ["ZQD1"], true],
    ["html", "<svg><desc><b><p></b>ZQD2</p></desc></svg>ZQD3", ["ZQD3"], false],
    ["html", "<svg><desc><b><div hidden></b></div></desc><p>ZQD4", ["ZQD4"], false],
    ["html", "<svg><desc><p><b><p hidden></b></p></desc><p>ZQD5", ["ZQD5"], true],
    ["html", "<svg><desc><mo><b></mo></desc><title>ZQE1</title></svg>ZQE2", [], false],
    ["html", "<math><colgroup><mo><div hidden><colgroup></colgroup>ZQF1", [], true],
    ["html", "<math><colgroup><mo><div hidden></colgroup>ZQF2", [], false],
    ["html", "<svg><col><desc><div hidden></col>ZQF3", [], true],
    ["html", "<select/><math><mi><td/></mi><div><input>ZQG1", ["ZQG1"], true],
    ["html", "<select><b><td><input>ZQG2", ["ZQG2"], true],
    ["html", "<select><div><tr><input>ZQG3", ["ZQG3"], true],
    ["html", "<svg><title><div><b><mn><blockquote/></b></div></title><b>ZQH1", ["ZQH1"], true],
    ["html", "<svg><title><div><b><mi><blockquote></b></div></title></svg>ZQH2", ["ZQH2"], true],
    ["html", "<math><svg><desc><div hidden></math>ZQI1", [], true],
    ["html", "<math><svg><title><div hidden></svg>ZQI2", [], true],
    ["html", "<math><template><mo><td></template>ZQJ1", ["ZQJ1"], true],
    ["html", "<math><template><mi><tr></template><p>ZQJ2", ["ZQJ2"], true],
    ["html", "<svg><math><title><tr></svg>ZQK1", ["ZQK1"], true],
    ["html", "<table><svg><math><desc><tr><b>ZQK2", ["ZQK2"], true],
    ["html", "<table><math><svg><annotation-xml encoding=\"text/html\"><table>ZQK3", ["ZQK3"], true],
    ["html", "<table><svg><foreignObject></foreignObject><td> ZQR6", [], true],
    // Updated for ag-0257 Item 1(d): MathML <template> is not skipped (Chrome 156, measured 2026-12-07).
    ["html", "<math><template><template></template><mi><template></template><math><template></p><annotation-xml encoding=\"application/xhtml+xml\"/><template></template></template> ZQR96", ["ZQR96"], false],
    ["html", "<math><template><mtext><p></template><template></br> ZQR43", [], true],
    ["html", "<svg><math><desc><mtext><math></p></math><p> ZQR2", [], true],
    ["html", "<math><svg><desc><template><svg></br><template/></template></math> ZQR35", ["ZQR35"], true],
    ["html", "<div hidden><svg><math><title><table><math><mtext><table></table></div> ZQR36", [], true],
    ["html", "<select/><math><mtext><svg></br><input> ZQR80", [], true],
    ["html", "<svg><math></br><template><table><svg><title><table> ZQR23  ZQR24  ZQR25", [], true],
    ["html", "<annotation-xml encoding=\"text/html\"><svg><math><annotation-xml encoding=\"text/html\"><math><foreignObject></br></math></annotation-xml> ZQR4", [], true],
    ["html", "<svg><title><p hidden/><table><table></table></svg> ZQR16", ["ZQR16"], false],
    ["html", "<svg><desc><caption><malignmark></caption></desc></p> ZQR28  ZQR29", [], true],
    ["html", "<svg><template><title><div hidden><svg><template></p></template><p/> ZQR16", [], true],
    ["html", "<svg><foreignObject><tr><mglyph></tr><table><table></table></svg> ZQR16", [], true],
    ["html", "<math></p><template><p hidden></template><svg><foreignObject><td><g/></td></svg> ZQR30", [], true],
    ["html", "<math><mo><td><div aria-hidden=\"true\"/><table><table></table></td> ZQR46", [], true],
    ["html", "<table><div hidden><math><mtext><malignmark><tbody> ZQR16  ZQR17", [], true],
    ["html", "<math><svg><mtext><div hidden/>ZQL2</math>ZQL3", [], true],
    ["html", "<svg><math><desc><div hidden/>ZQL4</svg>ZQL5", [], true],
    ["html", "<math><svg><mtext><span hidden/>ZQL6</math>ZQL7", [], true],
    ["html", "<table hidden><svg></br>ZQP6<tr><td>ZQP7", ["ZQP6"], false],
    ["html", "<svg><foreignObject><b></b></foreignObject><p>ZQS1", ["ZQS1"], false],
    ["html", "<svg><foreignObject><math><mtext><mglyph/></mtext></math></foreignObject></svg>ZQS2", ["ZQS2"], false],
    ["html", "<select><math><mi><input>ZQS3", [], false],
    // Updated for ag-0257 Item 1(d): MathML <template> is not skipped (Chrome 156, measured 2026-12-07).
    ["html", "<math><template><mtext><p></template>ZQS4", ["ZQS4"], false],
  ];
  for (const [side, input, expected, control] of cases) {
    it(`${side} ${JSON.stringify(input)}${control ? ' (control)' : ''}`, () => {
      const blocks = side === 'md' ? extractMarkdown(input).blocks : extractHtml(page(input)).blocks;
      const text = JSON.stringify(blocks);
      const markers = (input.match(/ZQ[A-Z]+[0-9]+/g) ?? []).filter((k, i, all) => all.indexOf(k) === i && text.includes(k)).sort();
      assert.deepEqual(markers, expected);
    });
  }
});

// Check round 11 of 0.2.55: in the Markdown path an annotation-xml with an HTML encoding is an HTML integration point, so
// a Markdown block's start tag stays in it, and the prefix of the next raw block writes the encoding again. Truth measured
// in the built-in browser on micromark's HTML with DOMParser on 2026-12-07.
describe("Check round 11 of 0.2.55: an annotation-xml with an HTML encoding that a raw block leaves open", () => {
  const cases: Array<[string, string, string[], boolean]> = [
    ["md", "<div>\n<math hidden><annotation-xml encoding=\"text/html\">ZQT1 <tr>\n\nZQT2\n", [], true],
    ["md", "<div>\n<math hidden><annotation-xml encoding=\"text/html\">ZQT3\n\nZQT4\n", [], false],
    ["md", "<div>\n<math hidden><annotation-xml encoding=\"text/html\">ZQT5\n\n<p>ZQT6</p>\n\nZQT7\n", [], false],
    ["md", "<div>\n<math><annotation-xml encoding=\"text/html\"><b hidden>ZQT8\n\nZQT9\n", [], true],
    ["md", "<div>\n<math hidden><annotation-xml>ZQT10\n\nZQT11\n", ["ZQT11"], true],
    ["md", "<div>\n<math hidden><annotation-xml encoding=\"TEXT/HTML\">ZQT12\n\n- ZQT13\n", [], false],
    ["md", "- ZQT14\n  <div>\n  <math hidden><annotation-xml encoding=\"text/html\">ZQT15 <td>\n\n  ZQT16\n", ["ZQT14"], true],
    ["md", "<div>\n<math hidden><annotation-xml encoding=\"application/xhtml+xml\">ZQT17 <caption>\n\nZQT18\n", [], true],
  ];
  for (const [side, input, expected, control] of cases) {
    it(`${side} ${JSON.stringify(input)}${control ? ' (control)' : ''}`, () => {
      const blocks = side === 'md' ? extractMarkdown(input).blocks : extractHtml(page(input)).blocks;
      const text = JSON.stringify(blocks);
      const markers = (input.match(/ZQ[A-Z]+[0-9]+/g) ?? []).filter((k, i, all) => all.indexOf(k) === i && text.includes(k)).sort();
      assert.deepEqual(markers, expected);
    });
  }
});

// Check round 12 of 0.2.55: in the Markdown path the namespace of an open element decides whether it bounds the scope of
// a list item's or blockquote's end tag: an HTML mi in an mtext bounds nothing, nor does a th in svg. Truth measured
// in the built-in browser on micromark's HTML with DOMParser on 2026-12-07.
describe("Check round 12 of 0.2.55: the namespace decides what bounds the scope of a Markdown container's end tag", () => {
  const cases: Array<[string, string, string[], boolean]> = [
    ["md", "<math>\n<annotation-xml encoding=\"text/html\">\n\n- <mi hidden>\n\nZQU1\n", ["ZQU1"], true],
    ["md", "<math>\n<mtext>\n\n- <mi hidden>\n\nZQU2\n", ["ZQU2"], false],
    ["md", "<math>\n<mtext>\n\n> <mi hidden>\n\nZQU3\n", ["ZQU3"], false],
    ["md", "- ZQU4\n\n  <svg>\n  <th hidden>\n<desc hidden/>\n\nZQU5\n", ["ZQU4"], true],
    ["md", "- ZQU6\n\n  <svg>\n  <th hidden>\n\nZQU7\n", ["ZQU6", "ZQU7"], true],
    ["md", "<svg>\n<desc>\n\n- <title hidden>\n\nZQU8\n", [], true],
    ["md", "- <svg>\n  <template><desc/>\n\n<annotation-xml encoding=\"text/html\" hidden>\n\nZQU9\n", [], true],
    ["md", "- <svg>\n  <template><desc/>\n\n<p hidden>\n\nZQU10\n", ["ZQU10"], false],
  ];
  for (const [side, input, expected, control] of cases) {
    it(`${side} ${JSON.stringify(input)}${control ? ' (control)' : ''}`, () => {
      const blocks = side === 'md' ? extractMarkdown(input).blocks : extractHtml(page(input)).blocks;
      const text = JSON.stringify(blocks);
      const markers = (input.match(/ZQ[A-Z]+[0-9]+/g) ?? []).filter((k, i, all) => all.indexOf(k) === i && text.includes(k)).sort();
      assert.deepEqual(markers, expected);
    });
  }
});

// Check round 13 of 0.2.55: the tool's own held mark written by the document is dropped like its id mark, a malignmark or
// mglyph in an mtext is MathML, so a cell start tag after it is read by the table rules, and the search for a mixed-case
// SVG name runs only for those names. Truth measured in the built-in browser with DOMParser on 2026-12-07.
describe("Check round 13 of 0.2.55: forged marks, MathML glyphs before a cell, mixed-case SVG end tags", () => {
  const cases: Array<[string, string, string[], boolean]> = [
    ["md", "<b>\n<span hidden>\n\n- ZQV1\n\n  <u hidden data-markdown-parity-check-id=\"1\" data-markdown-parity-check-held>\n\n  </b>\n\n  ZQV2\n", ["ZQV1"], false],
    ["html", "<table hidden><math><mtext><malignmark><td>ZQV3", ["ZQV3"], false],
    ["html", "<table hidden><math><mtext><mglyph><td>ZQV4", ["ZQV4"], false],
    ["html", "<svg><clipPath hidden></CLIPPATH>ZQV5", [], true],
    ["html", "<div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div><div></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span></span>ZQV6", ["ZQV6"], true],
  ];
  for (const [side, input, expected, control] of cases) {
    it(`${side} ${JSON.stringify(input).slice(0, 160)}${control ? ' (control)' : ''}`, () => {
      const blocks = side === 'md' ? extractMarkdown(input).blocks : extractHtml(page(input)).blocks;
      const text = JSON.stringify(blocks);
      const markers = (input.match(/ZQ[A-Z]+[0-9]+/g) ?? []).filter((k, i, all) => all.indexOf(k) === i && text.includes(k)).sort();
      assert.deepEqual(markers, expected);
    });
  }
});
