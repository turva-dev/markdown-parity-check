// The indexed link pairing and the counted number diff of 0.2.12 must give the same answer as the scans they
// replaced (outside review 2026-09-26, F09). A plain-loop reference is kept here and compared on random input, the
// way test/linear.test.ts does for the redaction. The reference is the old scan with the later pairing changes
// written in as plain loops: 0.2.13 (F08: links whose text occurs equally often on both sides pair in order; F11:
// what is left pairs by loose text) and 0.2.34 (MP-14: the full embedding search of oldPairLinks). So the pairLinks
// test compares today's indexed implementation with a plain-loop one of the same rules, not with the 0.2.12 code.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diffNumbers, pairLinks } from '../src/compare.js';
import type { Link } from '../src/model.js';
import { looseNormalize, relativeHrefExcludes, relativeHrefRelation } from '../src/normalize.js';

// Strips only U+0000 to U+0020 from both ends, the rule of trimHref in src/normalize.ts (MP-16), written here as an
// independent plain loop. String.prototype.trim would also strip the no-break space and the other Unicode spaces,
// which the URL parser keeps as part of the address.
function trimLow(href: string): string {
  let start = 0;
  let end = href.length;
  while (start < end && href.charCodeAt(start) <= 0x20) start++;
  while (end > start && href.charCodeAt(end - 1) <= 0x20) end--;
  return href.slice(start, end);
}

/** Whether a difference between two targets is an error and not a warning (0.3.1). */
function certain(a: Link, b: Link): boolean {
  if (a.resolved !== null && b.resolved !== null) return true;
  if (a.resolved === null && b.resolved === null) return relativeHrefRelation(a.rawHref, b.rawHref) !== 'uncertain';
  return a.resolved === null ? relativeHrefExcludes(a.rawHref, b.resolved!, false) : relativeHrefExcludes(b.rawHref, a.resolved, false);
}

function oldSameTarget(a: Link, b: Link): boolean {
  if (a.resolved !== null && b.resolved !== null) return a.resolved === b.resolved;
  if (a.resolved === null && b.resolved === null) return relativeHrefRelation(a.rawHref, b.rawHref) === 'same';
  return trimLow(a.rawHref) === trimLow(b.rawHref);
}

function oldPairLinks(hLinks: Link[], mLinks: Link[]) {
  const remaining = mLinks.map((l, i) => ({ l, i }));
  const pairs: Array<[number, number]> = [];
  let missing: number[] = [];
  // 0.2.34 (MP-14): the links of one text pair in order of occurrence. Equal counts pair one for one. With unequal counts the
  // shorter side pairs with the longer side's links when its targets embed in order there (checked exhaustively, not
  // greedily), otherwise the first links of the two sides pair by position and the surplus is missing or added.
  const planned = new Map<number, number>();
  for (const text of new Set(hLinks.map((l) => l.text))) {
    const hs = hLinks.map((l, i) => (l.text === text ? i : -1)).filter((i) => i >= 0);
    const ms = mLinks.map((l, i) => (l.text === text ? i : -1)).filter((i) => i >= 0);
    if (ms.length === 0) continue;
    const hShort = hs.length < ms.length;
    const [small, big] = hShort ? [hs, ms] : [ms, hs];
    const same = (s: number, b: number) => (hShort ? oldSameTarget(hLinks[s]!, mLinks[b]!) : oldSameTarget(hLinks[b]!, mLinks[s]!));
    const embed = (k: number, from: number): number[] | null => {
      if (k === small.length) return [];
      for (let j = from; j < big.length; j++) {
        if (!same(small[k]!, big[j]!)) continue;
        const rest = embed(k + 1, j + 1);
        if (rest) return [big[j]!, ...rest];
      }
      return null;
    };
    const hit = hs.length === ms.length ? null : embed(0, 0);
    small.forEach((s, k) => {
      const b = hit ? hit[k]! : big[k]!;
      if (hShort) planned.set(s, b);
      else planned.set(b, s);
    });
  }
  hLinks.forEach((_hl, hi) => {
    const idx = planned.has(hi) ? remaining.findIndex((r) => r.i === planned.get(hi)) : -1;
    if (idx < 0) {
      missing.push(hi);
      return;
    }
    pairs.push([hi, remaining.splice(idx, 1)[0]!.i]);
  });
  // 0.2.13 step 3: what is left pairs by loose text, in order.
  const still: number[] = [];
  for (const hi of missing) {
    const k = looseNormalize(hLinks[hi]!.text);
    const idx = k === '' ? -1 : remaining.findIndex((r) => looseNormalize(r.l.text) === k);
    if (idx < 0) still.push(hi);
    else pairs.push([hi, remaining.splice(idx, 1)[0]!.i]);
  }
  missing = still;
  pairs.sort((x, y) => x[0] - y[0]);
  return { pairs, missing, added: remaining.map((r) => r.i).sort((x, y) => x - y) };
}

