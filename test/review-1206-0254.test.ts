// Regression tests for release 0.2.54: the shapes the README named as limits of 0.2.53 (Tek-961).
//
// A browser keeps a list of active formatting elements (b, i, a and the rest): an element a block start tag closes, such
// as a b in a paragraph that a <div> ends, stays on the list and is opened again for the text that follows, and an end
// tag of a formatting element runs the adoption agency, which moves the special element open inside it out of it. A
// formatting element written directly in a table, a row group or a row is closed by the next row or cell start tag and
// opened again only for text. A <form> start tag ends an open paragraph also with an inline element open in it, and a
// </form> removes the form from the open elements without closing what is open inside it; with svg or math open the end
// tag is read by the HTML rules at the first HTML element. An end tag such as </span> is ignored when a special element
// (div, li, p and the rest, and a Markdown list item or blockquote) is open inside the element. A page without a doctype
// is read in quirks mode, where a <table> start tag does not end an open paragraph. Inside a select, a row start tag in a
// table closes the select. A mi, mo, mn, ms or mtext bounds the scope of an end tag. A raw heading an earlier block left
// open ends at a Markdown heading start tag when it is the current node, and a raw <p> in a loose list ends at the
// paragraph Markdown writes after it. Up to 0.2.53 htmlparser2's own rules decided each of these, so for example
// "<p hidden>a<b>b<div>x" kept x in the hidden paragraph and "<span hidden>a<div>b</span>x" showed x.
// Every expectation below was read from a real browser's tree builder (DOMParser in the desktop app's built-in browser,
// 2026-12-06), with the Markdown rendered by micromark with GFM and raw HTML and the tool's skip list counted as not
// shown, not from the tool's own output. A test whose name ends in "(control)" is a shape 0.2.53 already read right; it
// passes on both builds. These tests also read EndTagParser's use of htmlparser2's private members (endtag.ts).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Element, Text, type ParentNode } from 'domhandler';
import { parseHtmlDocument } from '../src/endtag.js';
import { run, RunError, type RunOptions, type SourceInput } from '../src/run.js';

const opts: RunOptions = { strict: true, mode: 'offline' };
const src = (body: string): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base: null });
const page = (body: string, doctype = true): string => `${doctype ? '<!doctype html>' : ''}<html><head><title>T</title></head><body><main><h1>T</h1>${body}</main></body></html>`;
const compare = (html: string, md: string, doctype = true) => run(src(page(html, doctype)), src(md), opts);
/** Whether the marker word reached the comparison: a finding names it. */
const sees = (r: ReturnType<typeof run>): boolean => JSON.stringify(r.findings).includes('ZQK');

