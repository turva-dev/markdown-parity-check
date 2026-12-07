// Regression tests for release 0.2.55, item A: the end tag of a raw formatting element across a Markdown list or blockquote.
//
// A browser runs the adoption agency algorithm for the end tag of a formatting element, and its outer loop runs again for
// each special element open inside the element. A Markdown list (ul and li) and a blockquote are special elements, so
// "<b>", "- a", "<cite hidden>", "</b>" is read in rounds: the ul is the furthest block of the first, the li of the
// second, and in the last round no furthest block is left below the clone of the b, so every element from the top of the
// stack down to the clone is popped. The cite is closed and the text after the end tag is outside it (K1; 0.2.54 left
// everything the list item opened after it began open and hid that text, where 0.2.53 had read it right). The inner loop
// of each round also takes an element that is not on the list of active formatting elements, such as a span, off the
// stack, and the furthest block is inserted into the common ancestor: "<b>", "<span hidden>", a list, "</b>" moves the
// whole list, its items read before the end tag included, out of the hidden span (K2; the extractor decided when it read
// the item that the span hides it, and kept it out in every build up to 0.2.54).
// Every expectation below was read from a real browser's tree builder (DOMParser in the desktop app's built-in browser,
// 2026-12-06), with the Markdown rendered by micromark with GFM, not from the tool's own output. A test whose name ends in
// "(control)" is a shape 0.2.54 already read right; it passes on both builds.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractMarkdown } from '../src/markdown.js';

/** The markers (ZQ plus letters and a digit) the extraction reads, in the order of the source. */
const shown = (md: string, markers: string[]): string[] => {
  const text = JSON.stringify(extractMarkdown(md).blocks);
  return markers.filter((m) => text.includes(m));
};
const markersOf = (md: string): string[] => [...new Set(md.match(/ZQ[A-Z]+[0-9]*/g) ?? [])];

describe('K1: the text after the end tag of a raw formatting element across a list or blockquote', () => {
  // [name, Markdown, the markers the browser shows]
  const cases: [string, string, string[]][] = [
    ["a cite left open in a list item after a raw b end tag across the list (the item text after it)", "# T\n\n<b hidden>\n\n- ZQA1\n\n  <cite hidden>\n\n  </b>\n\n  ZQA2\n\nZQA3\n", ["ZQA2","ZQA3"]],
    ["a cite left open in a blockquote after a raw b end tag across it", "# T\n\n<b>\n\n> ZQC1\n>\n> <cite hidden>\n>\n> </b>\n>\n> ZQC2\n\nZQC3\n", ["ZQC1","ZQC2","ZQC3"]],
    ["a hidden i left open in a list item after a raw b end tag across the list (control)", "# T\n\n<b>\n\n- ZQD1\n\n  <i hidden>\n\n  </b>\n\n  ZQD2\n\nZQD3\n", ["ZQD1"]],
    ["a hidden div left open in a list item after a raw b end tag across the list (control)", "# T\n\n<b>\n\n- ZQE1\n\n  <div hidden>\n\n  </b>\n\n  ZQE2\n\nZQE3\n", ["ZQE1","ZQE3"]],
    ["a cite left open in a nested list item after a raw hidden b end tag", "# T\n\n<b hidden>\n\n1. x\n\n   - ZQF1\n\n     <cite hidden>\n\n     </b>\n\n     ZQF2\n\nZQF3\n", ["ZQF2","ZQF3"]],
    ["a cite left open in eight nested blockquotes, more rounds than the browser runs (control)", "# T\n\n<b>\n\n> > > > > > > > <cite hidden>\n\n> > > > > > > > </b>\n\n> > > > > > > > ZQG2\n\nZQG3\n", ["ZQG2","ZQG3"]],
    ["a raw b end tag across a list item with nothing left open (control)", "# T\n\n<b>\n\n- ZQH1\n\n  </b>\n\n  ZQH2\n\nZQH3\n", ["ZQH1","ZQH2","ZQH3"]],
    ["a cite left open in a list item after a raw b end tag with a span open before the list", "# T\n\n<b>\n<span>\n\n- ZQI1\n\n  <cite hidden>\n\n  </b>\n\n  ZQI2\n\nZQI3\n", ["ZQI1","ZQI2","ZQI3"]],
  ];
  for (const [name, md, expected] of cases) {
    it(name, () => {
      assert.deepEqual(shown(md, markersOf(md)), expected);
    });
  }
});

