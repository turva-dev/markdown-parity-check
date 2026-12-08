// Regression tests for the ag-0257 patch series over markdown-parity-check 0.2.56.
// Expectations come from parse5 8.1.1 with scriptingEnabled: false, except rows explicitly labelled
// with Chrome 156, measured 2026-12-07 or 2026-12-08.
// Tests without "(control)" or "(known limit)" fail on 0.2.56 and pass after the fix, except "does not emit
// MARKDOWN_RAW_HTML_PARSED when a held raw HTML block stays hidden", which passes on both; "(control)" tests pass on both.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractHtml, HtmlDepthError } from '../src/html.js';
import { extractMarkdown } from '../src/markdown.js';
import { scopeIgnoresEndTag, strayTablePart, tableStartPops } from '../src/endtag.js';

const page = (body: string): string => `<!doctype html><html><head><title>T</title></head><body><main><h1>T</h1>${body}</main></body></html>`;

const markersOf = (input: string): string[] => {
  const seen = new Set<string>();
  for (const m of input.match(/ZQ[A-Z]+[0-9]+/g) ?? []) seen.add(m);
  return [...seen].sort();
};

const shown = (side: 'html' | 'md', input: string): string[] => {
  const blocks = side === 'md' ? extractMarkdown(input).blocks : extractHtml(page(input)).blocks;
  const seen = new Set<string>();
  for (const b of blocks) {
    for (const m of b.text.match(/ZQ[A-Z]+[0-9]+/g) ?? []) seen.add(m);
  }
  return markersOf(input).filter((m) => seen.has(m));
};

const runCases = (cases: Array<['html' | 'md', string, string[], boolean, 'known limit'?]>): void => {
  for (const [side, input, expected, control, note] of cases) {
    const suffix = note === 'known limit' ? ' (known limit)' : control ? ' (control)' : '';
    const label = `${side} ${JSON.stringify(input).slice(0, 140)}${suffix}`;
    it(label, () => {
      assert.deepEqual(shown(side, input), expected.slice().sort());
    });
  }
};

describe('Item 1(a): font start tag with color, face or size in svg or math breaks out', () => {
  runCases([
    ["html", "<svg><font color=red>ZQA1", ["ZQA1"], false],
    ["html", "<svg><font face=\"sans\">ZQA2", ["ZQA2"], false],
    ["html", "<svg><font size=3>ZQA3", ["ZQA3"], false],
    ["html", "<math hidden><font color>ZQA4", ["ZQA4"], false],
    ["html", "<svg><font color=\"red\"/>ZQA5", ["ZQA5"], false],
    ["html", "<math><font size=1 hidden>ZQA6<p>ZQA7", [], false],
    ["html", "<table hidden><svg><font color=red>ZQA8", ["ZQA8"], false],
    ["md", "<svg>\n<font color=\"red\" hidden>\n\nZQA9\n", [], false],
    ["md", "<svg hidden>\n<font color=\"red\">\nZQA16\n", ["ZQA16"], false],
    ["html", "<svg><font id=x>ZQA10", [], true],
    ["html", "<svg><font id=\"x\"/>ZQA11", [], true],
    ["html", "<svg><desc><font color=red>ZQA12</desc>ZQA13", [], true],
    ["html", "<math><mtext><font color=red>ZQA14</mtext>ZQA15", ["ZQA14", "ZQA15"], true],
  ]);
});

