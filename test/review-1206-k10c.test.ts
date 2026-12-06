// Regression tests for release 0.2.51, part C: four findings of the outside review of 2026-12-05 that let a page owner
// hide content from the comparison and still pass, or turn a provable error into a warning.
// F16 (a <base href> on the page downgraded a relative pair that differs under every base to LINK_UNVERIFIED), F20 (a
// changed link label inside a table with merged cells was not compared), F21 (a "charset=" inside a quoted
// Content-Type parameter chose the decoder) and F58 (HTML comments that end by the HTML standard, and "<html/...>",
// hid an HTML page served as Markdown from the delivery check).
// A test whose name ends in "(control)" pins behaviour that must not change; every other test fails on 0.2.50.

import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { fetchUrl, type FetchOptions } from '../src/fetch.js';
import { relativeHrefExcludes } from '../src/normalize.js';
import { deliveryFindings, run, type RunOptions, type SourceInput, type SourceMeta } from '../src/run.js';

const offline: RunOptions = { strict: false, mode: 'offline' };
const strict: RunOptions = { strict: true, mode: 'offline' };
const file = (body: string, base: string | null = null): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base });
const urlMeta = (contentType: string): SourceMeta => ({ kind: 'url', url: 'https://example.com/p', status: 200, contentType, bytes: 1 });
const codes = (r: { findings: Array<{ code: string }> }) => r.findings.map((f) => f.code);

