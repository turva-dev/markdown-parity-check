// Regression tests for release 0.3.0, the fixes that follow the outside audit of 2026-12-26: parse5 reads the page (K1), the
// Markdown is written as HTML and read by the same parser and the same extraction (K2), the extraction rules that were
// left after that (K3), a list number or a checkbox that one side lacks (K4), limits that stop a heavy input in time (K5)
// and an unknown front matter mode (K6).
// What a browser shows was read from Chromium, Firefox and WebKit through Playwright on 2026-12-27, not from the tool's own
// output. A test whose name ends in "(control)" passes on 0.2.77 as well; every other test fails on it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractHtml, HtmlDepthError } from '../src/html.js';
import { extractMarkdown } from '../src/markdown.js';
import { run, RunError, type RunOptions, type SourceInput } from '../src/run.js';

const strict: RunOptions = { strict: true, mode: 'offline' };
const src = (body: string, base: string | null = null): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base });
const page = (body: string, head = ''): string => `<!doctype html><html><head><title>t</title>${head}</head><body><main>${body}</main></body></html>`;
const check = (html: string, md: string, opts: RunOptions = strict, base: string | null = null) => run(src(html, base), src(md, base), opts);
const codes = (html: string, md: string, opts: RunOptions = strict): string[] =>
  check(html, md, opts).findings.filter((f) => f.severity !== 'info').map((f) => f.code);
const texts = (body: string): string[] => extractHtml(page(body)).blocks.map((b) => b.text);
const mdTexts = (md: string): string[] => extractMarkdown(md).blocks.map((b) => b.text);

describe('K1: the page is read as a browser reads it', () => {
  // [name, body, the texts a browser shows]
  const cases: Array<[string, string, string[]]> = [
    ['a paragraph after a noscript whose script is not closed (X-cd09ae85d7)', '<p>Shared</p><noscript><script></noscript><p>shown</p></script></noscript>', ['Shared', 'shown']],
    ['a paragraph after a noscript whose div is not closed (X-cd09ae85d7)', '<p>Shared</p><noscript><div>Enable JavaScript</noscript><p>shown</p>', ['Shared', 'shown']],
    ['a head tag in the content (X-7c301c3d52)', '<p>intro</p><head hidden>shown</head>', ['intro', 'shown']],
    ['a second body tag in the content (control)', '<p>intro</p><body aria-hidden="false">shown</body>', ['intro', 'shown']],
    ['a frameset tag in the content (X-7c301c3d52)', '<p>intro</p><frameset hidden>shown', ['intro', 'shown']],
    ['a table after a body tag in a hidden div in it (X-7c301c3d52)', '<p>intro</p><table><div hidden><body><tr><td>shown</td></tr></table>', ['intro', 'shown']],
    ['a rt after a hidden paragraph in a ruby (X-8bbcec0c1d)', '<p>intro</p><ruby><p hidden>a<rt>shown</ruby>', ['intro', 'shown']],
    ['a rb after a hidden rb (X-8bbcec0c1d)', '<p>intro</p><ruby><rb hidden>a<rb>shown</ruby>', ['intro', 'shown']],
    ['a rt after a hidden rt outside a ruby, which stays in it (X-8bbcec0c1d)', '<p>intro</p><rt hidden>a<rt>gone', ['intro']],
    ['a foreignObject end tag across math', '<svg><foreignObject><math></foreignObject><table>shown', ['shown']],
    ['a hidden table and the text a browser moves in front of it (control)', '<table hidden>moved<tr><td>cell</td></tr></table>', ['moved']],
  ];
  for (const [name, body, shown] of cases) {
    it(`reads ${name}`, () => {
      assert.deepEqual(texts(body), shown);
    });
  }

  it('a source without a <body> tag and without a main or an article is an error (control)', () => {
    for (const html of ['<p>Hello</p>', '<!doctype html><title>t</title><p>Hello</p>', 'Hello']) {
      assert.throws(() => check(html, 'Hello\n'), (e: unknown) => e instanceof RunError && /Document has no <body> element\./.test(e.message), html);
    }
    assert.equal(check('<title>t</title><body><p>Hello</p>', 'Hello\n', { ...strict, strict: false }).summary.exitCode, 0);
  });

  it('the elements the parser adds are no levels of nesting (control)', () => {
    const deep = (n: number) => `<body><main>${'<div>'.repeat(n)}x`;
    assert.doesNotThrow(() => extractHtml(deep(30), { maxDepth: 32 }));
    assert.throws(() => extractHtml(deep(31), { maxDepth: 32 }), /nesting depth 33 exceeds/);
    // A table without a tbody tag: main, table, tr and td are four levels under the body.
    assert.doesNotThrow(() => extractHtml('<body><main><table><tr><td>x', { maxDepth: 5 }));
    assert.throws(() => extractHtml('<body><main><table><tr><td>x', { maxDepth: 4 }), /nesting depth 5 exceeds/);
  });

  it('a byte order mark in front of the page changes nothing (control)', () => {
    const bom = String.fromCharCode(0xfeff);
    assert.deepEqual(codes(`${bom}${page('<p>Hello</p>')}`, 'Hello\n'), []);
    assert.equal(extractHtml(`${bom}${page('\n<p>Hello</p>')}`).blocks[0]?.location.line, 2);
  });

  it('a hidden element that a small page opens again often stays hidden (F-cc681c4d41)', () => {
    // 40 open b elements, the last one hidden, are opened again in each of 60 paragraphs: 2 400 elements from a page of
    // less than a kilobyte. Up to 0.2.77 the parser stopped opening them without a word, and the last paragraphs showed.
    const body = `<p>${Array.from({ length: 39 }, (_, i) => `<b id=${i}>`).join('')}<b hidden>${'<p>x'.repeat(60)}`;
    assert.deepEqual(texts(body), []);
  });

  it('a page that opens formatting elements again without end is a RunError that names the limit', () => {
    const body = Array.from({ length: 1000 }, (_, i) => `<p><b i=${i}>t`).join('');
    assert.throws(() => check(page(body), 't\n'), (e: unknown) => e instanceof RunError && /opens them again more than 100000 times/.test(e.message));
  });
});