function oldDiffNumbers(a: string[], b: string[]): { before: string[]; after: string[] } | null {
  if (a.length === b.length && a.every((v, i) => v === b[i])) return null;
  const remB = [...b];
  const before: string[] = [];
  for (const v of a) {
    const k = remB.indexOf(v);
    if (k >= 0) remB.splice(k, 1);
    else before.push(v);
  }
  const remA = [...a];
  const after: string[] = [];
  for (const v of b) {
    const k = remA.indexOf(v);
    if (k >= 0) remA.splice(k, 1);
    else after.push(v);
  }
  if (before.length === 0 && after.length === 0) return { before: a, after: b };
  return { before, after };
}

function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Link shapes that exercise every branch of sameTarget: resolved and unresolved, raw hrefs that differ only in
// surrounding space, relative forms that are the same under every base (./a and a) and forms that are not.
const TEXTS = ['a', 'b', 'Download', 'download', 'DOWNLOAD!', '***'];
const SHAPES: Array<Omit<Link, 'text'>> = [
  { rawHref: '/x', resolved: 'https://e.test/x' },
  { rawHref: ' /x ', resolved: 'https://e.test/x' },
  { rawHref: '/y', resolved: 'https://e.test/y' },
  { rawHref: 'https://e.test/x', resolved: 'https://e.test/x' },
  { rawHref: '/x', resolved: null },
  { rawHref: ' /x', resolved: null },
  // A no-break space is part of the address, so these two never pair with '/x' by trimmed text (MP-16).
  { rawHref: String.fromCharCode(0xa0) + '/x', resolved: null },
  { rawHref: String.fromCharCode(0xa0) + '/x', resolved: 'https://e.test/x' },
  { rawHref: './a', resolved: null },
  { rawHref: 'a', resolved: null },
  { rawHref: '../a', resolved: null },
  { rawHref: 'a', resolved: 'https://e.test/a' },
  { rawHref: 'http://[bad', resolved: null },
];

describe('indexed link pairing and counted number diff (0.2.12)', () => {
  it('pairLinks gives the same pairs as the plain-loop reference on random link lists', () => {
    const next = prng(20260926);
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!;
    const list = () => Array.from({ length: Math.floor(next() * 9) }, () => ({ text: pick(TEXTS), ...pick(SHAPES) }));
    let repaired = 0;
    for (let i = 0; i < 5000; i++) {
      const h = list();
      const m = list();
      const expected = oldPairLinks(h, m);
      // 0.3.1: when every link has a pair, pairs that cross go by position if the labels then agree one by one. A label of
      // punctuation alone, which the loose reading does not see, keeps the pair that its target gave. The pairs by label
      // stay when they tell as many changed targets.
      const crossed = expected.pairs.filter(([a, b]) => a !== b);
      if (crossed.length > 0 && expected.missing.length === 0 && expected.added.length === 0
        && crossed.every(([a]) => looseNormalize(h[a]!.text) !== '')
        && h.map((l) => looseNormalize(l.text)).join('\n') === m.map((l) => looseNormalize(l.text)).join('\n')) {
        const byPlace = h.map((_, k): [number, number] => [k, k]);
        const count = (ps: Array<[number, number]>): [number, number] => {
          const apart = ps.filter(([a, b]) => !oldSameTarget(h[a]!, m[b]!));
          return [apart.filter(([a, b]) => certain(h[a]!, m[b]!)).length, apart.length];
        };
        const [placeSure, placeAll] = count(byPlace);
        const [labelSure, labelAll] = count(expected.pairs);
        if (placeSure > labelSure || (placeSure === labelSure && placeAll > labelAll)) {
          repaired++;
          expected.pairs = byPlace;
        }
      }
      assert.deepEqual(pairLinks(h, m), expected, JSON.stringify({ h, m }));
    }
    assert.ok(repaired > 0, `repaired ${repaired}`);
  });

  it('diffNumbers gives the same result as the old scans on random lists', () => {
    const next = prng(3600281);
    const list = () => Array.from({ length: Math.floor(next() * 10) }, () => String(Math.floor(next() * 5)));
    for (let i = 0; i < 20000; i++) {
      const a = list();
      const b = list();
      assert.deepEqual(diffNumbers(a, b), oldDiffNumbers(a, b), JSON.stringify({ a, b }));
    }
  });
});