describe('F16: a <base href> does not soften a pair that differs under every base (0.2.51)', () => {
  const withBase = (href: string, base = 'https://other.example/') => `<head><base href="${base}"></head><main><h1>T</h1><p>Hello <a href="${href}">Docs</a> end</p></main>`;
  const md = (href: string) => `# T\n\nHello [Docs](${href}) end\n`;
  const first = (html: string, markdown: string, opts: RunOptions = offline) => {
    const r = run(file(html), file(markdown), opts);
    return { r, f: r.findings.filter((x) => x.code.startsWith('LINK_')) };
  };

  it('/a against /b is the error LINK_TARGET_CHANGED and fails without --strict', () => {
    const { r, f } = first(withBase('/a'), md('/b'));
    assert.deepEqual(f.map((x) => x.code), ['LINK_TARGET_CHANGED']);
    assert.equal(f[0]!.severity, 'error');
    assert.equal(r.summary.exitCode, 1);
  });
  it('guide against other is LINK_TARGET_CHANGED too', () => {
    const { f } = first(withBase('guide', 'https://other.example/dir/'), md('other'));
    assert.deepEqual(f.map((x) => x.code), ['LINK_TARGET_CHANGED']);
  });
  it('a different query or fragment on the same path is LINK_TARGET_CHANGED', () => {
    assert.deepEqual(first(withBase('/a?x=1'), md('/a?x=2')).f.map((x) => x.code), ['LINK_TARGET_CHANGED']);
    assert.deepEqual(first(withBase('/a#one'), md('/a#two')).f.map((x) => x.code), ['LINK_TARGET_CHANGED']);
    assert.deepEqual(first(withBase('/a'), md('/a#two')).f.map((x) => x.code), ['LINK_TARGET_CHANGED']);
  });
  it('a path-relative form whose end cannot be the resolved path is LINK_TARGET_CHANGED', () => {
    // The base gives /dir/guide; "sub/guide" would need a base directory that ends in "/" and then "sub/guide".
    assert.deepEqual(first(withBase('guide', 'https://other.example/dir/'), md('sub/guide')).f.map((x) => x.code), ['LINK_TARGET_CHANGED']);
  });
  it('the Markdown side declared base is mirrored (a raw HTML block with a <base href>)', () => {
    const r = run(file('<main><h1>T</h1><p>Hello <a href="/b">Docs</a> end</p></main>'), file('# T\n\n<base href="https://other.example/"><p>Hello <a href="/a">Docs</a> end</p>\n'), offline);
    assert.deepEqual(r.findings.filter((x) => x.code.startsWith('LINK_')).map((x) => x.code), ['LINK_TARGET_CHANGED']);
    assert.equal(r.summary.exitCode, 1);
  });
  it('a pair that some base can make equal stays LINK_UNVERIFIED (control)', () => {
    // /dir/guide and guide are the same under the base https://other.example/dir/.
    assert.deepEqual(first(withBase('/dir/guide'), md('guide')).f.map((x) => x.code), ['LINK_UNVERIFIED']);
    assert.deepEqual(first(withBase('guide', 'https://other.example/dir/'), md('../dir/guide')).f.map((x) => x.code), ['LINK_UNVERIFIED']);
    assert.deepEqual(first(withBase('/a'), md('//other.example/a')).f.map((x) => x.code), ['LINK_UNVERIFIED']);
    assert.deepEqual(first(withBase('/dir/', 'https://other.example/dir/'), md('./')).f.map((x) => x.code), ['LINK_UNVERIFIED']);
  });
  it('the same written target stays the LINK_UNVERIFIED of 0.2.47 (control)', () => {
    const { f } = first(withBase('/x'), md('/x'));
    assert.deepEqual(f.map((x) => x.code), ['LINK_UNVERIFIED']);
    assert.match(f[0]!.message, /declares a <base href>/);
  });
  it('a given base for both sides still decides on the resolved targets (control)', () => {
    const r = run(file(withBase('/a'), 'https://example.com/'), file(md('/b'), 'https://example.com/'), offline);
    assert.deepEqual(r.findings.map((x) => x.code), ['LINK_TARGET_CHANGED']);
  });
  it('the rule never rules out a reference against the URL it resolves to (property check, 20000 random cases)', () => {
    let seed = 20261206;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    const pick = <T>(xs: T[]): T => xs[rnd(xs.length)]!;
    const segs = ['a', 'b', 'guide', 'x y', 'café', '%41', '.', '..', '%2e', '%2E%2e', '', 'a:b', 'A', '~', 'z%2fz'];
    const tails = ['', '', '?', '?q=1', '?q=1&r=2', '#', '#f', '#f g', '?q#f', '?\\q', '#\\f'];
    const seps = ['/', '/', '/', '\\'];
    const href = (): string => {
      const lead = pick(['', '', '/', '//h.example/', '\\', '\t/', ' ', './', '../', '/./']);
      const n = rnd(4);
      let s = lead;
      for (let i = 0; i < n; i++) s += pick(segs) + (i < n - 1 || rnd(2) === 0 ? pick(seps) : '');
      return s + pick(tails);
    };
    const bases = ['https://b.example/', 'https://b.example/d/', 'https://b.example/d/e/f', 'http://b.example:8080/d/e?x=1#y', 'https://b.example/d/?z', 'https://b.example/a/b/'];
    let resolvedCases = 0;
    let excluded = 0;
    for (let i = 0; i < 20000; i++) {
      const r = href();
      const b = pick(bases);
      let u: string;
      try {
        u = new URL(r, b).href;
      } catch {
        continue;
      }
      resolvedCases++;
      // Resolve r against another base: if the rule rules r out for U, no base may give U, and b is one that does.
      assert.equal(relativeHrefExcludes(r, u), false, `${JSON.stringify(r)} against ${b} gives ${u}`);
      // The rule must also be able to say yes: a reference ruled out for a different URL never resolves to it.
      const other = new URL(pick(['/zz', '/a', '/d/e/f?x', '/q#h']), pick(bases)).href;
      if (relativeHrefExcludes(r, other)) {
        excluded++;
        for (const base of bases) assert.notEqual(new URL(r, base).href, other, `${JSON.stringify(r)} ruled out for ${other} but resolves to it against ${base}`);
      }
    }
    assert.ok(resolvedCases > 15000, `${resolvedCases} resolved cases`);
    assert.ok(excluded > 1000, `${excluded} excluded cases`);
  });
});