describe('K2: the Markdown is read as a browser reads its HTML', () => {
  it('raw HTML in a table cell hides and shows what it does in a browser (F-3335e15912)', () => {
    const html = page('<table><tr><th>A</th></tr><tr><td>Hello</td></tr></table>');
    for (const cell of ['Hello <table hidden>VISIBLE</table>', 'Hello <?x>VISIBLE<span hidden> ?>', 'Hello <!--x--!>VISIBLE<span hidden> -->', 'Hello <math><mtext><![CDATA[VISIBLE]]></mtext></math>']) {
      assert.notDeepEqual(codes(html, `| A |\n|---|\n| ${cell} |\n`), [], cell);
    }
    assert.deepEqual(codes(html, '| A |\n|---|\n| Hello <span hidden>gone</span> |\n'), []);
  });

  it('a processing instruction in a paragraph ends at the first ">", as in a browser (X-7801b53c7d)', () => {
    assert.deepEqual(mdTexts('Text <?php echo $user->name; ?> end\n'), ['Text name; ?> end']);
  });

  it('a body or html tag that hides the page hides the whole document', () => {
    for (const tag of ['<body hidden>', '<html hidden>', '<body aria-hidden="true">']) assert.deepEqual(mdTexts(`Hello\n\n${tag}\n\nWorld\n`), [], tag);
    assert.deepEqual(mdTexts('Hello\n\n<body class="x">\n\nWorld\n'), ['Hello', 'World']);
  });

  it('a raw list keeps its kind and its number over a blank line (X-a8342cfcf7)', () => {
    const md = '<ol start="5">\n\n<li>Item</li>\n\n</ol>\n';
    assert.deepEqual(codes(page('<ol start="5"><li>Item</li></ol>'), md), []);
    assert.deepEqual(codes(page('<ul><li>Item</li></ul>'), md), ['LIST_KIND_CHANGED']);
  });

  it('a raw checkbox in a list item is its task state (X-909416a378)', () => {
    const html = page('<ul><li><input type="checkbox" checked> Approve</li></ul>');
    assert.deepEqual(codes(html, '- <input type="checkbox" checked> Approve\n'), []);
    assert.deepEqual(codes(html, '- <input type="checkbox"> Approve\n'), ['LIST_TASK_CHANGED']);
  });

  it('raw HTML blocks that nest past the limit together stop the run (F-6f14c805c7)', () => {
    const md = `${'<div>'.repeat(1000)}\n\n${'<div>'.repeat(900)}hello${'</div>'.repeat(900)}\n`;
    assert.throws(() => check(page('<p>hello</p>'), md), /HTML nesting depth 1900 exceeds the limit of 1024 levels/);
  });

  // Found by the check of this release before it went out: one inline element left open made a paragraph of every list and
  // heading after it, on both sides, so a bulleted list passed against a numbered one.
  it('an inline element around blocks is a plain wrapper, on the page and in the Markdown', () => {
    const list = '<ul>\n<li>one</li>\n<li>two</li>\n</ul>';
    const html = page(`<p>Intro <b>bold</p>\n<h2>Head</h2>\n${list}`);
    const faithful = 'Intro <b>bold\n\n## Head\n\n- one\n- two\n';
    assert.deepEqual(codes(html, faithful), []);
    assert.deepEqual(codes(html, 'Intro **bold**\n\n## Head\n\n- one\n- two\n'), []);
    assert.deepEqual(codes(html, faithful.replace('- one\n- two', '1. one\n2. two')), ['LIST_KIND_CHANGED', 'LIST_KIND_CHANGED']);
    assert.deepEqual(codes(html, faithful.replace('- one', '- [ ] one')), ['LIST_TASK_CHANGED']);
    assert.notDeepEqual(codes(html, faithful.replace('## Head', '### Head')), []);
    for (const tag of ['b', 'span', 'strong', 'my-steps', 'Steps']) {
      const blocks = extractMarkdown(`<${tag}>\n\n1. one\n2. two\n\n### H\n\ntext\n\n</${tag}>\n\nafter\n`).blocks;
      assert.deepEqual(blocks.map((b) => [b.type, b.text, b.location.line]), [['listItem', 'one', 3], ['listItem', 'two', 4], ['heading', 'H', 6], ['paragraph', 'text', 8], ['paragraph', 'after', 12]], tag);
    }
  });

  it('menu and dir are bulleted lists, so their nesting is compared', () => {
    for (const tag of ['menu', 'dir']) {
      const html = page(`<ul><li>a<${tag}><li>b</li></${tag}></li></ul>`);
      assert.deepEqual(codes(html, '- a\n  - b\n'), [], tag);
      assert.deepEqual(codes(html, '- a\n- b\n'), ['LIST_NESTING_CHANGED'], tag);
      assert.deepEqual(codes(page(`<${tag}><li>a</li><li>b</li></${tag}>`), '1. a\n2. b\n'), ['LIST_KIND_CHANGED', 'LIST_KIND_CHANGED'], tag);
    }
  });

  it('text beside a wrapped block stays one paragraph with the text around the wrapper, and a link keeps its blocks', () => {
    assert.deepEqual(texts('a <span>b <i>c</i><div>d</div>e</span> f'), ['a b c', 'd', 'e f']);
    const linked = extractHtml(page('<a href="/x"><span><h2>H</h2><p>t</p></span></a>')).blocks;
    assert.deepEqual(linked.map((b) => [b.type, b.text, b.links.map((l) => l.rawHref)]), [['heading', 'H', ['/x']], ['paragraph', 't', ['/x']]]);
    assert.deepEqual(extractHtml(page('<ul><li><span><p>a</p></span><ul><li>b</li></ul></li></ul>')).blocks.map((b) => [b.type, b.text]), [['listItem', 'a'], ['listItem', 'b']]);
  });

  it('a private use character in the text is no slash (F-fe33c6620b)', () => {
    const mark = String.fromCharCode(0xe000);
    assert.deepEqual(mdTexts(`a${mark}b <a href=/docs/x>c</a>\n`), [`a${mark}b c`]);
  });

  it('a tag with an unquoted value that holds a slash is still a tag (control)', () => {
    const block = extractMarkdown('See <a href=/docs/x>the docs</a>.\n').blocks[0]!;
    assert.equal(block.text, 'See the docs.');
    assert.deepEqual(block.links.map((l) => l.rawHref), ['/docs/x']);
  });

  it('names the line of the Markdown, also for raw HTML and after stripped front matter (control)', () => {
    const md = '# T\n\npara\n\n<div>\n<p>raw one</p>\n\n<p>raw two</p>\n</div>\n\n- a\n- b\n\n| x |\n|---|\n| y |\n';
    const lines = (text: string, opts = {}) => extractMarkdown(text, opts).blocks.map((b) => `${b.text}:${b.location.line}`);
    assert.deepEqual(lines(md), ['T:1', 'para:3', 'raw one:6', 'raw two:8', 'a:11', 'b:12', 'x y:14']);
    assert.deepEqual(lines(`---\na: 1\n---\n${md}`, { frontMatter: 'strip' }).slice(0, 2), ['T:4', 'para:6']);
  });

  it('counts the length of a link target as it is written and not percent-encoded (control)', () => {
    // 3 000 characters of two bytes are 18 000 characters once they are encoded.
    const target = `https://example.com/${String.fromCharCode(0xe4).repeat(3000)}`;
    assert.deepEqual(codes(page(`<p><a href="${target}">a</a></p>`), `[a](${target})\n`), []);
  });

  it('thousands of references to one long target do not copy it (control)', () => {
    const md = `[a]: https://example.com/${'p'.repeat(1_000_000)}\n\n${'[a] '.repeat(8000)}\n`;
    const t0 = performance.now();
    assert.throws(() => check(page('<p>a</p>'), md), /A link target is \d+ characters long/);
    assert.ok(performance.now() - t0 < 5000);
  });

  it('a footnote inside a hidden element gives no warning, and one that shows does (control)', () => {
    const issues = (md: string) => extractMarkdown(md).issues.map((i) => i.code);
    assert.deepEqual(issues('Text[^1]\n\n<div hidden>\n\n[^1]: note\n\n</div>\n'), []);
    assert.deepEqual(issues('Text[^1]\n\n[^1]: note\n'), ['MARKDOWN_FOOTNOTE_NOT_COMPARED']);
  });

  it('literal autolinks are found in every text of a paragraph, and not inside a link (control)', () => {
    const block = extractMarkdown('a www.one.example, *x@two.example* and [www.three.example](/t) or (https://four.example/a).\n').blocks[0]!;
    assert.deepEqual(block.links.map((l) => l.rawHref), ['http://www.one.example', 'mailto:x@two.example', '/t', 'https://four.example/a']);
  });
});

