// Regressions for the outside review of 2026-12-26: two inputs whose time grew faster than their size (0.3.1). Each is
// timed against the same work on a smaller input, so the speed of the machine does not decide the result.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { align } from '../src/align.js';
import type { Block } from '../src/model.js';
import { run, type SourceInput } from '../src/run.js';

/** The shortest of a few runs, in milliseconds. */
function fastest(fn: () => void): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 4; i++) {
    const start = performance.now();
    fn();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

describe('time that follows the size of the input', () => {
  it('a line of ";//" after a line break: four times the text takes nowhere near sixteen times the time', () => {
    const check = (n: number): void => {
      const text = `x\n${';//'.repeat(n)}`;
      const input = (body: string): SourceInput => ({ body, base: null, meta: { kind: 'file', bytes: body.length, baseUrl: null } });
      assert.equal(run(input(`<main><p>${text}</p></main>`), input(`${text}\n`), { strict: false, mode: 'offline' }).findings.length, 0);
    };
    check(2000);
    const small = fastest(() => check(40000));
    const large = fastest(() => check(160000));
    assert.ok(large < small * 8 + 60, `${small.toFixed(1)} ms and ${large.toFixed(1)} ms`);
  });

  it('blocks whose links have long addresses align in about the time of blocks with short ones', () => {
    const blocks = (n: number, address: string): Block[] => Array.from({ length: n }, (_, i) => ({
      type: 'paragraph', text: 'x', loose: 'x', numbers: [], location: { blockIndex: i }, links: [{ text: 'x', rawHref: address, resolved: address }],
    }));
    const time = (length: number): number => {
      const start = `https://example.com/${'%E2%82%AC'.repeat(length)}`;
      const [a, b] = [blocks(1000, `${start}1`), blocks(1000, `${start}2`)];
      return fastest(() => align(a, b));
    };
    time(10);
    const short = time(1);
    const long = time(4000);
    assert.ok(long < short * 4 + 40, `${short.toFixed(1)} ms and ${long.toFixed(1)} ms`);
  });
});