describe('HTML side: the browser rules of 0.2.54', () => {
  // [name, page body, the browser shows ZQK]
  const cases: [string, string, boolean][] = [
    ['a div after b in a hidden paragraph', '<p hidden>a<b>b<div>ZQK', true],
    ['a list item after i in a hidden paragraph', '<p hidden>a<i>b<li>ZQK', true],
    ['a table after b in a hidden paragraph', '<p hidden>a<b>b<table><tr><td>ZQK</td></tr></table>', true],
    ['a div that ended a paragraph with a hidden b in it (control)', '<p>a<b hidden>b<div>ZQK', false],
    ['text in the next row after a hidden b directly in a row', '<table><tr><b hidden>x<tr>ZQK', false],
    ['a cell after a hidden b directly in a row (control)', '<table><tr><b hidden>x<td>ZQK</td></tr></table>', true],
    ['a cell after a hidden i directly in a row group (control)', '<table><tbody><i hidden>x<tr><td>ZQK</td></tr></tbody></table>', true],
    ['text after a form that ended a hidden paragraph with a span in it', '<p hidden>a<span>b<form></form>ZQK', true],
    ['text after a form that ended a hidden paragraph with nothing in it (control)', '<p hidden>a<form></form>ZQK', true],
    ['text after a form end tag in a hidden div the form holds', '<form><div hidden>a</form>ZQK', false],
    ['text after a form end tag across an applet (control)', '<div hidden><form><applet>a</form>ZQK</applet></div>x', false],
    ['text after a form end tag in math across a hidden applet', '<form><applet hidden>a<math>b</form>ZQK', false],
    ['text after a form end tag in math in a hidden paragraph', '<p hidden><form><div><math>b</form>ZQK', false],
    ['text after a span end tag across a div in a hidden span', '<span hidden>a<div>b</span>ZQK', false],
    ['text after a span end tag across a list item in a hidden span', '<span hidden>a<ul><li>b</span>ZQK', false],
    ['text after a span end tag across a paragraph in a hidden span', '<span hidden>a<p>b</span>ZQK', false],
    ['text after a b end tag across a div in a hidden b (control)', '<b hidden>a<div>b</b>ZQK', true],
    ['text after a span end tag with nothing between (control)', '<span hidden>a</span>ZQK', true],
    ['a row start tag in a select in a hidden cell', '<table><tr><td hidden><select><tr><td>ZQK</td></tr></table>', true],
    ['text after a select end tag across a hidden div (control)', '<select><div hidden>a</select>ZQK', true],
    ['a select start tag in a select in a hidden div (control)', '<div hidden><select>a<select>ZQK</div>', false],
    ['text after a div end tag in a mi in a hidden div', '<div hidden><math><mi></div>ZQK', false],
    ['text after a div end tag in math in a hidden div (control)', '<div hidden><math></div>ZQK', true],
    ['text in a desc in math', '<div><math><desc hidden><div>ZQK', true],
    ['text after a small end tag in a mi in a hidden small', '<small hidden><math><mi></small>ZQK', false],
    ['a list item after a hidden paragraph in a mi', '<math><mi><p hidden>a<li>ZQK', true],
    ['a definition after a hidden paragraph in a mi', '<math><mi><p hidden>a<dd>ZQK', true],
    ['a list item in a mi in a hidden paragraph (control)', '<p hidden>a<math><mi><li>ZQK', false],
    ['text after a select start tag in a select with a hidden span open', '<div><select><span hidden>a<select>ZQK</div>', true],
    ['text after an input start tag in a select with a hidden span open', '<div><select><span hidden>a<input>ZQK</div>', true],
  ];
  for (const [name, body, shows] of cases) {
    it(`${shows ? 'reads' : 'leaves out'} ${name}`, () => {
      assert.equal(sees(compare(body, '# T\n')), shows);
    });
  }

  it('leaves out a cell of a table after a hidden paragraph in quirks mode, and reads it with a doctype', () => {
    const body = '<p hidden>a<table><tr><td>ZQK</td></tr></table>';
    assert.equal(sees(compare(body, '# T\n', false)), false);
    assert.equal(sees(compare(body, '# T\n')), true);
  });
});

