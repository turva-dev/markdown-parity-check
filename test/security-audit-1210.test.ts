// Regression tests for the security audit of 2026-12-10 (Cloudflare's security-audit skill, run by an outside agent on
// 0.2.60 and verified by turva.dev's own readers). Neither fix moves the set of inputs that pass or fail.
//
// F-3ff997e0eb: readUnlessHidden kept, for every Markdown block read under raw HTML elements that hide it, a map with an
// entry per hiding element. A list of 8 000 items under 500 unclosed hidden spans, 37,6 KiB of Markdown, took 1 240 MiB of
// heap, and twice the items ran out of a 2 GiB heap. The blocks read one after another under the same hiding elements now
// share one group (HeldGroup), so the memory no longer grows with the number of hiding elements. The check runs the input
// in a child process under a heap limit of 320 MiB: 0.2.61 needs the same, under 160 MiB, with 1 hidden span or 500.
//
// F-a28fef60fc and X-969d7dd27d: a raw HTML block nested 40 000 levels and closed again was parsed whole by the wrapper
// stack and by visibleParts, in time that grows with the square of the depth (430 KiB took 7 s), before the extraction
// rejected it. The extraction now runs first and its parse stops once the tree is deeper than the limit for good, so
// the run stops with the same RunError. The timing check compares two sizes, never a limit in milliseconds.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { HtmlDepthError } from '../src/html.js';
import { extractMarkdown } from '../src/markdown.js';

const MARKDOWN = fileURLToPath(new URL('../src/markdown.js', import.meta.url));

function underHeapLimit(hiders: number, items: number, limitMiB: number): { status: number | null; out: string } {
  const script = `import { extractMarkdown } from ${JSON.stringify('file:///' + MARKDOWN.replace(/\\/g, '/'))};
const md = '<div>' + '<span hidden>'.repeat(${hiders}) + '\\n\\n' + '- a\\n'.repeat(${items});
const r = extractMarkdown(md, { maxDepth: 512 });
console.log('done ' + r.blocks.length);`;
  const r = spawnSync(process.execPath, [`--max-old-space-size=${limitMiB}`, '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, out: r.stdout + r.stderr };
}

describe('F-3ff997e0eb: blocks held under many hiding elements', () => {
  it('8 000 list items under 500 unclosed hidden spans fit a 320 MiB heap, as under 1 span', () => {
    for (const hiders of [1, 500]) {
      const r = underHeapLimit(hiders, 8000, 320);
      assert.equal(r.status, 0, `${hiders} hidden spans: ${r.out.slice(-300)}`);
      assert.match(r.out, /done 0/);
    }
  });

  it('the held items are still released by the end tag that lifts the spans out, in their place', () => {
    const md = '<b><span hidden>\n\n- one\n- two\n- three\n\n</b>\n\nafter\n';
    const r = extractMarkdown(md);
    assert.deepEqual(r.blocks.map((b) => b.text), ['one', 'two', 'three', 'after']);
    assert.deepEqual(r.blocks.map((b) => b.location.blockIndex), [0, 1, 2, 3]);
  });

  it('items that no end tag lifts out stay hidden', () => {
    const md = '<span hidden>\n\n- one\n- two\n\nafter\n';
    assert.deepEqual(extractMarkdown(md).blocks.map((b) => b.text), []);
  });
});

async function fastest(work: () => void, reps: number): Promise<number> {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < reps; i++) {
    const t0 = process.hrtime.bigint();
    work();
    best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return best;
}

describe('F-a28fef60fc and X-969d7dd27d: a raw HTML block nested far past the limit', () => {
  const balanced = (tag: string, n: number): string => `<div>${`<${tag}>`.repeat(n)}${`</${tag}>`.repeat(n)}</div>\n`;
  const rejects = (md: string): HtmlDepthError => {
    try {
      extractMarkdown(md);
    } catch (err) {
      assert.ok(err instanceof HtmlDepthError, String(err));
      return err;
    }
    assert.fail('the block was not rejected');
  };

  it('is rejected with the depth error the extraction gives, balanced or not', () => {
    for (const md of [balanced('q', 40000), balanced('div', 40000), `<div>${'<q>'.repeat(40000)}\n`]) {
      const err = rejects(md);
      assert.equal(err.limit, 1024);
      assert.equal(err.atLeast, true);
      assert.ok(err.depth > 1024 + 4096, String(err.depth));
    }
  });

  it('a block nested less deep than the stop margin is still reported with its exact depth', () => {
    const err = rejects(balanced('q', 2000));
    assert.equal(err.depth, 2001);
    assert.equal(err.atLeast, false);
  });

  it('the time to reject it does not grow with the square of the depth', async () => {
    const small = balanced('q', 10000);
    const large = balanced('q', 40000);
    const run = (md: string) => () => {
      try {
        extractMarkdown(md);
      } catch {
        // The rejection is the expected outcome; only its time is measured here.
      }
    };
    run(large)();
    const tSmall = await fastest(run(small), 5);
    const tLarge = await fastest(run(large), 5);
    // Four times the input: at most 4 ** 1.5 = 8 times the time. 0.2.60 took about 16 times, the square of four.
    assert.ok(tLarge < Math.max(tSmall, 1) * 8, `${tSmall.toFixed(1)} ms -> ${tLarge.toFixed(1)} ms`);
  });
});
