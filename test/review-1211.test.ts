// Regression tests for release 0.2.62 (Tek-993, K11): three differences that passed with exit code 0 and a limits
// object that took a misspelled key, found by the outside security audit of 2026-12-10. Every test that is not named
// "(control)" fails on 0.2.61; a control pins a shape that 0.2.61 already read right and that must stay as it is.
// Findings: F-b6608c2587 and X-9ec3218618 (a stray </body> or </html> blanked in the raw text), F-7cfc6c8a22 (the inline
// span fallback under an element that hides), F-48e0b4b475 and X-09cebc5bd0 (a relative link against an absolute or a
// non-web target), and the unknown key of the limits object.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveLimits } from '../src/align.js';
import { run, RunError, type RunOptions, type SourceInput } from '../src/run.js';

const strict: RunOptions = { strict: true, mode: 'offline' };
const offline: RunOptions = { strict: false, mode: 'offline' };
const src = (body: string): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base: null });
const main = (body: string): string => `<main>${body}</main>`;
const LEAD = main('<p>Lead</p>');

describe('F-b6608c2587: a "</body" in a comment or an attribute value cuts nothing short (0.2.62)', () => {
  it('a comment with a "</body x" in it ends where it ends, and the paragraph after it is compared', () => {
    const r = run(src(LEAD), src('<p>Lead</p><!-- </body x --><p>SMUGGLED one</p>\n'), strict);
    assert.equal(r.summary.exitCode, 1, JSON.stringify(r.findings.map((f) => f.code)));
    assert.ok(r.findings.some((f) => f.code === 'BLOCK_ADDED'));
  });
  it('an attribute value with a "</body x" in it is read as the attribute value it is', () => {
    const r = run(src(LEAD), src('<p>Lead</p><div title="</body x"></div><p>SMUGGLED two</p><span title="x"></span>\n'), strict);
    assert.equal(r.summary.exitCode, 1, JSON.stringify(r.findings.map((f) => f.code)));
    assert.ok(r.findings.some((f) => f.code === 'BLOCK_ADDED'));
  });
  it('a "</html" in a comment is cut short in the same way no more', () => {
    const r = run(src(LEAD), src('<p>Lead</p><!-- </HTML foo --><p>SMUGGLED three</p>\n'), strict);
    assert.equal(r.summary.exitCode, 1, JSON.stringify(r.findings.map((f) => f.code)));
  });
  it('a comment with the same text and nothing after it passes (control)', () => {
    const r = run(src(LEAD), src('<p>Lead</p><!-- </body x -->\n'), strict);
    assert.equal(r.summary.exitCode, 0, JSON.stringify(r.findings.map((f) => f.code)));
  });
  it('a stray </body> still closes nothing: what follows in a hidden element stays hidden (control)', () => {
    const r = run(src(LEAD), src('<p>Lead</p><div hidden>x</body>y</div>\n'), strict);
    assert.equal(r.summary.exitCode, 0, JSON.stringify(r.findings.map((f) => f.code)));
  });
  it('a stray </body> and </html> between visible blocks are ignored, and the block after them is compared (control)', () => {
    const r = run(src(LEAD), src('<div>\n<p>Lead</p>\n</body>\n</html>\n<p>SMUGGLED four</p>\n</div>'), strict);
    assert.equal(r.summary.exitCode, 1, JSON.stringify(r.findings.map((f) => f.code)));
  });
});

describe('X-9ec3218618: an html element in math is closed by its own end tag (0.2.62)', () => {
  it('the text after </html> in <math><html hidden> is visible', () => {
    const r = run(src(main('<p>x</p>')), src('x\n\n<math><html hidden>SECRET</html>SMUGGLED five</math>\n'), strict);
    assert.equal(r.summary.exitCode, 1, JSON.stringify(r.findings.map((f) => f.code)));
    assert.ok(r.findings.some((f) => f.code === 'BLOCK_ADDED'));
  });
  it('the visible text is the same on both sides: the comparison passes', () => {
    const r = run(src(main('<p>SMUGGLED seven</p>')), src('<math><html hidden>SECRET</html>SMUGGLED seven</math>\n'), strict);
    assert.equal(r.summary.exitCode, 0, JSON.stringify(r.findings.map((f) => f.code)));
  });
  it('a </html> outside math and svg is still ignored (control)', () => {
    const r = run(src(LEAD), src('<p>Lead</p><div hidden>SECRET</html>still hidden</div>\n'), strict);
    assert.equal(r.summary.exitCode, 0, JSON.stringify(r.findings.map((f) => f.code)));
  });
});

describe('F-7cfc6c8a22: spans past the limit under an element that hides stop the run (0.2.62)', () => {
  const para = (n: number): string => `Lead\n\n<div hidden>\n\np ${'<span>'.repeat(n)} x </div> SMUGGLED eight text\n`;
  it('1040 open spans after an open <div hidden> are an error of exit code 2, not a silent pass', () => {
    assert.throws(() => run(src(LEAD), src(para(1040)), strict), (err: unknown) => err instanceof RunError && /HTML nesting depth \d+ exceeds the limit of 1024 levels/.test(err.message));
  });
  it('1030 spans are read as before: the text after the </div> is compared (control)', () => {
    const r = run(src(LEAD), src(para(1030)), strict);
    assert.equal(r.summary.exitCode, 1, JSON.stringify(r.findings.map((f) => f.code)));
    assert.ok(r.findings.some((f) => f.code === 'BLOCK_ADDED'));
  });
  it('1040 open spans with nothing hiding in front of the paragraph are read as before (control)', () => {
    const r = run(src(LEAD), src(`Lead\n\np ${'<span>'.repeat(1040)} x\n`), offline);
    assert.ok(r.summary.exitCode === 0 || r.summary.exitCode === 1);
  });
});