describe('F20: a changed link label in a table with merged cells is compared (0.2.51)', () => {
  const spannedHtml = (label: string) => `<main><h1>T</h1><table><tr><th colspan="2">Feat</th></tr><tr><td>Auth</td><td><a href="https://example.com/ok">${label}</a></td></tr></table></main>`;
  const tableMd = (label: string) => `# T\n\n| Feat | |\n|---|---|\n| Auth | [${label}](https://example.com/ok) |\n`;

  it('a tick against a cross passes no more: TEXT_CHANGED, and the strict run fails', () => {
    const r = run(file(spannedHtml('✓')), file(tableMd('✗')), strict);
    const f = r.findings.filter((x) => x.code === 'TEXT_CHANGED');
    assert.equal(f.length, 1, codes(r).join(','));
    assert.equal(f[0]!.severity, 'error');
    assert.equal(f[0]!.before, '✓');
    assert.equal(f[0]!.after, '✗');
    assert.match(f[0]!.message, /merged cells/);
    assert.equal(r.summary.exitCode, 1);
  });
  it('a label that differs only in case is TEXT_MINOR_CHANGED, a warning that fails a strict run', () => {
    const r = run(file(spannedHtml('Docs')), file(tableMd('DOCS')), strict);
    const f = r.findings.filter((x) => x.code === 'TEXT_MINOR_CHANGED');
    assert.equal(f.length, 1, codes(r).join(','));
    assert.equal(f[0]!.severity, 'warning');
    assert.equal(run(file(spannedHtml('Docs')), file(tableMd('DOCS')), offline).summary.exitCode, 0);
  });
  it('the Markdown side can be the spanned one (a raw HTML table)', () => {
    const rawMd = (label: string) => `# T\n\n<table><tr><th colspan="2">Feat</th></tr><tr><td>Auth</td><td><a href="https://example.com/ok">${label}</a></td></tr></table>\n`;
    const html = `<main><h1>T</h1><table><tr><th>Feat</th><th></th></tr><tr><td>Auth</td><td><a href="https://example.com/ok">✓</a></td></tr></table></main>`;
    const r = run(file(html), file(rawMd('✗')), strict);
    assert.ok(codes(r).includes('TEXT_CHANGED'), codes(r).join(','));
    assert.equal(r.summary.exitCode, 1);
  });
  it('the same label gives no finding (control)', () => {
    const r = run(file(spannedHtml('✓')), file(tableMd('✓')), strict);
    assert.deepEqual(r.findings.filter((x) => x.code !== 'EXTRACTION_TABLE_SPAN_NOT_COMPARED'), []);
  });
  it('a table without merged cells reports the cell and adds no label finding (control)', () => {
    const plain = '<main><h1>T</h1><table><tr><th>Feat</th><th>OK</th></tr><tr><td>Auth</td><td><a href="https://example.com/ok">✓</a></td></tr></table></main>';
    const md = '# T\n\n| Feat | OK |\n|---|---|\n| Auth | [✗](https://example.com/ok) |\n';
    const r = run(file(plain), file(md), strict);
    assert.ok(!codes(r).includes('TEXT_CHANGED'), codes(r).join(','));
    assert.ok(codes(r).includes('TABLE_CELL_CHANGED'));
  });
});