describe('Item 1(b): form and colgroup end tags respect template and current node', () => {
  runCases([
    ["html", "<form hidden><template></form>ZQB1", [], false],
    ["html", "<form hidden><template></form><svg></br>ZQB2", [], false],
    ["html", "<table><colgroup hidden><template></colgroup>ZQB3", [], false],
    ["html", "<table><colgroup hidden><div hidden></colgroup>ZQB4", [], false],
    ["html", "<table><colgroup hidden><svg></colgroup>ZQB5", [], false],
    ["html", "<form hidden><template></form></template>ZQB6", [], false],
    ["md", "<form hidden>\n<template>\n</form>\n\nZQB7\n", [], false],
    ["html", "<template><form hidden><div></form>ZQB8</template>ZQB9", ["ZQB9"], true],
    ["html", "<table><colgroup hidden><col></colgroup>ZQB10", ["ZQB10"], true],
    ["html", "<table><colgroup hidden><template></template></colgroup>ZQB11", ["ZQB11"], true],
    ["html", "<math><colgroup><g></colgroup></math>ZQB12", ["ZQB12"], true],
    ["html", "<table><colgroup hidden><span>ZQB13</colgroup>ZQB14", ["ZQB13", "ZQB14"], true],
    ["html", "<table><colgroup hidden><span hidden>ZQB15</colgroup>ZQB16", [], false],
    ["html", "<table><colgroup hidden>ZQB17<form>ZQB18", ["ZQB17", "ZQB18"], false],
    ["md", "<table><colgroup hidden>\n\nZQB19\n\n<form>ZQB20\n", ["ZQB19", "ZQB20"], false],
    ["html", "<table><colgroup hidden><template><form>ZQB21", [], true],
  ]);

  it('scopeIgnoresEndTag respects template scope for </form> and current-node rules for </colgroup> and </col>', () => {
    assert.equal(scopeIgnoresEndTag(['template', 'form'], 'form'), true);
    assert.equal(scopeIgnoresEndTag(['div', 'form'], 'form'), false);
    assert.equal(scopeIgnoresEndTag(['colgroup', 'table'], 'colgroup'), false);
    assert.equal(scopeIgnoresEndTag(['template', 'colgroup', 'table'], 'colgroup'), true);
    assert.equal(scopeIgnoresEndTag(['span', 'colgroup', 'table'], 'colgroup'), true);
    assert.equal(scopeIgnoresEndTag(['colgroup', 'table'], 'col'), true);
    assert.equal(scopeIgnoresEndTag(['g', 'colgroup', 'math'], 'colgroup', () => 2, true), false);
    assert.equal(scopeIgnoresEndTag(['g', 'col', 'math'], 'col', () => 2, true), false);
  });
});

describe('Item 1(c): form start tag in svg or math opens a foreign element even when form is open', () => {
  runCases([
    ["html", "<form hidden><svg><form hidden></form></p>ZQC1", [], false],
    ["html", "<form><svg><form></form></br>ZQC2", [], false],
    ["html", "<form hidden><math><form hidden></form></p>ZQC3", [], false],
    ["html", "<form><svg><form></form></p>ZQC4", [], false],
    ["md", "<form hidden>\n<svg>\n<form></form>\n</p>\n\nZQC5\n", [], false],
    ["html", "<div><form hidden></div><form>ZQC6", ["ZQC6"], true],
    ["html", "<form hidden><form>ZQC7</form>ZQC8", ["ZQC8"], true],
    ["html", "<svg><form><desc><form hidden>ZQC9</form>ZQC10</desc></svg>ZQC11", ["ZQC11"], true],
    ["html", "<table hidden><math><mtext><form>ZQC12", ["ZQC12"], true],
    ["html", "<button><math><mtext><button>ZQC13</button>ZQC14</mtext></math>ZQC15", [], false],
    ["html", "<button><svg><desc><button>ZQC16</button>ZQC17</desc></svg>ZQC18", [], false],
    ["html", "<nobr hidden><math><mtext><nobr>ZQC19</nobr>ZQC20</mtext></math>ZQC21", [], false],
    ["html", "<a href=\"/x\" hidden><math><mtext><a href=\"/y\">ZQC22</a>ZQC23</mtext></math>ZQC24", ["ZQC24"], false],
    ["html", "<button><button>ZQC25</button>ZQC26", ["ZQC26"], true],
    ["html", "<nobr hidden><nobr>ZQC27</nobr>ZQC28", ["ZQC27", "ZQC28"], true],
    ["html", "<a href=\"/x\" hidden><a href=\"/y\">ZQC29</a>ZQC30", ["ZQC29", "ZQC30"], true],
    ["md", "<a href=\"/x\" hidden>\n\n<math>\n<mi>\n\n<div><a href=\"/y\">ZQC31</a></div>\n\n</mi>\n</math>ZQC32\n", ["ZQC32"], false],
    ["md", "<a href=\"/x\" hidden>\n\n<math>\n<mi>\n\n<div><a href=\"/y\">ZQC33</a></div>\n\nZQC34\n", [], false],
    ["md", "<a href=\"/x\" hidden>\n\n<table>\n\n<div><a href=\"/y\">ZQC35</a></div>\n\n<tr><td>ZQC36</td></tr>\n", [], false],
    ["md", "<div>\n<a href=\"/x\" hidden>\n<table>\n\n<div><a href=\"/y\">ZQC37</a></div>\n\n<tr><td>ZQC38</td></tr>\n\n</table>\n\nZQC39\n", ["ZQC39"], false],
    ["md", "<div>\n<a href=\"/x\">\n<table>\n\n<div><a href=\"/y\">ZQC40</a></div>\n\n<tr><td>ZQC41</td></tr>\n\n</table>\n\nZQC42\n", ["ZQC40", "ZQC41", "ZQC42"], true],
    // Detached hidden <a> above <table> keeps foster-parented Markdown and raw HTML hidden until </table> closes it.
    ["md", "<a href=\"/x\" hidden>\n\n<table>\n\n<div><a href=\"/y\">ZQC43</a></div>\n\n<tr><td>ZQC44</td></tr>\n\nZQC45\n", [], false],
    ["md", "<a href=\"/x\" hidden>\n\n<table>\n\n<div><a href=\"/y\">ZQC46</a></div>\n\n<div>ZQC47</div>\n\n</table>\n\nZQC48\n", ["ZQC48"], false],
    // Control: a plain hidden <table> (not held by a detached ancestor) still foster-parents visible Markdown.
    ["md", "<table hidden>\n\nZQC49\n", ["ZQC49"], true],
  ]);
});

