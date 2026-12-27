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

// Up to 0.2.77 tags past the nesting limit were read as text with a warning. Since 0.3.0 they stop the run with exit code
// 2, as the same page does on the HTML side.
describe('M8: inline HTML past the nesting limit never passes without a finding (0.2.65)', () => {
  // Each tail with the text a browser shows for it, which is what the HTML side carries.
  const tails: Array<[string, string]> = [
    ['Hello <div>world', 'Lead Hello world'],
    ['Hello <a href="https://x.example/">link', 'Lead Hello link'],
    ['Hello world', 'Lead Hello world'],
  ];
  for (const [tail, shown] of tails) {
    it(`1040 open <span> and the tail "${tail}" stop the run`, () => {
      const md = `Lead ${'<span>'.repeat(1040)} ${tail}\n`;
      assert.throws(() => run(src(main(`<p>${shown}</p>`)), src(md), strict), /HTML nesting depth \d+ exceeds the limit of 1024 levels/);
      assert.throws(() => run(src(main(`<p>${shown}</p>`)), src(md), offline), /HTML nesting depth \d+ exceeds the limit of 1024 levels/);
    });
  }
  it('a hidden tail stops it too (control)', () => {
    for (const tail of ['<div hidden>secret', '<b hidden>secret']) {
      assert.throws(() => run(src(main('<p>Lead Hello</p>')), src(`Lead ${'<span>'.repeat(1040)} Hello ${tail}\n`), offline), /HTML nesting depth/);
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
