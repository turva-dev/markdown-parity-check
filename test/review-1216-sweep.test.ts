// A sweep over every code point, for each public function that masks user information (K7 of the Antigravity runs of
// 2026-12-16, n31): the code point stands between two slashes in front of user:secret@host, and at the start of the
// target, and after two slashes (fifth check round: "//" + U+2800 + "/user:secret@host" was shown whole, because the URL
// parser reads the gap as the host). The canary may be shown only for the characters of a short documented list. The list is the point: a class
// of characters that hides user information is found here by the next change that opens a gap, and not by the next outside
// review. No dependency: the sweep is a plain loop, and it reports the code points that leak. The secret is a made-up
// canary value, no real credential. The run time of the whole file is printed by the last test.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as core from '../src/core.js';
import { maskUrl, redactText } from '../src/normalize.js';

const CANARY = 'SECRET_CANARY';
const LAST = 0x10ffff;

/** One code point as a string, a lone surrogate included. */
const point = (n: number): string => (n >= 0xd800 && n <= 0xdfff ? String.fromCharCode(n) : String.fromCodePoint(n));
const hex = (n: number): string => `U+${n.toString(16).toUpperCase().padStart(4, '0')}`;

/** The characters that may leave the canary visible, and why:
 * - the printable ASCII characters U+0021 to U+007E are real characters of a path: "/a/user:secret@host" is a path, and
 *   so is "a//user:secret@host", which both readers take as a path (docs/masking.md, the shapes that are not masked);
 * - in running text, white space ends a word (every character that a regular expression's \s matches, the Unicode spaces
 *   included), so "/ /user:secret@host" is two words and the second is a relative path (docs/masking.md, the report text
 *   is read per word). Words joined by U+00A0 are ordinary prose, and reading them as one token was measured and refused. */
function allowed(n: number, runningText: boolean): boolean {
  if (n >= 0x21 && n <= 0x7e) return true;
  return runningText && /\s/u.test(point(n));
}

function sweep(name: string, fn: (text: string) => string, runningText: boolean): { gap: string[]; start: string[]; host: string[] } {
  const gap: string[] = [];
  const start: string[] = [];
  const host: string[] = [];
  for (let n = 0; n <= LAST; n++) {
    const c = point(n);
    if (allowed(n, runningText)) continue;
    let g: string;
    let s: string;
    let h: string;
    try {
      g = fn(`/${c}/user:${CANARY}@host.example/x`);
      s = fn(`${c}//user:${CANARY}@host.example/x`);
      h = fn(`//${c}/user:${CANARY}@host.example/x`);
    } catch (err) {
      throw new Error(`${name} threw for ${hex(n)}: ${(err as Error).message}`);
    }
    if (g.includes(CANARY)) gap.push(hex(n));
    if (s.includes(CANARY)) start.push(hex(n));
    if (h.includes(CANARY)) host.push(hex(n));
  }
  return { gap, start, host };
}

type EnteredMask = (value: string, kind?: 'address' | 'selector') => string;
const entered = (core as unknown as Record<string, unknown>)['maskEnteredValue'] as EnteredMask | undefined;

const started = Date.now();
const timings: string[] = [];

function check(name: string, fn: (text: string) => string, runningText: boolean): void {
  it(`${name}: no code point between two slashes or at the start shows the canary`, () => {
    const t0 = Date.now();
    const { gap, start, host } = sweep(name, fn, runningText);
    timings.push(`${name} ${Date.now() - t0} ms`);
    assert.deepEqual(gap.slice(0, 40), [], `${gap.length} code points leak between two slashes`);
    assert.deepEqual(start.slice(0, 40), [], `${start.length} code points leak at the start`);
    assert.deepEqual(host.slice(0, 40), [], `${host.length} code points leak after two slashes`);
  });
}

describe('K7: every code point U+0000 to U+10FFFF as the gap and as the first character', () => {
  it('maskHref is the same function as maskUrl (one sweep covers both)', () => {
    assert.equal(core.maskHref, core.maskUrl);
  });
  check('maskUrl', maskUrl, false);
  check('redactText', redactText, true);
  it('maskEnteredValue is exported (the sweeps of its two kinds need it)', () => {
    assert.equal(typeof entered, 'function');
  });
  check('maskEnteredValue address', (t) => entered!(t, 'address'), false);
  check('maskEnteredValue selector', (t) => entered!(t, 'selector'), false);
  it('the documented list is real: a printable ASCII gap leaves the canary visible, so the sweep tests something (negative control)', () => {
    assert.ok(maskUrl(`/a/user:${CANARY}@host.example/x`).includes(CANARY));
    assert.ok(!maskUrl(`/${String.fromCharCode(0x200b)}/user:${CANARY}@host.example/x`).includes(CANARY));
  });
  it('a gap after two slashes, with or without a scheme and a third slash, is masked (fifth check round)', () => {
    for (const lead of ['//', '///', 'https://', 'https:///', 'ftp:///', '\\\\']) {
      for (const n of [0x2800, 0x345, 0x200b, 0x3000, 0xa0, 0x301, 0xfffd, 0x20dd]) {
        const text = `${lead}${point(n)}/user:${CANARY}@host.example/x`;
        assert.ok(!maskUrl(text).includes(CANARY), `maskUrl ${lead} ${hex(n)}`);
        assert.ok(!entered!(text, 'address').includes(CANARY), `maskEnteredValue ${lead} ${hex(n)}`);
        if (!/\s/u.test(point(n))) assert.ok(!redactText(`see ${text} ok`).includes(CANARY), `redactText ${lead} ${hex(n)}`);
      }
    }
  });
  it('reports the run time', () => {
    console.log(`# K7 sweep: ${timings.join(', ')}; whole file ${Date.now() - started} ms`);
    assert.ok(true);
  });
});