describe('Markdown side: the browser rules of 0.2.54', () => {
  // [name, Markdown, the browser shows ZQK]
  const cases: [string, string, boolean][] = [
    ['a Markdown paragraph after a raw b in a hidden paragraph', '# T\n\n<p hidden>a<b>b\n\nZQK tail\n', true],
    ['a Markdown paragraph after a raw hidden b in a paragraph (control)', '# T\n\n<p>a<b hidden>b\n\nZQK tail\n', false],
    ['a Markdown heading after a raw hidden b in a paragraph (control)', '# T\n\n<p>a<b hidden>b\n\n## ZQK\n', false],
    ['a Markdown paragraph after a raw hidden b closed in a later block (control)', '# T\n\n<p>a<b hidden>b\n\n</b>\n\nZQK tail\n', true],
    ['a Markdown heading after a raw hidden heading', '# T\n\n<h2 hidden>w1\n\n## ZQK\n', true],
    ['a Markdown heading after a raw hidden heading with a span open in it (control)', '# T\n\n<h2 hidden><span>w1\n\n## ZQK\n', false],
    ['a raw heading in a list item after a raw hidden heading', '# T\n\n<h2 hidden>w1\n\n- <h3>ZQK\n', false],
    ['a Markdown paragraph after a raw hidden paragraph in a loose list item', '# T\n\n- <p hidden>a\n\n  ZQK tail\n\n- b\n', true],
    ['a Markdown paragraph after a raw hidden paragraph in a tight list item (control)', '# T\n\n- <p hidden>a\n- ZQK tail\n', true],
    ['a Markdown paragraph after a raw span end tag across a Markdown list item', '# T\n\n<span hidden>\n\n- a\n\n  </span>\n\n  ZQK tail\n', false],
    ['a Markdown paragraph after a raw b end tag across a Markdown list item (control)', '# T\n\n- <b hidden>\n- </b>\n\nZQK tail\n', true],
    ['a Markdown paragraph after raw math in a hidden div (control)', '# T\n\n<div hidden><math><mi>\n\nZQK tail\n', false],
    ['text after a hidden cell written outside a table in one raw block (control)', '# T\n\n<div><td hidden>a</td>ZQK</div>\n', true],
    ['a definition in a blockquote after a raw hidden abbr in a definition (control)', '# T\n\n<dd><abbr hidden>\n\n> <dd>ZQK\n', false],
    ['a row after a hidden div directly in a table an earlier block opened', '# T\n\n<table>\n\n<div hidden><tr>ZQK\n', true],
    ['a Markdown heading after raw hidden svg', '# T\n\n<svg hidden>\n\n## ZQK\n', true],
    ['a Markdown list after raw hidden math', '# T\n\n<math hidden>\n\n- ZQK item\n', true],
    ['text in a hidden cell written outside a table in one raw block', '# T\n\n<div><td hidden>ZQK</td></div>\n', true],
    ['a paragraph in a Markdown list item after a raw b end tag with a hidden span open (control)', '# T\n\n<b>\n\n<span hidden>\n\n- a\n\n  </b>\n\n  ZQK tail\n', true],
    ['a Markdown paragraph after a raw hidden b end tag in a list item with a span open (control)', '# T\n\n<b hidden>\n<span>\n\n- a\n\n  </b>\n\nZQK tail\n', true],
    ['a Markdown paragraph after a raw hidden b end tag in a blockquote with a span open (control)', '# T\n\n<b hidden>\n<span>\n\n> a\n>\n> </b>\n\nZQK tail\n', true],
  ];
  for (const [name, md, shows] of cases) {
    it(`${shows ? 'reads' : 'leaves out'} ${name}`, () => {
      assert.equal(sees(compare('', md)), shows);
    });
  }
});