describe('Item 1(d): elements in math with HTML SKIP_TAGS names are visible MathML elements', () => {
  runCases([
    ["html", "<math><template><mtext><p></template>ZQD1", ["ZQD1"], false],
    ["html", "<math><button>ZQD2", ["ZQD2"], false],
    ["html", "<math><form>ZQD3", ["ZQD3"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math><select>ZQD4", ["ZQD4"], false],
    ["html", "<math><script>ZQD5</script>", ["ZQD5"], false],
    ["html", "<math><style>ZQD6</style>", ["ZQD6"], false],
    ["html", "<math><noscript>ZQD7</noscript>", ["ZQD7"], false],
    ["html", "<math><nav>ZQD8", ["ZQD8"], false],
    ["html", "<math><iframe>ZQD9</iframe>", ["ZQD9"], false],
    ["html", "<math><canvas>ZQD10", ["ZQD10"], false],
    ["html", "<math><object>ZQD11", ["ZQD11"], false],
    ["html", "<math><map>ZQD12", ["ZQD12"], false],
    ["html", "<math><input hidden>ZQD13", [], false],
    ["html", "<math><textarea>ZQD14</textarea>", ["ZQD14"], false],
    ["html", "<math><dialog>ZQD15", ["ZQD15"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math><svg>ZQD16", ["ZQD16"], false],
    ["html", "<math><input hidden>ZQD17</input>ZQD18", ["ZQD18"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math><svg><mi><button>ZQD30</button>ZQD31", ["ZQD31"], false],
    ["md", "<math>\n<form><annotation-xml encoding=\"text/html\">\n\nZQD19\n", ["ZQD19"], false],
    ["md", "<math>\n<button>ZQD20</button>\n", ["ZQD20"], false],
    ["md", "<math>\n<template>\n<mtext>\n\nZQD21\n", ["ZQD21"], false],
    ["html", "<math><embed>ZQD22", ["ZQD22"], true],
    ["html", "<math><mtext><button>ZQD23</button>ZQD24", ["ZQD24"], true],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math><annotation-xml><svg>ZQD25", [], true],
    ["html", "<math><button hidden>ZQD26</button>ZQD27", ["ZQD27"], true],
    ["html", "<svg><button>ZQD28", [], true],
    ["html", "<math><input hidden/>ZQD32", ["ZQD32"], true],
    // Chrome 156, measured 2026-12-08 (diff-item1-md-177)
    ["md", "<table><colgroup hidden>ZQM1\n\n<annotation-xml encoding=\"text/html\">\n\n<math>\n<select>ZQM2\n\n# ZQM3\n\n</colgroup>ZQM4\n\n<form>ZQM5\n", ["ZQM1", "ZQM2", "ZQM3", "ZQM4", "ZQM5"], false],
  ]);

  it('does not treat a MathML <input type="checkbox"> as a task-list checkbox', () => {
    const blocks = extractHtml(page('<ul><li><math><input type="checkbox" checked>ZQD29')).blocks;
    const item = blocks.find((b) => b.text.includes('ZQD29'));
    assert.ok(item?.list !== undefined);
    assert.equal(item.list.checked, null);
  });
});

describe('Item 2: MathML-outer mixed-case elements closed across nested svg', () => {
  runCases([
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math><clipPath><svg><mi></clipPath><p>ZQEA1", ["ZQEA1"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math><clipPath hidden><svg><mi></clipPath><p>ZQEA2", ["ZQEA2"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math hidden><clipPath><svg><mi></clipPath><p>ZQEA3", ["ZQEA3"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math><clipPath hidden><svg><mi></clippath><p>ZQEA4", ["ZQEA4"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math><linearGradient hidden><svg><mtext></linearGradient><p>ZQEA5", ["ZQEA5"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math><clipPath><svg><mi></clipPath><g hidden><p>ZQEA6", ["ZQEA6"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["md", "# T\n\n<math hidden>\n<clipPath>\n<svg>\n<mi>\n</clipPath>\n<p>ZQEM2\n", ["ZQEM2"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["md", "# T\n\n<math hidden>\n<clipPath>\n<svg>\n<mi>\n</clipPath>\n\n<p>ZQEM1\n", ["ZQEM1"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math><clipPath hidden><svg><mi><p>ZQEC1</clipPath>ZQEC2", [], true],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math><clipPath hidden><svg><mi><div>ZQEC3</clipPath><p>ZQEC4", [], true],
    ["html", "<svg><clipPath hidden><mi></clipPath><p>ZQEC5", ["ZQEC5"], true],
    // Chrome 156, measured 2026-12-07
    ["html", "<svg><foreignObject><math></foreignObject><table>ZQEC6", [], true],
    // known limit: tool gives ["ZQEC7"]; Chrome 156, measured 2026-12-07 gives []
    ["html", "<svg><math><foreignObject><math></foreignObject><p>ZQEC7", ["ZQEC7"], false, "known limit"],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math><clipPath hidden><svg><clipPath><mi></clipPath>ZQEC8", [], true],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<math><clipPath hidden><svg><clipPath></clipPath><p>ZQEC9", ["ZQEC9"], true],
  ]);
});

describe('Item 3: table start tag closes select foster-parented in table, group, or row', () => {
  runCases([
    // Chrome 156, measured 2026-12-07
    ["html", "<table><select>ZQFA1<table>ZQFA2", ["ZQFA2"], false],
    // Chrome 156, measured 2026-12-07
    ["html", "<table><tr><td><select>ZQFA3<table><tr><td>ZQFA4", [], true],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<table hidden><select>ZQFA5<table>ZQFA6", ["ZQFA6"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<table><select><option>ZQFA7<table>ZQFA8", ["ZQFA8"], false],
    // Chrome 156, measured 2026-12-07
    ["html", "<table><select><colgroup hidden>ZQFA9<table>ZQFA10", ["ZQFA10", "ZQFA9"], true],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<table hidden><select hidden>ZQFA11<table><td>ZQFA12", ["ZQFA12"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<table hidden><table><select>ZQFA13<table>ZQFA14", ["ZQFA14"], false],
    // Chrome 156, measured 2026-12-07
    ["html", "<table><select>ZQFA15<col hidden>ZQFA16", ["ZQFA16"], true],
    // parse5 8.1.1, scriptingEnabled: false
    ["md", "# T\n\n<table>\n<select>\nZQFM1\n\n<table>\nZQFM2\n", ["ZQFM2"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["md", "# T\n\n<table>\n<select>\nZQFM3\n\n| A | B |\n| - | - |\n| ZQFM4 | ZQFM5 |\n", ["ZQFM4", "ZQFM5"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["md", "# T\n\n<table hidden>\n<select>\nZQFM6\n\n<table><tr><td>ZQFM7\n", ["ZQFM7"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<table><select>ZQFC1<tr><td>ZQFC2", ["ZQFC2"], true],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<select>ZQFC3<table>ZQFC4", [], true],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<table><template><select>ZQFC7</select></template><table>ZQFC8", ["ZQFC8"], true],
    // parse5 8.1.1, scriptingEnabled: false
    ["html", "<table><template hidden><select>ZQFC9<table>ZQFC10", [], true],
    ["html", "<table><colgroup hidden>ZQFC11<col>ZQFC12", ["ZQFC11", "ZQFC12"], true],
    // Chrome 156, measured 2026-12-07 (previous section 4 sample 1)
    ["html", "<!doctype html><p>ZQF1<p>ZQF2<br>ZQF3</p><table><select>ZQF4<colgroup>ZQF5<svg hidden><desc><font color=red>ZQF6<table><select hidden>ZQF7<tr>ZQF8<p>ZQF9<br>ZQF10</p>", ["ZQF1", "ZQF10", "ZQF2", "ZQF3", "ZQF5", "ZQF8", "ZQF9"], true],
    // Chrome 156, measured 2026-12-07 (previous section 4 sample 2)
    ["html", "<!doctype html><table><select hidden>ZQF1<colgroup>ZQF2<map>ZQF3<p>ZQF4<br>ZQF5</p><svg><desc><font id=x>ZQF6</svg><table><select hidden>ZQF7<table>ZQF8<a href=\"/p\">ZQF9<form>ZQF10<svg><form>ZQF11</form></svg></form>ZQF12", ["ZQF10", "ZQF12", "ZQF2", "ZQF8", "ZQF9"], false],
    // Chrome 156, measured 2026-12-07 (previous section 4 sample 3)
    ["html", "<!doctype html><table><select>ZQF1<colgroup>ZQF2<div hidden>ZQF3</div><pre><code>ZQF4</code></pre><cite hidden>ZQF5</cite>ZQF6<svg hidden><title><font id=x>ZQF7<table><select>ZQF8<table>ZQF9", ["ZQF2", "ZQF4", "ZQF6", "ZQF9"], false],
    // Chrome 156, measured 2026-12-07 (previous section 4 sample 4)
    ["html", "<table><select hidden>ZQF1<colgroup>ZQF2<p>ZQF3<br>ZQF4</p><table><select hidden>ZQF5<colgroup>ZQF6<strong hidden>ZQF7<table><select>ZQF8<tr>ZQF9", ["ZQF2", "ZQF3", "ZQF4", "ZQF6"], true],
    // Chrome 156, measured 2026-12-07 (previous section 4 sample 5)
    ["html", "<!doctype html><table><select>ZQF1<colgroup>ZQF2<svg><title><font id=x>ZQF3<math><clipPath><svg><mi></clipPath><p>ZQF4</math><table><select hidden>ZQF5<table>ZQF6<u hidden>ZQF7<p>ZQF8<br>ZQF9</p>", ["ZQF2", "ZQF6"], false],
  ]);

  it('tableStartPops and strayTablePart handle select in table/group/row vs cell/caption', () => {
    assert.equal(tableStartPops(['select', 'table'], 'table'), 2);
    assert.equal(tableStartPops(['option', 'select', 'table'], 'table'), 3);
    assert.equal(tableStartPops(['select', 'p', 'table'], 'table'), 3);
    assert.equal(tableStartPops(['select', 'tr', 'table'], 'table'), 3);
    assert.equal(tableStartPops(['select', 'p', 'tr', 'table'], 'table'), 4);
    assert.equal(tableStartPops(['select', 'tbody', 'table'], 'table'), 3);
    assert.equal(tableStartPops(['select', 'td', 'tr', 'table'], 'table'), 0);
    assert.equal(tableStartPops(['select', 'th', 'tr', 'table'], 'table'), 0);
    assert.equal(tableStartPops(['select', 'caption', 'table'], 'table'), 0);
    assert.equal(tableStartPops(['select', 'table'], 'colgroup'), 1);
    assert.equal(tableStartPops(['select', 'table'], 'col'), 1);
    assert.equal(strayTablePart(['select', 'table'], 'colgroup'), false);
    assert.equal(strayTablePart(['select', 'table'], 'col'), false);
    assert.equal(strayTablePart(['select', 'table'], 'tr'), false);
    assert.equal(strayTablePart(['table'], 'colgroup'), false);
  });
});

describe('Item 4: adoption agency across Markdown containers and held raw HTML blocks', () => {
  runCases([
    ["md", "<b>\n\n<cite hidden>\n\n- ZQGA1\n\n  </b>", ["ZQGA1"], true],
    ["md", "<b>\n\n- ZQGA2\n\n  <cite hidden>\n\n  <div>\n\n  </b>\n\n  ZQGA3\n", ["ZQGA2", "ZQGA3"], false],
    ["md", "<b>\n\n- ZQGA4\n\n  - ZQGA5\n\n    <cite hidden>\n\n    <p>\n\n    </b>\n\n    ZQGA6\n", ["ZQGA4", "ZQGA5", "ZQGA6"], false],
    ["md", "<b>\n\n> <cite hidden>\n\n> <section>\n\n> </b>\n\n> ZQGA7\n", ["ZQGA7"], true],
    ["md", "<b>\n\n<span hidden>\n\n<div>ZQGB1\n\n</b>", ["ZQGB1"], false],
    ["md", "<b>\n\n<cite hidden>\n\n<div>ZQGB2\n\n</b>", ["ZQGB2"], false],
    ["md", "<b>\n\n<q hidden>\n\n<section>ZQGB3\n\n</b>", ["ZQGB3"], false],
    ["md", "<b>\n\n<abbr hidden>\n\n<p>ZQGB4\n\n</b>", ["ZQGB4"], false],
    ["md", "<b>\n\n<mark hidden>\n\n<div>\nZQGB5\n\n</b>", ["ZQGB5"], false],
    ["md", "<b>\n\n<span hidden>\n\n<div>\n\nZQGB6\n\n</b>", ["ZQGB6"], false],
    ["md", "<b>\n\n<span hidden>\n\n<div>\n\n</span>\n\n- ZQGB7\n\n  </b>", ["ZQGB7"], true],
    ["md", "<b>\n\n<span hidden>\n\n<div>ZQGB8\n\n</span>\n\n</b>", ["ZQGB8"], false],
    ["md", "<b>\n\n<span hidden>\n\n- ZQGB9\n\n  <p hidden>\n\n  <p>ZQGB10\n\n  </b>", ["ZQGB9", "ZQGB10"], false],
    ["md", "<b>\n\n<q hidden>\n\n- ZQGB12\n\n  <cite hidden>\n\n  <p>\n\n  <p>ZQGB13\n\n  </b>\n\n  ZQGB14\n", ["ZQGB12", "ZQGB13", "ZQGB14"], false],
    ["md", "<b>\n\n<span hidden>\n\n<div>ZQGC1</div>\n\n</b>", [], true],
    ["md", "<b>\n\n<span hidden>\n\n<div>ZQGC2</div>\n\n- ZQGC3\n\n  </b>", ["ZQGC3"], true],
    ["md", "<b>\n\n<div hidden>\n\n- ZQGC4\n\n  </b>", [], true],
    ["md", "<b>\n\n<span hidden>\n\n<div>ZQGC5\n\n</div>\n\n</b>", [], true],
    ["md", "<b>\n\n<cite hidden>\n\n- ZQGC6\n", [], true],
    ["md", "<b>\n\n<div>\n\n<section>\n\n<article>\n\n<aside>\n\n<main>\n\n<header>\n\n<footer>\n\n<address>\n\n<cite hidden>\n\n- ZQGC7\n\n  </b>", [], false],
  ]);

  it('emits MARKDOWN_RAW_HTML_PARSED when a held raw HTML block is released', () => {
    const res = extractMarkdown('<b>\n\n<span hidden>\n\n<div>ZQGB11\n\n</b>');
    assert.ok(res.blocks.some((b) => b.text.includes('ZQGB11')));
    assert.ok(res.issues.some((i) => i.code === 'MARKDOWN_RAW_HTML_PARSED'));
  });

  it('does not emit MARKDOWN_RAW_HTML_PARSED when a held raw HTML block stays hidden', () => {
    const res = extractMarkdown('<b>\n\n<span hidden>\n\n<div>ZQGC8\n');
    assert.ok(!res.blocks.some((b) => b.text.includes('ZQGC8')));
    assert.ok(!res.issues.some((i) => i.code === 'MARKDOWN_RAW_HTML_PARSED'));
  });
});

describe('Item 5: inline HTML in Markdown paragraphs and headings shares EndTagParser stack', () => {
  runCases([
    ["md", "# T\n\nZQHA1 <div hidden>ZQHA2\n\nZQHA3\n", ["ZQHA1"], false],
    ["md", "# T\n\nZQHA4 <span hidden>ZQHA5\n\nZQHA6\n", ["ZQHA4", "ZQHA6"], false],
    ["md", "# T\n\nZQHA7 <b hidden>ZQHA8\n\nZQHA9\n", ["ZQHA7"], false],
    ["md", "# T\n\nZQHA10 <button>ZQHA11\n\nZQHA12\n", ["ZQHA10"], false],
    // parse5 8.1.1, scriptingEnabled: false
    ["md", "# T\n\nZQHA13 <select>ZQHA14\n\nZQHA15\n", ["ZQHA13"], false],
    ["md", "# T\n\nZQHA16 <form>ZQHA17\n\nZQHA18\n", ["ZQHA16"], false],
    ["md", "# T\n\n<div hidden>\n\nZQHA19 </div> ZQHA20\n", ["ZQHA20"], false],
    ["md", "# T\n\n<span hidden>\n\nZQHA21 </span> ZQHA22\n", [], true],
    ["md", "# T\n\n### ZQHA32 <span hidden>ZQHA33 </span> ZQHA34\n", ["ZQHA32", "ZQHA34"], true],
    ["md", "# T\n\n<span hidden>\n\n### ZQHA35 </span> ZQHA36\n", [], true],
    ["md", "# T\n\n<b hidden>\n\nZQHA23 </b> ZQHA24\n", ["ZQHA24"], false],
    ["md", "# T\n\n<div hidden>\n\n### ZQHA25 </div> ZQHA26\n", ["ZQHA26"], false],
    ["md", "# T\n\n<table hidden>\n\nZQHA27 <td>ZQHA28 <span>ZQHA29</span>\n", ["ZQHA27"], false],
    ["md", "# T\n\n- ZQHA30 <span hidden>ZQHA31\n- ZQHA37\n", ["ZQHA30", "ZQHA37"], false],
    ["md", "# T\n\nZQHC1 <span hidden>ZQHC2</span> ZQHC3\n", ["ZQHC1", "ZQHC3"], true],
    ["md", "# T\n\n<table hidden>\n\nZQHC4 <span>ZQHC5</span>\n", ["ZQHC4", "ZQHC5"], true],
    ["md", "# T\n\n<div hidden>\n\n- ZQHC6 </div> ZQHC7\n", ["ZQHC7"], false],
    ["md", "# T\n\nZQHC8 <span hidden>*ZQHC9* ZQHC10</span> ZQHC11\n", ["ZQHC8", "ZQHC11"], true],
    ["md", "<a href=\"/x\" hidden>\n\n<math>\n<mi>\n\n<a href=\"/y\">ZQHA38</a>\n\n</mi>\n</math>ZQHA39\n", ["ZQHA39"], false],
    ["md", "<a href=\"/x\" hidden>\n\n<math>\n<mi>\n\n<a href=\"/y\">ZQHC12</a>\n\nZQHC13\n", [], true],
    ["html", "<math><mtext><p hidden><button>ZQHP1</p>ZQHP2</mtext></math>ZQHP3", [], false],
    ["html", "<svg><desc><p hidden><button>ZQHP4</p>ZQHP5</desc></svg>ZQHP6", [], false],
    ["html", "<math><mtext><p hidden>ZQHP7</p>ZQHP8</mtext></math>ZQHP9", ["ZQHP8", "ZQHP9"], true],
    ["md", "ZQHB1 <b hidden>ZQHB2</p>ZQHB3\n", ["ZQHB1"], false],
    ["md", "- ZQHB4 <p><b hidden>ZQHB5</p>ZQHB6\n", ["ZQHB4"], false],
    ["md", "- ZQHB7 <p><b hidden>ZQHB8</b></p>ZQHB9\n", ["ZQHB7", "ZQHB9"], true],
    // Chrome 156, measured 2026-12-08 (diff-item3-md-4)
    ["md", "# ZQCM1\n\n<table><tr>\n\n<select hidden>ZQCM2\n\n<table hidden>ZQCM3\n", ["ZQCM1", "ZQCM3"], false],
    // Chrome 156, measured 2026-12-08 (diff-item3-md-10)
    ["md", "<table><tr>\n\n<select>ZQCM1\n\n<table>ZQCM2\n", ["ZQCM2"], false],
    // Chrome 156, measured 2026-12-08 (diff-item3-md-55)
    ["md", "# ZQCM1\n\n<table><tbody>\n\n<select>ZQCM2\n\n<table>ZQCM3\n", ["ZQCM1", "ZQCM3"], false],
    // Chrome 156, measured 2026-12-08 (diff-item3-md-89)
    ["md", "<table>\n\n<select hidden>ZQCM1\n\n<table>ZQCM2\n\nZQCM3\n", ["ZQCM2", "ZQCM3"], false],
    // Chrome 156, measured 2026-12-08 (diff-item3-md-160)
    ["md", "# ZQCM1\n\n<table hidden><tbody>\n\n<select hidden>ZQCM2\n\n<table>ZQCM3\n\n</select>ZQCM4\n", ["ZQCM1", "ZQCM3", "ZQCM4"], false],
    // Chrome 156, measured 2026-12-08 (diff-item3-md-178)
    ["md", "# ZQCM1\n\n<table>\n\n<select>ZQCM2\n\n<table hidden>ZQCM3\n\n</select>ZQCM4\n", ["ZQCM1", "ZQCM3", "ZQCM4"], false],
  ]);

  it('tracks unclosed inline anchor links and split links across emphasis and closing tags', () => {
    const open = extractMarkdown('Read <a href="/x">docs *now*\n');
    assert.deepEqual(open.blocks[0]?.links.map((l) => [l.text, l.rawHref]), [['docs now', '/x']]);
    assert.equal(open.issues.length, 0);

    const split = extractMarkdown('Lead <span hidden><a href="/y">hidden </span>shown</a> tail\n');
    assert.equal(split.blocks[0]?.text, 'Lead shown tail');
    assert.deepEqual(split.blocks[0]?.links.map((l) => [l.text, l.rawHref]), [['shown', '/y']]);
  });

  it('enforces HtmlDepthError when inline HTML nesting exceeds the limit outside closable spans', () => {
    assert.throws(() => extractMarkdown(`A ${'<div>'.repeat(1200)}B\n`), HtmlDepthError);
  });
});

describe('Item 6: S1-S7 deep foreign/table/template slow-path result pinning', () => {
  const pad = (prefix: string, unit: string, bytes = 256 * 1024): string => {
    const reps = Math.max(1, Math.floor((bytes - prefix.length - 50) / unit.length));
    return `<!doctype html><html><body>${prefix}${unit.repeat(reps)}</body></html>`;
  };

  for (const [label, html, expected] of [
    ['S1: 4500 math+mtext+<table>x', pad('<math>' + '<g>'.repeat(4500) + '<mtext>', '<table>x'), { depth: 4505, atLeast: false }],
    ['S2a: 4500 math+mtext+<table><td>x</table>', pad('<math>' + '<g>'.repeat(4500) + '<mtext>', '<table><td>x</table>'), { depth: 4506, atLeast: false }],
    ['S2b: 4500 math+mtext+<table><svg><desc>x', pad('<math>' + '<g>'.repeat(4500) + '<mtext>', '<table><svg><desc>x'), { depth: 4507, atLeast: false }],
    ['S2c: 4500 math+mtext+<p><b i=1>x<table>', pad('<math>' + '<g>'.repeat(4500) + '<mtext>', '<p><b i=1>x<table>'), { depth: 4507, atLeast: false }],
    ['S3: 1000 math+mtext+<table>x', pad('<math>' + '<g>'.repeat(1000) + '<mtext>', '<table>x'), { blocks: 1 }],
    ['S4: svg+math+900 mtext+<svg/>', pad('<svg><math>' + '<mtext>'.repeat(900), '<svg/>'), { blocks: 0 }],
    ['S5: 300 td+<svg><desc>+<td>', pad('<table><tr><td>'.repeat(300) + '<svg><desc>', '<td>'), { blocks: 1 }],
    ['S6: 900 template+<math><mtext>+<td>', pad('<template>'.repeat(900) + '<math><mtext>', '<td>'), { blocks: 0 }],
    ['S7: svg+desc+4500 g+title+<table>x', pad('<svg><desc>' + '<g>'.repeat(4500) + '<title>', '<table>x'), { depth: 4505, atLeast: false }],
  ] as Array<[string, string, { blocks: number } | { depth: number; atLeast: boolean }]>) {
    it(`${label} produces the exact 0.2.56 result (control)`, () => {
      if ('depth' in expected) {
        assert.throws(
          () => extractHtml(html),
          (err: unknown) => err instanceof HtmlDepthError && err.depth === expected.depth && err.atLeast === expected.atLeast,
        );
      } else {
        assert.equal(extractHtml(html).blocks.length, expected.blocks);
      }
    });
  }
});
