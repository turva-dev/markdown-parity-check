// Regression tests for release 0.2.65 (M8 and M9 of the outside audit of 2026-12-15): an inline-HTML fallback that passed
// without a finding, and a protocol-relative or empty href against a link of another host or scheme that stayed a warning.
// Every test that is not named "(control)" fails on 0.2.64.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { run, type RunOptions, type SourceInput } from '../src/run.js';

const strict: RunOptions = { strict: true, mode: 'offline' };
const offline: RunOptions = { strict: false, mode: 'offline' };
const src = (body: string): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base: null });
const main = (body: string): string => `<main>${body}</main>`;

describe('M8: the inline-HTML fallback never passes without a finding (0.2.65)', () => {
  // Each tail with the text a browser shows for it, which is what the HTML side carries.
  const tails: Array<[string, string]> = [
    ['Hello <div>world', 'Lead Hello world'],
    ['Hello <a href="https://x.example/">link', 'Lead Hello link'],
    ['Hello world', 'Lead Hello world'],
  ];
  for (const [tail, shown] of tails) {
    it(`1040 open <span> and the tail "${tail}" carries a finding and fails under --strict`, () => {
      const md = `Lead ${'<span>'.repeat(1040)} ${tail}\n`;
      const r = run(src(main(`<p>${shown}</p>`)), src(md), strict);
      assert.ok(r.findings.some((f) => f.code === 'MARKDOWN_INLINE_HTML_UNSUPPORTED'), JSON.stringify(r.findings.map((f) => f.code)));
      assert.equal(r.summary.exitCode, 1, JSON.stringify(r.findings.map((f) => f.code)));
    });
  }
  it('the finding of a plain fallback is a warning of MARKDOWN_INLINE_HTML_UNSUPPORTED and exit code 0 by default', () => {
    const r = run(src(main('<p>Lead Hello world</p>')), src(`Lead ${'<span>'.repeat(1040)} Hello <div>world\n`), offline);
    const codes = r.findings.map((f) => f.code);
    assert.ok(codes.includes('MARKDOWN_INLINE_HTML_UNSUPPORTED'), JSON.stringify(codes));
    assert.equal(r.summary.exitCode, 0);
    assert.ok(r.findings.every((f) => f.severity === 'warning'), JSON.stringify(r.findings));
  });
  it('a hidden tail still fails without --strict (control)', () => {
    for (const tail of ['<div hidden>secret', '<b hidden>secret']) {
      const r = run(src(main('<p>Lead Hello</p>')), src(`Lead ${'<span>'.repeat(1040)} Hello ${tail}\n`), offline);
      assert.equal(r.summary.exitCode, 1, tail + JSON.stringify(r.findings.map((f) => f.code)));
    }
  });
  it('1000 open spans are below the limit and carry no finding of the fallback (control)', () => {
    const r = run(src(main('<p>Lead Hello</p>')), src(`Lead ${'<span>'.repeat(1000)} Hello\n`), strict);
    assert.deepEqual(r.findings, []);
    assert.equal(r.summary.exitCode, 0);
  });
});

describe('M9: a href that names another host or a non-web scheme is an error also without a base URL (0.2.65)', () => {
  const link = (htmlHref: string, mdHref: string, opts: RunOptions = offline) => {
    const r = run(src(main(`<p><a href="${htmlHref}">d</a></p>`)), src(`[d](${mdHref})\n`), opts);
    return { r, codes: r.findings.map((f) => f.code) };
  };
  const pairs: Array<[string, string]> = [
    ['//evil.example/phish', 'https://good.example/login'],
    ['https://good.example/login', '//evil.example/phish'],
    ['//evil.example/phish', 'javascript:alert(1)'],
    ['javascript:alert(1)', '//evil.example/phish'],
    ['', 'javascript:alert(1)'],
    ['javascript:alert(1)', ''],
    ['', 'mailto:user@example.com'],
  ];
  for (const [h, m] of pairs) {
    it(`"${h}" against "${m}" is LINK_TARGET_CHANGED and exit code 1`, () => {
      const { r, codes } = link(h, m);
      assert.deepEqual(codes, ['LINK_TARGET_CHANGED']);
      assert.equal(r.summary.exitCode, 1);
    });
  }
  it('//host against an absolute address of the same host and another path is LINK_TARGET_CHANGED', () => {
    const { codes } = link('//good.example/a', 'https://good.example/b');
    assert.deepEqual(codes, ['LINK_TARGET_CHANGED']);
  });
  it('//host/a against //host/b on the same host is LINK_TARGET_CHANGED without a declared base, as before (control)', () => {
    const { r, codes } = link('//good.example/a', '//good.example/b');
    assert.deepEqual(codes, ['LINK_TARGET_CHANGED']);
    assert.equal(r.summary.exitCode, 1);
  });
  it('//host against an absolute address of the same host and the same path is not an error (control)', () => {
    const { r } = link('//good.example/a', 'https://good.example/a');
    assert.equal(r.summary.exitCode, 0, JSON.stringify(r.findings.map((f) => f.code)));
  });
  it('another port is another origin: //host:8443 and //host:80 against https://host are LINK_TARGET_CHANGED, in both directions', () => {
    for (const [h, m] of [['//good.example:8443/p', 'https://good.example/p'], ['//good.example:80/p', 'https://good.example/p'], ['https://good.example:8443/p', '//good.example/p'], ['https://good.example/p', '//good.example:8443/p']] as const) {
      const { r, codes } = link(h, m);
      assert.deepEqual(codes, ['LINK_TARGET_CHANGED'], `${h} ${m}`);
      assert.equal(r.summary.exitCode, 1, `${h} ${m}`);
    }
  });
  it('the default port of the scheme is the same origin and stays a warning, in both directions (control)', () => {
    for (const [h, m] of [['//good.example:443/p', 'https://good.example/p'], ['https://good.example/p', '//good.example:443/p']] as const) {
      const { r, codes } = link(h, m);
      assert.ok(!codes.includes('LINK_TARGET_CHANGED'), `${h} ${m} ${JSON.stringify(codes)}`);
      assert.equal(r.summary.exitCode, 0, `${h} ${m}`);
    }
  });
  it('an empty href against a relative path stays a warning, as before (control)', () => {
    const { r, codes } = link('', '/a');
    assert.ok(!codes.includes('LINK_TARGET_CHANGED'), JSON.stringify(codes));
    assert.equal(r.summary.exitCode, 0);
  });
});