describe('K3: the extraction rules', () => {
  it('title, noembed and noframes in the content are left out (X-e622536fb3)', () => {
    for (const tag of ['title', 'noembed', 'noframes']) assert.deepEqual(texts(`<p>Hello</p><${tag}>gone</${tag}>`), ['Hello'], tag);
  });

  it('a main or an article in svg or math is not the content of the page (X-35b6962f1a)', () => {
    for (const tag of ['main', 'article']) {
      const html = `<!doctype html><html><head><title>t</title></head><body><math><${tag}><mtext>Decoy</mtext></${tag}></math><div>Real</div></body></html>`;
      assert.deepEqual(codes(html, 'Decoy\n', { ...strict, strict: false }).filter((c) => c !== 'EXTRACTION_LOW_CONFIDENCE').length > 0, true, tag);
    }
  });

  it('a base in svg or math, in a template, or with a data: or javascript: address is not the base (F-a6c8b83fa3, F-c3f1fa07e0, X-d5704b75da)', () => {
    const base = 'https://good.example/dir/';
    const first = (html: string) => extractHtml(html, { baseUrl: base }).blocks[0]?.links[0]?.resolved;
    const link = '<p><a href="x">a</a></p>';
    assert.equal(first(page(`<svg><base href="https://evil.example/"/></svg>${link}`)), `${base}x`);
    assert.equal(first(page(`<math><base href="https://evil.example/"/></math>${link}`)), `${base}x`);
    assert.equal(first(page(link, '<template><base href="https://evil.example/"></template>')), `${base}x`);
    assert.equal(first(page(link, '<base href="data:text/plain,x">')), `${base}x`);
    assert.equal(first(page(link, '<base href="javascript:void(0)">')), `${base}x`);
    assert.equal(first(page(link, '<base href="https://other.example/">')), 'https://other.example/x');
  });

  it('a header or a footer under a second body tag, or under an html element of math, is content (X-d5bcbfa51a)', () => {
    assert.deepEqual(texts('<p>Intro</p><body><header><p>Terms</p></header></body>'), ['Intro', 'Terms']);
    assert.deepEqual(texts('<p>Intro</p><math><html><footer><mtext>Terms</mtext></footer></html></math>'), ['Intro', 'Terms']);
  });

  it('text that a browser moves out of a hidden table in a pre is code (F-8a34d7eafa, F-f7ceba830b)', () => {
    const code = extractHtml(page('<pre><table hidden>first\n</table>second</pre>')).blocks[0]?.code;
    assert.equal(code, 'first\nsecond');
  });

  it('starlight: tabs in a dd are read with every panel, and tabs in a cell or a heading stop the run (X-995cec2fdb)', () => {
    const tabs = '<starlight-tabs><ul role="tablist"><li><a role="tab" id="t1" href="#p1">One</a></li><li><a role="tab" id="t2" href="#p2">Two</a></li></ul>'
      + '<div role="tabpanel" id="p1" aria-labelledby="t1"><p>First</p></div><div role="tabpanel" id="p2" aria-labelledby="t2" hidden><p>Second</p></div></starlight-tabs>';
    const starlight: RunOptions = { ...strict, htmlProfile: 'starlight' };
    assert.deepEqual(codes(page(`<dl><dd>${tabs}</dd></dl>`), '- One\n\n  First\n\n- Two\n\n  Second\n', starlight), []);
    assert.throws(() => check(page(`<table><tr><td>${tabs}</td></tr></table>`), 'x\n', starlight), /Starlight tabs inside a heading, a table cell or inline text cannot be compared\./);
  });

  it('starlight: what stands between the tags of an iframe in a pre is no code (X-e3f180039d)', () => {
    const html = page('<pre>a<iframe src="/d" title="Demo">FALLBACK</iframe></pre>');
    assert.deepEqual(extractHtml(html, { profile: 'starlight' }).blocks.map((b) => b.code), ['a']);
  });
});

