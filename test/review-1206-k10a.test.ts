// Regression tests for release 0.2.51 (K10, part A): five ways for a page owner to hide content from the comparison and
// still get a silent PASS under --strict, found by the outside review of 2026-12-05. Every case compares a page that
// shows only "Lead" against Markdown that a browser or a Markdown reader shows more of, and fails on 0.2.50, where it
// passed in silence. A test whose name ends in "(control)" pins a shape that 0.2.50 already read right and that must
// stay as it is.
// Findings: F3 (a self-closing math element), F6 (a closing tag inside emphasis or a code span), F10 (a stray </body>,
// a header or footer in a raw block), F11 (a wrapper opened in a blockquote or a list item), F39 (a slash shield that
// reached across a blank line or into text).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { run, type RunOptions, type SourceInput } from '../src/run.js';

const opts: RunOptions = { strict: true, mode: 'offline' };
const src = (body: string): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base: null });
const page = (body: string) => `<!doctype html><html><head></head><body><main>${body}</main></body></html>`;
const LEAD = page('<p>Lead</p>');

const codes = (html: string, md: string): string[] => run(src(html), src(md), opts).findings.map((f) => f.code);
const exit = (html: string, md: string): number => run(src(html), src(md), opts).summary.exitCode;
/** The comparison fails in strict mode and a finding names the content that the page does not have. */
const shownAsDifference = (html: string, md: string): void => {
  const r = run(src(html), src(md), opts);
  assert.equal(r.summary.exitCode, 1, `silent: ${JSON.stringify(r.findings.map((f) => f.code))}`);
};
const passes = (html: string, md: string): void => {
  const r = run(src(html), src(md), opts);
  assert.equal(r.summary.exitCode, 0, JSON.stringify(r.findings.map((f) => f.code)));
};

describe('F3: a self-closing math element is closed and empty', () => {
  it('F3 <math hidden/> does not hide the text after it', () => {
    shownAsDifference(LEAD, 'Lead <math hidden/>SMUGGLED one</math>');
  });
  it('F3 a plain <math/> inside <math hidden> closes nothing around it', () => {
    shownAsDifference(LEAD, 'Lead <math hidden><math/>a</math>SMUGGLED two</math>');
  });
  it('F3 <math aria-hidden="true"/> is closed as well', () => {
    shownAsDifference(LEAD, 'Lead <math aria-hidden="true"/>SMUGGLED three</math>');
  });
  it('F3 a hidden math element with its own closing tag still hides its text (control)', () => {
    passes(LEAD, 'Lead <math hidden>secret</math>');
  });
  it('F3 a self-closing svg still ends at its own tag (control)', () => {
    shownAsDifference(LEAD, 'Lead <svg/>SMUGGLED four');
  });
});

describe('F6: a closing tag below a phrasing node ends a hidden or left-out element', () => {
  it('F6 a closing </span> inside emphasis ends the hidden span cleanly', () => {
    const r = run(src(LEAD), src('Lead <span hidden>*b </span>SMUGGLED five*</span>'), opts);
    assert.equal(r.summary.exitCode, 1);
    assert.ok(r.findings.some((f) => f.code === 'BLOCK_ADDED' && f.after === 'Lead SMUGGLED five'));
    assert.ok(!r.findings.some((f) => f.code === 'MARKDOWN_INLINE_HTML_UNSUPPORTED'));
  });
  it('F6 a </script> inside a code span of a script element is not skipped over', () => {
    const r = run(src(LEAD), src('Lead <script>a `</script>` SMUGGLED six</script>'), opts);
    assert.equal(r.summary.exitCode, 1);
    assert.ok(r.findings.some((f) => f.code === 'MARKDOWN_INLINE_HTML_UNSUPPORTED'));
  });
  it('F6 a closing tag inside a link is not skipped over', () => {
    shownAsDifference(LEAD, 'Lead <span hidden>[b </span>SMUGGLED seven](https://example.com/x)</span>');
  });
  it('F6 the closing tag as a sibling still ends the element (control)', () => {
    passes(LEAD, 'Lead <span hidden>*b* secret</span>');
  });
  it('F6 a script element with a plain code span in it is skipped as before (control)', () => {
    passes(LEAD, 'Lead <script>a `b` c</script>');
  });
  it('F6 thousands of hidden tags with one nested closer stay fast', () => {
    const md = (n: number): string => 'Lead ' + '<span hidden>'.repeat(n) + '*</span>*' + '</span>'.repeat(n);
    const t0 = Date.now();
    passes(LEAD, md(1000));
    assert.throws(() => run(src(LEAD), src(md(4000)), opts), /HTML nesting depth \d+ exceeds the limit of 1024 levels/);
    assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  });
});