describe('K2: a list or blockquote that the end tag moves out of a hidden inline element', () => {
  const cases: [string, string, string[]][] = [
    ["a nested list that a raw b end tag moves out of a hidden span", "# T\n\n<b>\n<span hidden>\n\n- a\n\n  - ZQJ1\n\n  </b>\n\n  ZQJ2\n\nZQJ3\n", ["ZQJ1","ZQJ2","ZQJ3"]],
    ["a heading, code block and table in a list item that a raw b end tag moves out of a hidden q", "# T\n\n<b>\n<q hidden>\n\n- # ZQK1\n\n  ```\n  ZQK2\n  ```\n\n  | a | b |\n  |---|---|\n  | ZQK3 | c |\n\n  </b>\n\nZQK4\n", ["ZQK1","ZQK2","ZQK3","ZQK4"]],
    ["a list that a raw b end tag moves out of two hidden elements", "# T\n\n<b>\n<span hidden>\n<q hidden>\n\n- ZQL1\n\n  </b>\n\nZQL2\n", ["ZQL1","ZQL2"]],
    ["a list that a raw b end tag moves out of a hidden span next to a div", "# T\n\n<b>\n<span hidden>\n<div>\n\n- ZQM1\n\n  </b>\n\nZQM2\n", ["ZQM1","ZQM2"]],
    ["a list item that stays in a hidden span after a span end tag (control)", "# T\n\n<b>\n<span hidden>\n\n- ZQN1\n\n  </span>\n\n  ZQN2\n\n</b>\n\nZQN3\n", ["ZQN3"]],
    ["a paragraph before the list in the hidden span stays hidden, the list item comes out", "# T\n\n<b>\n<span hidden>\n\nZQO1\n\n- ZQO2\n\n  </b>\n\nZQO3\n", ["ZQO2","ZQO3"]],
    ["a list with two items that a raw b end tag moves out of a hidden span", "# T\n\n<b>\n<span hidden>\n\n- ZQQ1\n\n- ZQQ2\n\n  </b>\n\nZQQ3\n", ["ZQQ1","ZQQ2","ZQQ3"]],
    ["a list a raw b end tag at the top level leaves in a hidden span (control)", "# T\n\n<b>\n<span hidden>\n\n- ZQR1\n\n</b>\n\nZQR2\n", ["ZQR2"]],
    ["a list moved out of a hidden span with a hidden p open in an item", "# T\n\n<b>\n<span hidden>\n\n- ZQS1\n\n  <p hidden>\n\n  </b>\n\n  ZQS2\n\nZQS3\n", ["ZQS1","ZQS2","ZQS3"]],
    ["a list moved out of a hidden span with a link open in an item", "# T\n\n<b>\n<span hidden>\n\n- ZQT1\n\n  <a href=\"https://example.com/x\">\n\n  </b>\n\n  ZQT2\n\nZQT3\n", ["ZQT1","ZQT2","ZQT3"]],
    ["a list moved out of a hidden q by the end tag of an i", "# T\n\n<i>\n<q hidden>\n\n- ZQS1\n\n  </i>\n\nZQT1\n", ["ZQS1","ZQT1"]],
    ["a list moved out of a hidden span by the end tag of a b", "# T\n\n<b>\n<span hidden>\n\n- ZQS2\n\n  </b>\n\nZQT2\n", ["ZQS2","ZQT2"]],
    ["a blockquote moved out of a hidden span by the end tag of a b", "# T\n\n<b>\n<span hidden>\n\n> ZQS3\n>\n> </b>\n\nZQT3\n", ["ZQS3","ZQT3"]],
    ["a hidden b that holds the list, with a span open (control)", "# T\n\n<b hidden>\n<span>\n\n- ZQS4\n\n  </b>\n\nZQT4\n", ["ZQT4"]],
    ["a span end tag in a list item, the list stays in the hidden span (control)", "# T\n\n<b>\n<span hidden>\n\n- ZQS5\n\n  </span>\n\nZQT5\n", []],
    ["a hidden div across the list stays hidden (control)", "# T\n\n<b>\n<div hidden>\n\n- ZQS6\n\n  </b>\n\nZQT6\n", []],
    ["a hidden i across the list stays hidden (control)", "# T\n\n<b>\n<i hidden>\n\n- ZQS7\n\n  </b>\n\nZQT7\n", []],
  ];
  for (const [name, md, expected] of cases) {
    it(name, () => {
      assert.deepEqual(shown(md, markersOf(md)), expected);
    });
  }

  it('keeps the blocks in the order of the source and numbers them again', () => {
    const md = '# T\n\nbefore\n\n<b>\n<span hidden>\n\n- ZQA1\n\n- ZQA2\n\n  </b>\n\nZQA3\n\nafter\n';
    const blocks = extractMarkdown(md).blocks;
    assert.deepEqual(blocks.map((b) => b.text), ['T', 'before', 'ZQA1', 'ZQA2', 'ZQA3', 'after']);
    assert.deepEqual(blocks.map((b) => b.location.blockIndex), [0, 1, 2, 3, 4, 5]);
  });

  it('reports the issue of a block that comes out, and none of one that stays hidden', () => {
    const out = extractMarkdown('# T\n\n<b>\n<span hidden>\n\n- ZQB1\n\n  [^n]: ZQB2\n\n  </b>\n\nZQB3\n');
    assert.deepEqual(out.issues.map((i) => i.code), ['MARKDOWN_FOOTNOTE_NOT_COMPARED']);
    const stays = extractMarkdown('# T\n\n<b>\n<span hidden>\n\n- ZQB1\n\n  [^n]: ZQB2\n\n  </span>\n\nZQB3\n');
    assert.deepEqual(stays.issues.map((i) => i.code), []);
    assert.deepEqual(stays.blocks.map((b) => b.text), ['T']);
  });
});

describe('K2: the id the tool writes into its own prefix (check round 8)', () => {
  // The prefix that a raw block is read behind carries an id on each hiding element that an end tag can lift out from
  // around a list (data-markdown-parity-check-id). The same attribute written by the document on a visible element of
  // its own must not release what the real hiding element holds: a browser shows nothing of the first input (DOMParser
  // on the micromark output, 2026-12-07), as 0.2.54 did. The id marks are not counted toward the raw HTML wrapper limit
  // either, so the limit stays where 0.2.54 drew it. Both tests pass on 0.2.54 and failed on the first build of 0.2.55.
  it('an id mark that the document writes releases nothing (control)', () => {
    const md = '# T\n\n<span hidden>\n\n<b>\n\n<span data-markdown-parity-check-id="1">\n\n- ZQU1\n\n  ZQU2\n\n  </b>\n\n  ZQU3\n\nZQU4\n';
    assert.deepEqual(shown(md, markersOf(md)), []);
  });

  it('the id marks do not count toward the raw HTML wrapper limit (control)', () => {
    const md = '# T\n\n' + '<span hidden>\n\n'.repeat(100) + '<hr>\n\n'.repeat(600) + 'ZQV1\n';
    assert.doesNotThrow(() => extractMarkdown(md));
  });
});