describe('the parser itself', () => {
  /** The names from the element holding `text` up to the document, innermost first. */
  const path = (html: string, text: string, page = true): string[] => {
    const doc = parseHtmlDocument(html, {}, page);
    const find = (n: ParentNode): string[] | null => {
      for (const c of n.children) {
        if (c instanceof Text && c.data.includes(text)) return [];
        if (c instanceof Element) {
          const p = find(c);
          if (p !== null) return [...p, c.name];
        }
      }
      return null;
    };
    return find(doc) ?? [];
  };
  // htmlparser2 adds no html, head or tbody element of its own, so the paths stop at the body and a row is in the table.
  it('opens a formatting element again inside the block that ended its paragraph', () => {
    assert.deepEqual(path('<!doctype html><body><p>a<b>b<div>c', 'c'), ['b', 'div', 'body']);
  });
  it('moves the special element out of a formatting element at its end tag', () => {
    assert.deepEqual(path('<!doctype html><body><b>a<div>b</b>c', 'c'), ['div', 'body']);
  });
  it('keeps what a form holds inside it after the form end tag', () => {
    assert.deepEqual(path('<!doctype html><body><form><div>a</form>c', 'c'), ['div', 'form', 'body']);
  });
  it('keeps a paragraph open at a table start tag in quirks mode only', () => {
    assert.deepEqual(path('<body><p>a<table><tr><td>c', 'c'), ['td', 'tr', 'table', 'p', 'body']);
    assert.deepEqual(path('<!doctype html><body><p>a<table><tr><td>c', 'c'), ['td', 'tr', 'table', 'body']);
  });
  it('picks quirks mode for the doctypes a browser reads in quirks mode', () => {
    // Expected modes read with DOMParser (document.compatMode) in the built-in browser of the Claude desktop app.
    const doctypes: [string, boolean][] = [
      ['<!doctype html>', false],
      ['<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN">', false],
      ['<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">', true],
      ['<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "http://www.w3.org/TR/html4/loose.dtd">', false],
      ['<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "">', true],
      ['<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Frameset//EN" "">', true],
      ['<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">', false],
      ['<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "">', false],
      ['<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">', true],
      ['<!doctype foo>', true],
      ['<!doctype html system "about:legacy-compat">', false],
      ['<!doctype html system "">', false],
      ['', true],
      ['<!DOCTYPE html PUBLIC "-//W3O//DTD W3 HTML Strict 3.0//EN//">', true],
      ['<!DOCTYPE html SYSTEM "http://www.ibm.com/data/dtd/v11/ibmxhtml1-transitional.dtd">', true],
      ['<!doctype html public "">', false],
      ['<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "" "">', true],
      ['<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN" "x" junk>', false],
      ['<!DOCTYPE foo PUBLIC "a" "b" junk>', true],
      ['<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 3.2 Final//EN" "x" junk>', true],
      ['<!DOCTYPE html SYSTEM "x" junk>', false],
    ];
    for (const [doctype, quirks] of doctypes) {
      const expected = quirks ? ['td', 'tr', 'table', 'p', 'body'] : ['td', 'tr', 'table', 'body'];
      assert.deepEqual(path(`${doctype}<body><p>a<table><tr><td>c`, 'c'), expected, doctype);
    }
  });
  it('opens again at most three equal formatting elements, counted by name and attributes', () => {
    assert.deepEqual(path('<!doctype html><body><p><b><b><b><b><p>x', 'x'), ['b', 'b', 'b', 'p', 'body']);
    assert.deepEqual(path('<!doctype html><body><p><b class=a><b class=b><b class=a><b class=a><b class=a><p>x', 'x'), ['b', 'b', 'b', 'b', 'p', 'body']);
  });
  it('counts equal formatting elements after an object marker apart from those before it', () => {
    assert.deepEqual(path('<!doctype html><body><p><b><object><b><b><b><b></object><p>x', 'x'), ['b', 'p', 'body']);
  });
  it('moves the special element out of a formatting element with nothing open outside it', () => {
    // A parse without html and body, as markdown.ts makes for the text of a raw block.
    assert.deepEqual(path('<b>a<div>b</b>c', 'c', false), ['div']);
  });
});

describe('the nesting depth limit', () => {
  const md = src('# T\n');
  it('stops the parse of a page nested far past the limit and says so', () => {
    const deep = src(`<main>${'<div>'.repeat(100_000)}<p>deep</p></main>`);
    assert.throws(() => run(deep, md, { strict: false, mode: 'offline' }), (err: unknown) => err instanceof RunError && /HTML nesting depth \d+ exceeds the limit of 1024 levels\. The parse stopped at that depth and the comparison was not run/.test(err.message));
  });
  it('stops the parse of formatting elements with different attributes nested far past the limit', () => {
    const tags = Array.from({ length: 47_000 }, (_, i) => `<b i=${i}>`).join('');
    const deep = src(`<main>${tags}<p>deep</p></main>`);
    assert.throws(() => run(deep, md, { strict: false, mode: 'offline' }), (err: unknown) => err instanceof RunError && /HTML nesting depth \d+ exceeds the limit of 1024 levels\. The parse stopped at that depth and the comparison was not run/.test(err.message));
  });
  it('stops the parse of blocks in formatting elements nested far past the limit', () => {
    const tags = Array.from({ length: 20_000 }, (_, i) => `<b i=${i}>a<div>`).join('');
    const deep = src(`<main>${tags}<p>deep</p></main>`);
    assert.throws(() => run(deep, md, { strict: false, mode: 'offline' }), (err: unknown) => err instanceof RunError && /HTML nesting depth \d+ exceeds the limit of 1024 levels\. The parse stopped at that depth and the comparison was not run/.test(err.message));
  });
  it('reads a page nested a little past the limit whole and reports its depth (control)', () => {
    const deep = src(`<main>${'<div>'.repeat(2000)}<p>deep</p>${'</div>'.repeat(2000)}</main>`);
    assert.throws(() => run(deep, md, { strict: false, mode: 'offline' }), (err: unknown) => err instanceof RunError && /HTML nesting depth 2002 exceeds the limit of 1024 levels\. The comparison was not run/.test(err.message));
  });
});