describe('K4: a list number or a checkbox that only one side has', () => {
  const heading = '<h2>Step</h2>';
  it('an item that starts with a heading, code or a table and stands in a numbered list on one side only is a finding (F-c60d4fd83d)', () => {
    assert.deepEqual(codes(page(`<ol start="5"><li>${heading}</li></ol>`), '## Step\n'), ['LIST_KIND_CHANGED']);
    assert.deepEqual(codes(page(heading), '5. ## Step\n'), ['LIST_KIND_CHANGED']);
    assert.deepEqual(codes(page('<ol><li><pre><code>npm i</code></pre></li></ol>'), '```\nnpm i\n```\n'), ['LIST_KIND_CHANGED']);
    assert.deepEqual(codes(page('<ol><li><table><tr><th>a</th></tr><tr><td>b</td></tr></table></li></ol>'), '| a |\n|---|\n| b |\n'), ['LIST_KIND_CHANGED']);
  });
  it('a checkbox on one side only is a finding', () => {
    assert.deepEqual(codes(page(`<ul><li><input type="checkbox" checked>${heading}</li></ul>`), '## Step\n'), ['LIST_TASK_CHANGED']);
  });
  it('is a warning, as for an item that starts with text (control)', () => {
    assert.equal(check(page(`<ol><li>${heading}</li></ol>`), '## Step\n', { ...strict, strict: false }).summary.exitCode, 0);
  });
  it('a bullet on one side only is no finding, and the same list on both sides passes (control)', () => {
    assert.deepEqual(codes(page(`<ul><li>${heading}</li></ul>`), '## Step\n'), []);
    assert.deepEqual(codes(page(`<ol start="5"><li>${heading}</li></ol>`), '5. ## Step\n'), []);
    assert.deepEqual(codes(page(`<ol start="5"><li>${heading}</li></ol>`), '6. ## Step\n'), ['LIST_NUMBER_CHANGED']);
  });
});