describe('F21: the charset of Content-Type is read as a MIME parameter (0.2.51)', () => {
  type Served = { type: string; body: Buffer };
  const routes = new Map<string, Served>();
  let server: http.Server;
  let port = 0;
  const options: FetchOptions = {
    accept: 'text/html',
    timeoutMs: 3000,
    maxBytes: 1024 * 1024,
    resolver: async (host) => {
      if (host === 'parity.test') return [{ address: '127.0.0.1', family: 4 }];
      throw new Error(`ENOTFOUND ${host}`);
    },
    testAllowHosts: ['parity.test'],
  };
  // In ISO-2022-JP the escape ESC $ B starts a two-byte mode, so the text after it is garbled and the visible word is lost.
  const hidden = Buffer.concat([Buffer.from('<p>Intro</p><p title="a'), Buffer.from([0x1b, 0x24, 0x42]), Buffer.from('">VISIBLE</p>')]);
  const served = async (name: string, type: string, body: Buffer = hidden, accept = 'text/html') => {
    routes.set(`/${name}`, { type, body });
    return (await fetchUrl(`http://parity.test:${port}/${name}`, { ...options, accept })).body;
  };

  before(async () => {
    server = http.createServer((req, res) => {
      const r = routes.get(req.url ?? '');
      if (!r) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': r.type });
      res.end(r.body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('a charset inside the quoted value of another parameter does not count', async () => {
    assert.ok((await served('quoted', 'text/html; note="a; charset=iso-2022-jp"; charset=utf-8')).includes('VISIBLE'));
  });
  it('an escaped quote does not end the quoted value early', async () => {
    assert.ok((await served('escaped', 'text/html; note="a\\"; charset=iso-2022-jp"; charset=utf-8')).includes('VISIBLE'));
  });
  it('the same holds for a Markdown response', async () => {
    assert.ok((await served('md', 'text/markdown; note="a; charset=iso-2022-jp"; charset=utf-8', hidden, 'text/markdown')).includes('VISIBLE'));
  });
  it('the first charset parameter wins, as in the WHATWG parser (control)', async () => {
    assert.ok((await served('first', 'text/html; charset=utf-8; charset=iso-2022-jp')).includes('VISIBLE'));
    assert.ok(!(await served('first2', 'text/html; charset=iso-2022-jp; charset=utf-8')).includes('VISIBLE'));
  });
  it('a quoted charset value is read (control)', async () => {
    assert.ok(!(await served('q', 'text/html; charset="iso-2022-jp"')).includes('VISIBLE'));
    assert.ok((await served('q2', 'text/html; charset="UTF-8"')).includes('VISIBLE'));
  });
  it('x-charset and a charset with no value are other parameters (control)', async () => {
    assert.ok((await served('x', 'text/html; x-charset=iso-2022-jp')).includes('VISIBLE'));
    assert.ok((await served('empty', 'text/html; charset=; charset=utf-8')).includes('VISIBLE'));
  });
  it('a plain charset still decodes the page (control)', async () => {
    const latin = Buffer.concat([Buffer.from('<p>Caf'), Buffer.from([0xe9]), Buffer.from('</p>')]);
    assert.ok((await served('l1', 'text/html;charset=ISO-8859-1', latin)).includes('Café'));
    assert.ok((await served('l2', 'text/html; charset = iso-8859-1', latin)).includes('Caf'));
  });
});

describe('F58: the delivery check reads comments and "<html" as the HTML standard does (0.2.51)', () => {
  const page = '<!doctype html><html><head><title>T</title></head><body><main><h1>Title</h1><p>Hello world.</p></main></body></html>';
  const ids = (body: string) => deliveryFindings(urlMeta('text/markdown'), body).map((f) => f.code);
  const urlSource = (type: string, body: string): SourceInput => ({ meta: urlMeta(type), body, base: null });

  it('a page that starts with <!--> is still HTML', () => {
    assert.deepEqual(ids('<!-->' + page), ['DELIVERY_MARKDOWN_IS_HTML']);
  });
  it('a page that starts with <!---> is still HTML', () => {
    assert.deepEqual(ids('<!--->' + page), ['DELIVERY_MARKDOWN_IS_HTML']);
  });
  it('a comment that ends with --!> is still a comment', () => {
    assert.deepEqual(ids('<!-- c --!>' + page + '<!-- end -->'), ['DELIVERY_MARKDOWN_IS_HTML']);
    assert.deepEqual(ids('<!-- c --!>\n<!-- d -->\n' + page), ['DELIVERY_MARKDOWN_IS_HTML']);
  });
  it('<html/lang="en"> starts an HTML page', () => {
    assert.deepEqual(ids('<html/lang="en"><head></head><body><main><h1>Title</h1></main></body></html>'), ['DELIVERY_MARKDOWN_IS_HTML']);
    assert.deepEqual(ids('<!-- c --><HTML/>'), ['DELIVERY_MARKDOWN_IS_HTML']);
  });
  it('a strict run in URL mode fails and compares nothing', () => {
    for (const prefix of ['<!-->', '<!--->', '<!-- c --!>']) {
      const r = run(urlSource('text/html', page), urlSource('text/markdown', prefix + page), strict);
      assert.deepEqual(codes(r), ['DELIVERY_MARKDOWN_IS_HTML'], prefix);
      assert.equal(r.summary.exitCode, 1, prefix);
    }
  });
  it('a comment ended by --> still hides nothing (control)', () => {
    assert.deepEqual(ids('<!-- c -->' + page), ['DELIVERY_MARKDOWN_IS_HTML']);
    assert.deepEqual(ids('<!---->' + page), ['DELIVERY_MARKDOWN_IS_HTML']);
    assert.deepEqual(ids('<!--- c --->' + page), ['DELIVERY_MARKDOWN_IS_HTML']);
  });
  it('Markdown that starts with such a comment is not HTML (control)', () => {
    for (const prefix of ['<!-->', '<!--->', '<!-- c --!>', '<!-- c -->']) {
      assert.deepEqual(ids(prefix + '\n# Title\n\nHello <html> world.\n'), [], prefix);
    }
    assert.deepEqual(ids('<htmlx>\n# Title\n'), []);
  });
  it('an unclosed comment leaves the rest as it is (control)', () => {
    assert.deepEqual(ids('<!-- never closed ' + page), []);
  });
});

describe('F58 follow-up: what a browser ignores in front of the root does not hide the page (0.2.51)', () => {
  const page = '<!doctype html><html><head><title>T</title></head><body><main><h1>Title</h1></main></body></html>';
  const ids = (body: string) => deliveryFindings(urlMeta('text/markdown'), body).map((f) => f.code);
  const IS_HTML = ['DELIVERY_MARKDOWN_IS_HTML'];

  it('a doctype written without the space is a doctype html, in any case', () => {
    assert.deepEqual(ids('<!doctypehtml><title>T</title><p>Hello</p>'), IS_HTML);
    assert.deepEqual(ids('<!DOCTYPEHTML>\n<p>Hello</p>'), IS_HTML);
    assert.deepEqual(ids('<!-- c --><!DocTypeHtml><p>Hello</p>'), IS_HTML);
  });
  it('an end tag in front of the doctype or <html> is skipped', () => {
    assert.deepEqual(ids('</x>' + page), IS_HTML);
    assert.deepEqual(ids('</p >\n<html><body></body></html>'), IS_HTML);
    assert.deepEqual(ids('</DIV\t><!-- c --></span>' + page), IS_HTML);
    assert.deepEqual(ids('</x a="b" c=\'d\' e f/>' + page), IS_HTML);
  });
  it('a ">" inside a quoted value of an end tag does not end it', () => {
    assert.deepEqual(ids('</x a=">">' + page), IS_HTML);
    assert.deepEqual(ids('</x a = \'>\' b>' + page), IS_HTML);
  });
  it('"</>" and "</" with no letter are a bogus comment ending at the first ">"', () => {
    assert.deepEqual(ids('</>' + page), IS_HTML);
    assert.deepEqual(ids('</3 x>' + page), IS_HTML);
    assert.deepEqual(ids('</ x>' + page), IS_HTML);
    assert.deepEqual(ids('<!>' + page), IS_HTML);
    assert.deepEqual(ids('<?>' + page), IS_HTML);
  });
  it('a long run of ignored tokens is read in one pass', () => {
    const t0 = Date.now();
    assert.deepEqual(ids('</x a=b>'.repeat(50000) + page), IS_HTML);
    assert.deepEqual(ids('</x a="'.repeat(1) + 'y'.repeat(300000)), []);
    assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`);
  });
  it('a strict run in URL mode fails for each form', () => {
    for (const prefix of ['</x>', '</x a=">">', '</>']) {
      const mk = (type: string, body: string): SourceInput => ({ meta: urlMeta(type), body, base: null });
      const r = run(mk('text/html', page), mk('text/markdown', prefix + page), strict);
      assert.deepEqual(codes(r), IS_HTML, prefix);
      assert.equal(r.summary.exitCode, 1, prefix);
    }
  });
  it('an end tag that starts the document in a browser is not skipped (control)', () => {
    for (const tag of ['</head>', '</body>', '</html>', '</br>', '</BODY >']) assert.deepEqual(ids(tag + page), [], tag);
  });
  it('Markdown that starts with an end tag or a doctype of another kind is not HTML (control)', () => {
    assert.deepEqual(ids('</div>\n# Title\n\nHello.\n'), []);
    assert.deepEqual(ids('</x a="never closed\n# Title\n'), []);
    assert.deepEqual(ids('<!doctype svg>\n# Title\n'), []);
  });
});
