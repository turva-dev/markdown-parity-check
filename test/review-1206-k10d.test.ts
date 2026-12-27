// Regression tests for release 0.2.51 (K10, part D): what the old-against-new fuzz of the 0.2.51 candidate found before
// the release. The first candidate closed every raw HTML wrapper at the end of a blockquote or a list item (F11); a
// browser keeps a wrapper open when it bounds the scope of the end tag (such as template, object or marquee) or when a closing tag
// inside already closed the container (also a raw </ul>, </ol>, </li> or </blockquote>), so these pages showed less
// than the Markdown and passed in silence. Every case passes on the release. Fifteen fail on the first candidate; the
// other two pin endings that candidate already got right. 0.2.50 kept every wrapper open, so it passes the twelve
// cases where the wrapper stays open and fails the five where the wrapper has to end.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { run, type RunOptions, type SourceInput } from '../src/run.js';

const opts: RunOptions = { strict: true, mode: 'offline' };
const src = (body: string): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base: null });
const page = (body: string) => `<!doctype html><html><head></head><body><main>${body}</main></body></html>`;

/** The Markdown hides the tail in a browser and the page shows it: strict mode must fail. */
const flagged = (md: string, body: string): void => {
  const r = run(src(page(body)), src(md), opts);
  assert.equal(r.summary.exitCode, 1, `silent: ${JSON.stringify(r.findings.map((f) => f.code))}`);
};
const passes = (md: string, body: string): void => {
  const r = run(src(page(body)), src(md), opts);
  assert.equal(r.summary.exitCode, 0, JSON.stringify(r.findings.map((f) => f.code)));
};

describe('F11 after the fuzz: an end tag the browser ignores keeps the wrappers open', () => {
  it('a template opened in a blockquote stays open after the quote', () => {
    flagged('# T\n\n> <template>\n> x\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
  it('a template opened in a list item stays open after the list', () => {
    flagged('# T\n\n- <template>\n  x\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
  it('a hidden marquee opened in a blockquote stays open after the quote', () => {
    flagged('# T\n\n> <marquee hidden>\n> x\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
  it('a hidden object opened in a blockquote stays open after the quote', () => {
    flagged('# T\n\n> <object hidden>\n> x\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
  it('a template opened in a list item hides the next item', () => {
    flagged('# T\n\n- <template>\n- ZQK tail\n', '<h1>T</h1><ul><li>ZQK tail</li></ul>');
  });
  it('a closing tag that closed the quote leaves a wrapper opened after it open', () => {
    flagged('# T\n\n<div hidden>\n\n> </div>\n>\n> <details hidden>\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
  it('a closing tag that closed the list item leaves a wrapper opened after it open', () => {
    flagged('# T\n\n<div hidden>\n\n- </div>\n\n  <details hidden>\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
  it('a hidden ul in a list item hides the next item, and the end of the list closes it but not the item', () => {
    flagged('# T\n\n- <ul hidden>\n- ZQK item\n', '<h1>T</h1><ul><li>ZQK item</li></ul>');
    // The </ul> of the Markdown list closes the raw one, so the tail stands in the item (0.3.0).
    flagged('# T\n\n- <ul hidden>\n  x\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
    passes('# T\n\n- <ul hidden>\n  x\n\nZQK tail\n', '<h1>T</h1><ul><li><ul hidden><li>x</li></ul><p>ZQK tail</p></li></ul>');
  });
  it('a raw </ul> in an item ends the list, and a wrapper opened after it stays open', () => {
    flagged('# T\n\n- </ul>\n\n  <div hidden>\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
  it('a raw </ol> in an item ends the list, and a wrapper opened after it stays open', () => {
    flagged('# T\n\n1. </ol>\n\n   <details hidden>\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
  it('a closing tag in a nested item that ends the outer item leaves a wrapper opened after it open', () => {
    flagged('# T\n\n- <div hidden>\n\n  - - </div>\n\n    <details hidden>\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
  it('a raw </blockquote> ends the quote, and a wrapper opened after it stays open', () => {
    flagged('# T\n\n> </blockquote>\n>\n> <div hidden>\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
  it('a raw </li> ends the item, and the end of the list closes a wrapper opened after it', () => {
    // The div sits in the list after the item ended; the item's own </li> is ignored there, and </ul> pops the div.
    passes('# T\n\n- </li>\n\n  <div hidden>\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
    flagged('# T\n\n- </li>\n\n  <div hidden>\n- ZQK item\n', '<h1>T</h1><ul><li>ZQK item</li></ul>');
  });
  it('a raw </ul> inside a template opened in the item is ignored, as in a browser', () => {
    flagged('# T\n\n- <template>\n\n  </ul>\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
  it('a raw </ul> that ends the list closes a hidden wrapper opened in the item before it', () => {
    passes('# T\n\n- <div hidden></ul>\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
  it('a hidden div opened in a blockquote or a list item still ends with it', () => {
    passes('# T\n\n> <div hidden>\n> x\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
    passes('# T\n\n- <div hidden>\n  x\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
    passes('# T\n\n> <section hidden>\n> x\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
  it('a raw blockquote in a quote ends at the quote end and a hidden wrapper below it stays open', () => {
    passes('# T\n\n> <blockquote hidden>\n> x\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
    flagged('# T\n\n> <div hidden><blockquote>\n> x\n\nZQK tail\n', '<h1>T</h1><p>ZQK tail</p>');
  });
});