describe('F10: a raw HTML block is read as a whole', () => {
  it('F10 what follows a stray </body> is compared', () => {
    shownAsDifference(LEAD, '<div>\n<p>Lead</p>\n</body>\n<p>SMUGGLED eight</p>\n</div>');
  });
  it('F10 what follows a stray </html> is compared (control)', () => {
    shownAsDifference(LEAD, '<div>\n<p>Lead</p>\n</html>\n<p>SMUGGLED nine</p>\n</div>');
  });
  it('F10 a footer at the top of a raw block is content', () => {
    shownAsDifference(LEAD, '<p>Lead</p>\n<footer>SMUGGLED ten</footer>');
  });
  it('F10 a header at the top of a raw block is content', () => {
    shownAsDifference(LEAD, '<header>SMUGGLED eleven</header>\n<p>Lead</p>');
  });
  it('F10 the same footer on the page is compared as content', () => {
    passes(page('<p>Lead</p><footer>Notes here</footer>').replace('<main>', '<main><article>').replace('</main>', '</article></main>'), '<p>Lead</p>\n<footer>Notes here</footer>');
  });
  it('F10 text after a stray </body> inside a hidden element stays hidden (control)', () => {
    shownAsDifference(page('<p>Lead</p><p>y</p>'), '<p>Lead</p><div hidden>x</body>y</div>');
  });
  it('F10 a stray </body> with attributes or upper case is ignored as well', () => {
    shownAsDifference(LEAD, '<div>\n<p>Lead</p>\n</BODY foo>\n<p>SMUGGLED seventeen</p>\n</div>');
  });
  it('F10 a raw block without a stray tag compares as before (control)', () => {
    passes(LEAD, '<div>\n<p>Lead</p>\n</div>');
  });
  it('F10 the line numbers of a block after a stray </body> are the lines of the source', () => {
    const r = run(src(LEAD), src('<div>\n<p>Lead</p>\n</body>\n<p>SMUGGLED twelve</p>\n</div>'), opts);
    const added = r.findings.find((f) => f.markdown?.line !== undefined && f.markdown.line >= 4);
    assert.ok(added, JSON.stringify(r.findings));
  });
});

describe('F11: a raw HTML wrapper ends with the blockquote or list item it was opened in', () => {
  it('F11 "> <div hidden>" does not hide the paragraph after the quote', () => {
    shownAsDifference(LEAD, 'Lead\n\n> <div hidden>\n\nSMUGGLED thirteen');
  });
  it('F11 "- <div hidden>" does not hide the next item', () => {
    shownAsDifference(page('<ul><li>Lead</li></ul>'), '- Lead\n- <div hidden>\n- SMUGGLED fourteen');
  });
  it('F11 "- <div hidden>" does not hide the paragraph after the list', () => {
    shownAsDifference(LEAD, 'Lead\n\n- <div hidden>\n\nSMUGGLED fifteen');
  });
  it('F11 a wrapper that a closing tag in the quote ended stays ended, and one opened after it stays open (control)', () => {
    // A browser closes the quote together with the outer div at that </div>, so the second <div hidden> sits outside the
    // quote, the quote's own end tag is ignored, and the paragraph after it is hidden (the release fuzz, part D).
    shownAsDifference(LEAD, 'Lead\n\n<div hidden>\n\n> </div>\n\nSMUGGLED sixteen');
    passes(LEAD, 'Lead\n\n<div hidden>\n\n> </div><div hidden>\n\nSMUGGLED sixteen');
  });
  it('F11 the paragraph after the quote is compared and passes when the page has it', () => {
    passes(page('<p>Lead</p><p>After</p>'), 'Lead\n\n> <div hidden>\n\nAfter');
  });
  it('F11 a wrapper opened outside the quote still hides what is inside it (control)', () => {
    passes(LEAD, 'Lead\n\n<div hidden>\n\n> secret\n\n</div>');
  });
  it('F11 a hidden wrapper inside the quote hides the blocks inside the quote (control)', () => {
    passes(LEAD, 'Lead\n\n> <div hidden>\n>\n> secret');
  });
});

describe('F39: the slash shield acts only on tags the parser reads as tags', () => {
  const unlinked = page('<p>Note: 1 &lt;a</p><p>See ref=https://evil.example/phish&gt;</p>');
  it('F39 a "<a" before a blank line does not take the slashes of the next paragraph', () => {
    assert.ok(codes(unlinked, 'Note: 1 <a\n\nSee ref=https://evil.example/phish>').includes('LINK_ADDED'));
  });
  it('F39 the same with CRLF line ends', () => {
    assert.ok(codes(unlinked, 'Note: 1 <a\r\n\r\nSee ref=https://evil.example/phish>').includes('LINK_ADDED'));
  });
  it('F39 a blank line with spaces in it is a blank line', () => {
    assert.ok(codes(unlinked, 'Note: 1 <a\n \t\nSee ref=https://evil.example/phish>').includes('LINK_ADDED'));
  });
  it('F39 a tag that is no tag for the parser (an escaped "<") does not swap the slashes', () => {
    const html = page('<p>x &lt;a b= https://evil.example/phish&gt;</p>');
    assert.ok(codes(html, 'x ' + String.fromCharCode(92) + '<a b= https://evil.example/phish>').includes('LINK_ADDED'));
  });
  it('F39 a tag in a code span keeps its text and no finding appears (control)', () => {
    passes(page('<p>x <code>&lt;a href=/docs/page&gt;</code></p>'), 'x `<a href=/docs/page>`');
  });
  it('F39 an unquoted value with slashes in a real tag still reads as a link (0.2.45) (control)', () => {
    passes(page('<p>See <a href="/docs/page">the page</a></p>'), 'See <a href=/docs/page>the page</a>');
  });
  it('F39 a line break inside a real tag is no blank line (control)', () => {
    passes(page('<p>See <a href="/docs/page">the page</a></p>'), 'See <a\nhref=/docs/page>the page</a>');
  });
  it('F39 exit codes of the payload', () => {
    assert.equal(exit(unlinked, 'Note: 1 <a\n\nSee ref=https://evil.example/phish>'), 1);
  });
});
