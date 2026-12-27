// Regression tests for release 0.2.55, item C (K6): a page whose paragraphs each hold a formatting element that no end
// tag closes, such as "<p><b i=1>t<p><b i=2>t" repeated, took time in proportion to the input times the depth limit.
//
// A browser keeps every b on the list of active formatting elements when the next <p> closes the paragraph, and opens
// all of them again for the text that follows, so the tree is as deep as the number of repetitions (the browser reads
// 60 repetitions as 64 levels counting html as level one, and 300 as 304); the attributes differ, so the "Noah's Ark"
// clause never removes an entry. The parser stops reopening the elements past the caller's depth limit (the page is
// rejected for its depth anyway), which up to 0.2.54 left the same reconstruction cut at every later start tag: each
// repetition built about 1 030 elements, and 47 000 of them took 3 s (0.2.53: 10 s, 200 000: over a minute). From 0.2.55 the
// parse stops where the reconstruction is cut by the limit, when no later step can make the tree shallower than the
// limit (EndTagParser.checkDepth), and the error says it stopped (HtmlDepthError.atLeast): the depth it names is a
// lower bound.
// Every expectation below about a tree was read from a real browser's tree builder (DOMParser in the desktop app's
// built-in browser, 2026-12-06), not from the tool's own output. A test whose name ends in "(control)" is a shape 0.2.54
// already read right; it passes on both builds. The timing bound in the first test is a guard against the quadratic
// path coming back, not a benchmark: 0.2.55 takes a fraction of a second, 0.2.54 about three.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractHtml, HtmlDepthError } from '../src/html.js';

const page = (body: string): string => `<!doctype html><html><head><title>T</title></head><body><main><h1>T</h1>${body}</main></body></html>`;
const rep = (n: number, f: (i: number) => string): string => Array.from({ length: n }, (_, i) => f(i)).join('');

/** The depth error an extraction throws, or null. */
const depthError = (html: string, maxDepth?: number): HtmlDepthError | null => {
  try {
    extractHtml(page(html), maxDepth === undefined ? {} : { maxDepth });
    return null;
  } catch (err) {
    if (err instanceof HtmlDepthError) return err;
    throw err;
  }
};

describe('a formatting element that stays open through every paragraph (0.2.55)', () => {
  it('stops the p shape at 47 000 repetitions with the depth error, in bounded time (guard, not a benchmark)', () => {
    const html = rep(47000, (i) => `<p><b i=${i}>t`);
    const t = performance.now();
    const err = depthError(html);
    const ms = performance.now() - t;
    assert.ok(err !== null);
    assert.equal(err.limit, 1024);
    assert.ok(err.depth > 1024);
    assert.equal(err.atLeast, true, 'the depth is a lower bound and the error says so');
    assert.match(err.message, /The parse stopped at that depth/);
    // The atLeast flag is what fails on 0.2.54, which read the whole page and named the exact depth. The time is a guard
    // against a return of the slow path at CI speed, with room for a slower runner: under the full local test run each
    // case takes about 0.5 s (0.2.54: about 3 s alone).
    assert.ok(ms < 10000, `took ${Math.round(ms)} ms`);
  });

  for (const [name, f] of [
    ['b in li', (i: number) => `<li><b i=${i}>t`],
    ['b in p, mixed formatting tags', (i: number) => `<p><${['b', 'i', 'u', 's', 'em'][i % 5]} k=${i}>t`],
    ['b in p, a span and the text after it', (i: number) => `<p><b i=${i}>t<span>s</span>`],
  ] as [string, (i: number) => string][]) {
    it(`stops ${name} at 47 000 repetitions with the depth error as a lower bound, in bounded time`, () => {
      const t = performance.now();
      const err = depthError(rep(47000, f));
      const ms = performance.now() - t;
      assert.ok(err !== null);
      assert.equal(err.atLeast, true);
      assert.ok(err.depth > 1024);
      // The atLeast flag is what fails on 0.2.54, which read the whole page and named the exact depth. The time is a guard
    // against a return of the slow path at CI speed, with room for a slower runner: under the full local test run each
    // case takes about 0.5 s (0.2.54: about 3 s alone).
    assert.ok(ms < 10000, `took ${Math.round(ms)} ms`);
    });
  }

  // Since 0.3.0 the elements that the parser opens again have a limit of their own, of 100 000 or the length of the page.
  it('stops b in p, a div between at 47 000 repetitions, in bounded time', () => {
    const t = performance.now();
    assert.throws(() => depthError(rep(47000, (i) => `<p><b i=${i}>t<div>d</div>`)), /opens them again more than \d+ times/);
    const ms = performance.now() - t;
    assert.ok(ms < 10000, `took ${Math.round(ms)} ms`);
  });

  it('stops the p shape at a custom limit of 64', () => {
    const err = depthError(rep(3000, (i) => `<p><b i=${i}>t`), 64);
    assert.ok(err !== null);
    assert.equal(err.limit, 64);
    assert.equal(err.atLeast, true);
    assert.ok(err.depth > 64);
  });

  it('the depth error of a shape just over the limit still names the exact depth (control)', () => {
    // The browser reads n repetitions as n + 4 levels (html, body, main, the paragraph and n b elements): 33 for 29.
    const err = depthError(rep(29, (i) => `<p><b i=${i}>t`), 32);
    assert.ok(err !== null);
    assert.equal(err.depth, 33);
    assert.equal(err.atLeast, false);
  });

  it('reads the p shape that is exactly at the limit of 32 whole (control)', () => {
    // 28 repetitions are 32 levels in the browser.
    assert.equal(depthError(rep(28, (i) => `<p><b i=${i}>t`), 32), null);
  });

  it('reads the p shape of 300 repetitions at the default limit whole (control)', () => {
    assert.equal(depthError(rep(300, (i) => `<p><b i=${i}>ZQC${i}`)), null);
    const r = extractHtml(page(rep(300, (i) => `<p><b i=${i}>ZQC${i}`)));
    const text = JSON.stringify(r.blocks);
    assert.ok(text.includes('ZQC0') && text.includes('ZQC299'));
  });

  it('reads 400 repetitions at the default limit, and stops 1 000 at the limit on elements opened again', () => {
    // 400 repetitions open about 80 000 elements again and 1 000 about 500 000.
    assert.equal(depthError(rep(400, (i) => `<p><b i=${i}>t`)), null);
    assert.throws(() => depthError(rep(1000, (i) => `<p><b i=${i}>t`)), /opens them again more than 100000 times/);
  });

  it('reads a paragraph per b that is closed again in place (control)', () => {
    assert.equal(depthError(rep(20000, (i) => `<p><b i=${i}>t</b>`)), null);
  });
});