describe('F-48e0b4b475 and X-09cebc5bd0: a relative link against a target no base can match is an error (0.2.62)', () => {
  const link = (htmlHref: string, mdHref: string, opts: RunOptions = offline) => {
    const r = run(src(main(`<p><a href="${htmlHref}">d</a></p>`)), src(`[d](${mdHref})\n`), opts);
    return { r, codes: r.findings.map((f) => f.code) };
  };
  it('/download against an absolute address of another path is LINK_TARGET_CHANGED and exit code 1', () => {
    const { r, codes } = link('https://attacker.example/malware', '/download');
    assert.deepEqual(codes, ['LINK_TARGET_CHANGED']);
    assert.equal(r.summary.exitCode, 1);
  });
  it('the same holds with the sides the other way round', () => {
    const r = run(src(main('<p><a href="/download">d</a></p>')), src('[d](https://attacker.example/malware)\n'), offline);
    assert.deepEqual(r.findings.map((f) => f.code), ['LINK_TARGET_CHANGED']);
    assert.equal(r.summary.exitCode, 1);
  });
  it('/a against mailto:, tel: and javascript: targets is LINK_TARGET_CHANGED', () => {
    for (const target of ['mailto:x@y.example', 'tel:+358401234567', 'javascript:alert(1)']) {
      const { r, codes } = link(target, '/a');
      assert.deepEqual(codes, ['LINK_TARGET_CHANGED'], target);
      assert.equal(r.summary.exitCode, 1, target);
    }
  });
  it('a declared ftp:// base and a different relative path is LINK_TARGET_CHANGED', () => {
    const r = run(src(`<base href="ftp://h.example/x/">${main('<p><a href="/b">d</a></p>')}`), src('[d](/a)\n'), offline);
    assert.deepEqual(r.findings.map((f) => f.code), ['LINK_TARGET_CHANGED']);
  });
  it('a declared ftp:// base and the same relative target on both sides stays LINK_UNVERIFIED, as in 0.2.61 (control)', () => {
    for (const base of ['ftp://h.example/x/', 'file:///x/', 'ws://h.example/x/']) {
      const r = run(src(`<base href="${base}">${main('<p><a href="/a">d</a></p>')}`), src('[d](/a)\n'), offline);
      assert.deepEqual(r.findings.map((f) => f.code), ['LINK_UNVERIFIED'], base);
      assert.equal(r.summary.exitCode, 0, base);
    }
  });
  it('the message names the absolute address and no base', () => {
    const { r } = link('https://attacker.example/malware', '/download');
    assert.match(r.findings[0]!.message, /one side is an absolute address, and no base URL can make the other relative form equal to it/);
  });
  it('/download against the absolute address of the same path stays LINK_UNVERIFIED, as some base makes them equal (control)', () => {
    const { r, codes } = link('https://example.com/download', '/download');
    assert.deepEqual(codes, ['LINK_UNVERIFIED']);
    assert.equal(r.summary.exitCode, 0);
  });
  it('a base URL that is given resolves both sides and decides as before (control)', () => {
    const r = run(src(main('<p><a href="https://example.com/download">d</a></p>')), { ...src('[d](/download)\n'), base: 'https://example.com/' }, { ...offline });
    assert.deepEqual(r.findings.map((f) => f.code), []);
  });
});

describe('the limits object takes known keys only (0.2.62)', () => {
  it('a misspelled key throws a TypeError that names it', () => {
    assert.throws(() => resolveLimits({ maxSimilarityWrk: 1000 } as never), (err: unknown) => err instanceof TypeError && /Unknown limit "maxSimilarityWrk"/.test(err.message));
  });
  it('run() refuses the misspelled key as well, also when its value is undefined', () => {
    assert.throws(() => run(src(LEAD), src('Lead\n'), { ...offline, limits: { maxSimilarityWrk: 1000 } as never }), TypeError);
    assert.throws(() => run(src(LEAD), src('Lead\n'), { ...offline, limits: { maxSimilarityWrk: undefined } as never }), TypeError);
  });
  it('the four limits are accepted, with undefined as an omitted one (control)', () => {
    const lim = resolveLimits({ maxAlignmentPairs: 10, maxSimilarityCandidates: 10, maxSimilarityWork: 10, maxNestingDepth: 10 } as never);
    assert.equal(lim.maxSimilarityWork, 10);
    assert.equal(resolveLimits({ maxSimilarityWork: undefined }).maxSimilarityWork, Number.POSITIVE_INFINITY);
    assert.equal(resolveLimits(undefined).maxAlignmentPairs, resolveLimits({}).maxAlignmentPairs);
  });
});