describe('K5: heavy inputs stop at a limit', () => {
  const base = `https://example.com/${'a'.repeat(8000)}/`;
  const timed = (fn: () => void, ms = 10_000): void => {
    const t0 = performance.now();
    fn();
    assert.ok(performance.now() - t0 < ms, `took ${Math.round(performance.now() - t0)} ms`);
  };
  it('the links of a page are counted while it is read (X-8e3cd577ea) (control)', () => {
    timed(() => assert.throws(() => check(page('<a href=1>x'.repeat(60_000)), 'x\n', strict, base), /link targets and link texts of the HTML are longer than/));
  });
  it('a written target that resolves to a short one counts whole (F-f302bc3667)', () => {
    const md = `[a]: /${'../'.repeat(2715)}?a=1\n\n${'[a] '.repeat(20_000)}\n`;
    timed(() => assert.throws(() => check(page(`<p>${'a '.repeat(20_000)}</p>`), md, strict, 'https://example.com/'), /link targets and link texts of the Markdown are longer than/));
  });
  it('a paragraph with hundreds of thousands of links is a RunError and not a crash (F-e1cc14ad90, X-d98a4e51ad)', () => {
    timed(() => assert.throws(() => check(page('<p>x</p>'), `${'[a](x) '.repeat(200_000)}\n`), (e: unknown) => e instanceof RunError && /more than 300000 inline marks/.test(e.message)));
  });
  it('an element that only the parser adds is no level of nesting, also while a formatting element is opened again (control)', () => {
    const tables = (n: number): string => `<!doctype html><body><main>${'<table><td>'.repeat(n)}<p><b>x</p>y`;
    assert.deepEqual(extractHtml(tables(258)).blocks.map((b) => b.text), extractHtml(tables(2)).blocks.map((b) => b.text));
    assert.equal(extractHtml(tables(508)).blocks.length > 0, true);
    assert.throws(() => extractHtml(tables(512)), (e: unknown) => e instanceof HtmlDepthError && e.depth <= 1040);
  });
  it('names the side that opens formatting elements again too often', () => {
    const open = Array.from({ length: 100 }, (_, i) => `<b class=c${i}>`).join('');
    const many = `<p>${open}x</p>${'<p>y</p>'.repeat(1500)}`;
    assert.throws(() => check(page('<p>x</p>'), many), (e: unknown) => e instanceof RunError && /^The Markdown leaves so many formatting elements/.test(e.message));
    assert.throws(() => check(page(many), 'x\n'), (e: unknown) => e instanceof RunError && /^The HTML leaves so many formatting elements/.test(e.message));
  });
  it('counts a run of backticks as one mark and reads a long one in linear time (control)', () => {
    timed(() => assert.equal(extractMarkdown(`x ${'`'.repeat(1_000_000)}`).blocks.length, 1));
  });
  it('counts every tilde of a run that marks nothing', () => {
    timed(() => assert.throws(() => extractMarkdown(`x ${'~'.repeat(300_001)}`), /more than 300000 inline marks/));
  });
  it('counts the bracket that starts an image, and no other exclamation mark', () => {
    timed(() => assert.throws(() => check(page('<p>x</p>'), `${'![ '.repeat(300_001)}y`), (e: unknown) => e instanceof RunError && /more than 300000 inline marks/.test(e.message)));
    timed(() => assert.deepEqual(codes(page(`<p>${'a! '.repeat(300_001)}</p>`), `${'a! '.repeat(300_001)}z`).length > 0, true));
  });
  it('the characters of a code block are no inline marks (control)', () => {
    const code = '[1,[2]]\n'.repeat(80_000);
    timed(() => assert.deepEqual(codes(page(`<pre><code>${code}</code></pre>`), `\`\`\`\n${code}\`\`\`\n`), []));
  });
  it('a wide table header over many short rows is a RunError', () => {
    const md = `|${'a|'.repeat(2000)}\n|${'-|'.repeat(2000)}\n${'|b|\n'.repeat(1000)}`;
    timed(() => assert.throws(() => check(page('<p>x</p>'), md), (e: unknown) => e instanceof RunError && /leave out more than 1000000 cells/.test(e.message)));
  });
  it('an element name as long as the page is cut in the path of a finding (X-961fe6d9d4)', () => {
    const path = extractHtml(`<body><x-${'y'.repeat(50_000)} role="main"><p>a</p>`).blocks[0]?.location.path ?? '';
    assert.equal(path, `x-${'y'.repeat(62)}(49938 more characters) > p`);
  });
  it('links that share a text are compared by targets resolved once (X-a26534fd36)', () => {
    const html = page(`<p>${`<a href="${'../'.repeat(330)}">?</a>`.repeat(100)}</p>`);
    const md = `[d]: ${'../'.repeat(329)}x\n\n${'[!][d]'.repeat(800)}\n`;
    timed(() => check(html, md), 2500);
  });
});

describe('K6: the package as a library', () => {
  it('an unknown front matter mode is an error and removes nothing (X-d9660dc6f6)', () => {
    const wrong = { frontMatter: 'Keep' } as unknown as RunOptions;
    assert.throws(() => check(page('<p>x</p>'), '---\na: 1\n---\n\nx\n', { ...strict, ...wrong }), (e: unknown) => e instanceof RunError && /Unknown front matter mode/.test(e.message));
    const missing: SourceInput = { meta: { kind: 'url', bytes: 1, status: 404, contentType: 'text/plain' }, body: 'x', base: null };
    assert.throws(() => run(src(page('<p>x</p>')), missing, { ...strict, ...wrong }), RunError);
  });
});
