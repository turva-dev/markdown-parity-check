// Regressions for the outside review of 2026-12-26: how links are paired and how their addresses are compared (0.3.1).
// Every changed case has a control that keeps its result.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pairLinks } from '../src/compare.js';
import type { Link } from '../src/model.js';
import { referenceThrough } from '../src/normalize.js';
import { run, type SourceInput } from '../src/run.js';

const GOOD = 'https://good.example/app';
const EVIL = 'https://evil.example/phish';
const PAGE = 'https://good.example/page';
const input = (body: string, base: string | null): SourceInput => ({ body, base, meta: { kind: 'file', bytes: Buffer.byteLength(body, 'utf8'), baseUrl: base } });
const page = (body: string, head = ''): string => `<!doctype html><html><head><title>t</title>${head}</head><body><main>${body}</main></body></html>`;
const a = (href: string, text: string): string => `<a href="${href}">${text}</a>`;
interface Options { base?: string | null; mdBase?: string | null; head?: string }
const check = (html: string, md: string, o: Options = {}) => run(input(page(html, o.head), o.base ?? null), input(md, o.mdBase === undefined ? o.base ?? null : o.mdBase), { strict: false, mode: 'offline' });
const codes = (html: string, md: string, o: Options = {}): string[] => check(html, md, o).findings.filter((f) => f.severity !== 'info').map((f) => `${f.code}:${f.severity}`);
const CHANGED = 'LINK_TARGET_CHANGED:error';
const UNVERIFIED = 'LINK_UNVERIFIED:warning';

describe('two links that change places in the same words are two changed targets', () => {
  it('a comma or a full stop that moves from one label to the other does not hide it', () => {
    assert.deepEqual(codes(`<p>Official ${a(GOOD, 'here')}, mirror ${a(EVIL, 'here,')} now.</p>`, `Official [here,](${EVIL}) mirror [here](${GOOD}), now.\n`), [CHANGED, CHANGED]);
    assert.deepEqual(codes(`<p>Official ${a(GOOD, 'guide')}, mirror ${a(EVIL, 'guide.')}</p>`, `Official [guide,](${EVIL}) mirror [guide](${GOOD}).\n`), [CHANGED, CHANGED]);
  });

  it('labels that differ only in case', () => {
    assert.deepEqual(codes(`<p>${a(GOOD, 'Docs')} and ${a(EVIL, 'docs')}.</p>`, `[docs](${EVIL}) and [Docs](${GOOD}).\n`).filter((c) => c === CHANGED), [CHANGED, CHANGED]);
  });

  it('labels of punctuation alone, when the text is the same to the character', () => {
    assert.deepEqual(codes(`<p>a ${a(GOOD, '..')}${a(EVIL, '..')} b</p>`, `a [.](${EVIL})[...](${GOOD}) b\n`), [CHANGED, CHANGED]);
  });

  it('controls: links that keep their places, and links that move with their words', () => {
    assert.deepEqual(codes(`<p>Official ${a(GOOD, 'here')}, mirror ${a(EVIL, 'here,')} now.</p>`, `Official [here](${GOOD}), mirror [here,](${EVIL}) now.\n`), []);
    assert.ok(!codes(`<p>${a(GOOD, 'Apples')} and ${a(EVIL, 'Pears')}.</p>`, `[Pears](${EVIL}) and [Apples](${GOOD}).\n`).includes(CHANGED));
    assert.ok(!codes(`<p>${a('/a', '?')} ${a('/b', '!')}</p>`, '[!](/b) [?](/a)\n').includes(CHANGED));
  });

  it('a label that leads to the place of another label is told, although each place leads where it did', () => {
    assert.ok(codes(`<p>${a('/c', 'C')} ${a('/cs', 'C#')}</p>`, '[C#](/c) [C](/cs)\n', { base: PAGE }).includes(CHANGED));
    assert.deepEqual(codes(`<p>${a('/u1', 'red')} ${a('/u2', 'apple')} apple red</p>`, 'red apple [apple](/u1) [red](/u2)\n', { base: PAGE }), [CHANGED, CHANGED]);
  });

  it('on random pages neither a changed place nor a changed label goes untold', () => {
    let seed = 1228;
    const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const labels = ['here', 'here,', 'Here', 'C', 'C#', 'c'];
    let places = 0;
    let names = 0;
    for (let i = 0; i < 3000; i++) {
      const n = 2 + next(3);
      const word = next(2) * 3;
      const side = (): Array<[string, string]> => Array.from({ length: n }, () => [labels[word + next(3)]!, `/${next(3)}`]);
      const h = side();
      const m = side();
      const told = codes(`<p>${h.map(([t, u]) => a(u, t)).join(' and ')}</p>`, `${m.map(([t, u]) => `[${t}](${u})`).join(' and ')}\n`, { base: PAGE }).includes(CHANGED);
      if (h.some(([, u], k) => u !== m[k]![1]) && [...h].map(([, u]) => u).sort().join() === [...m].map(([, u]) => u).sort().join()) {
        places++;
        assert.ok(told, `place ${JSON.stringify({ h, m })}`);
      }
      const once = (s: Array<[string, string]>, t: string): string | null => (s.filter(([x]) => x === t).length === 1 ? s.find(([x]) => x === t)![1] : null);
      if (labels.some((t) => once(h, t) !== null && once(m, t) !== null && once(h, t) !== once(m, t))) {
        names++;
        assert.ok(told, `label ${JSON.stringify({ h, m })}`);
      }
    }
    assert.ok(places > 200 && names > 200, `${places} ${names}`);
  });

  it('pairLinks goes by position only when every link has a pair', () => {
    const link = (text: string, rawHref: string): Link => ({ text, rawHref, resolved: null });
    const h = [link('here', '/a'), link('here,', '/b')];
    assert.deepEqual(pairLinks(h, [link('here,', '/b'), link('here', '/a')]).pairs, [[0, 0], [1, 1]]);
    assert.deepEqual(pairLinks(h, [link('here,', '/b'), link('here', '/a'), link('more', '/c')]).pairs, [[0, 1], [1, 0]]);
  });
});

describe('a number in a link label of a table with merged cells', () => {
  const spanned = (label: string): string => `<table><tr><th colspan="2">Price</th></tr><tr><td>${a(GOOD, label)}</td><td>x</td></tr></table>`;
  const md = (label: string): string => `| Price |  |\n| --- | --- |\n| [${label}](${GOOD}) | x |\n`;

  it('a lost minus sign or another decimal mark is a changed text', () => {
    assert.deepEqual(codes(spanned('-$50'), md('$50')), ['TEXT_CHANGED:error']);
    assert.deepEqual(codes(spanned('-10'), md('10')), ['TEXT_CHANGED:error']);
    assert.deepEqual(codes(spanned('1.5'), md('1,5')), ['TEXT_CHANGED:error']);
  });

  it('control: a label that differs only in case or punctuation stays a warning', () => {
    assert.deepEqual(codes(spanned('Read more.'), md('read more')), ['TEXT_MINOR_CHANGED:warning']);
  });
});

describe('an address that the URL parser refuses, next to one that it takes', () => {
  it('is a changed target when both sides have a base', () => {
    assert.deepEqual(codes(`<p>${a('https://example.com/docs', 'Docs')}</p>`, '[Docs](https://example.com:99999/docs)\n', { base: PAGE }), [CHANGED]);
    assert.deepEqual(codes(`<p>${a('http://[bad', 'Docs')}</p>`, '[Docs](https://example.com/docs)\n', { base: PAGE }), [CHANGED]);
  });

  it('control: the same refused address on both sides', () => {
    assert.deepEqual(codes(`<p>${a('http://[bad', 'Docs')}</p>`, '[Docs](http://[bad)\n', { base: PAGE }), []);
  });
});

describe('references that no base can bring together', () => {
  it('two queries or two fragments that differ', () => {
    assert.deepEqual(codes(`<p>${a('?plan=free', 'Buy')}</p>`, '[Buy](?plan=enterprise)\n'), [CHANGED]);
    assert.deepEqual(codes(`<p>${a('#safe', 'Jump')}</p>`, '[Jump](#evil)\n'), [CHANGED]);
  });

  it('a network-path reference with the port of the other scheme', () => {
    assert.deepEqual(codes(`<p>${a('http://example.com/a', 'A')}</p>`, '[A](//example.com:443/a)\n'), [CHANGED]);
    assert.deepEqual(codes(`<p>${a('http://example.com/a', 'A')}</p>`, '[A](//example.com:80/a)\n'), [UNVERIFIED]);
  });

  it('controls: the same query, a query next to a path, and a network-path reference without a port', () => {
    assert.deepEqual(codes(`<p>${a('?plan=free', 'Buy')}</p>`, '[Buy](?plan=free)\n'), []);
    assert.deepEqual(codes(`<p>${a('?plan=free', 'Buy')}</p>`, '[Buy](shop?plan=free)\n'), [UNVERIFIED]);
    assert.deepEqual(codes(`<p>${a('http://example.com/a', 'A')}</p>`, '[A](//example.com/a)\n'), [UNVERIFIED]);
  });
});

describe('https:/host/x and https:host/x are relative to a base of the same scheme', () => {
  it('without a base they are not read as https://host/x', () => {
    for (const written of ['https:/evil.example/login', 'https:evil.example/login']) {
      assert.deepEqual(codes(`<p>${a(written, 'Sign in')}</p>`, '[Sign in](https://evil.example/login)\n'), [UNVERIFIED], written);
      assert.deepEqual(codes(`<p>${a('https://evil.example/login', 'Sign in')}</p>`, `[Sign in](${written})\n`), [UNVERIFIED], written);
    }
  });

  it('controls: with a base the two are different addresses, the same form on both sides agrees, and another host differs', () => {
    assert.deepEqual(codes(`<p>${a('https:/evil.example/login', 'Sign in')}</p>`, '[Sign in](https://evil.example/login)\n', { base: PAGE }), [CHANGED]);
    assert.deepEqual(codes(`<p>${a('https:/evil.example/login', 'Sign in')}</p>`, '[Sign in](https:/evil.example/login)\n'), []);
    assert.deepEqual(codes(`<p>${a('https:/evil.example/login', 'Sign in')}</p>`, '[Sign in](https://other.example/a)\n'), [CHANGED]);
  });
});

describe('the page has a <base href> of its own', () => {
  const evilBase = `<base href="${EVIL}">`;

  it('an empty target points to that base', () => {
    assert.deepEqual(codes(`<p>${a('', 'Verify')}</p>`, '[Verify]()\n', { base: PAGE, head: evilBase }), [CHANGED]);
    assert.deepEqual(codes(`<p>${a('  ', 'Verify')}</p>`, '[Verify](<>)\n', { base: PAGE, head: evilBase }), [CHANGED]);
    assert.deepEqual(codes(`<p>${a('', 'Verify')}</p>`, '[Verify]()\n', { head: evilBase }), [UNVERIFIED]);
  });

  it('a caller who gives a base only for the HTML hears that the link was not verified', () => {
    assert.deepEqual(codes(`<p>${a('login', 'Sign in')}</p>`, '[Sign in](login)\n', { base: PAGE, mdBase: null, head: evilBase }), [UNVERIFIED]);
  });

  it('a relative one moves a relative target, and the two sides then say so', () => {
    const o = { head: '<base href="/other/">' };
    assert.deepEqual(codes(`<p>${a('login', 'Sign in')}</p>`, '[Sign in](login)\n', o), [UNVERIFIED]);
    assert.deepEqual(codes(`<p>${a('login', 'Sign in')}</p>`, '[Sign in](/other/login)\n', o), []);
    assert.deepEqual(codes(`<p>${a('login', 'Sign in')}</p>`, '[Sign in](/login)\n', o), [CHANGED]);
    assert.deepEqual(codes(`<p>${a('/login', 'Sign in')}</p>`, '[Sign in](https://good.example/login)\n', { head: '<base href="//evil.example/">' }), [CHANGED]);
  });

  it('two targets that no page address makes equal stay an error under a relative base', () => {
    for (const base of ['/', '/other/', '/docs/', '.', './', './docs/', '..', '../', '../../', 'sub/', '//good.example/']) {
      for (const [h, m] of [['guide', 'other'], ['guide.html', 'other.html'], ['img/a', 'img/b'], ['?plan=a', '?plan=b'], ['#a', '#b'], ['/x', '/y'], ['a?x=1', 'a?x=2'], ['guide', 'https://good.example/other'], ['?plan=a', 'https://good.example/?plan=b'], ['#a', 'https://good.example/#b'], ['guide', 'https://good.example/guide?x=1']] as const) {
        assert.deepEqual(codes(`<p>Read the ${a(h, 'manual')}.</p>`, `Read the [manual](${m}).\n`, { head: `<base href="${base}">` }), [CHANGED], `${base} ${h} ${m}`);
      }
    }
    assert.deepEqual(codes(`<p>${a('guide', 'x')}</p>`, '[x](guide)\n', { head: '<base href="/">' }), [UNVERIFIED]);
    assert.deepEqual(codes(`<p>${a('guide', 'x')}</p>`, '[x](/guide)\n', { head: '<base href="/">' }), []);
    assert.deepEqual(codes(`<p>${a('guide', 'x')}</p>`, '[x](guide)\n', { head: '<base href="docs/">' }), [CHANGED]);
    assert.deepEqual(codes(`<p>${a('#top', 'x')}</p>`, '[x](#top)\n', { head: '<base href="docs/">' }), [CHANGED]);
    assert.deepEqual(codes(`<p>${a('guide', 'x')}</p>`, '[x](docs/guide)\n', { head: '<base href="../">' }), [CHANGED]);
    assert.deepEqual(codes(`<p>${a('docs/guide', 'x')}</p>`, '[x](guide)\n', { head: '<base href="../">' }), [UNVERIFIED]);
    // Without a base element: the reference after the colon on an https page, and an address of its own on an http page.
    assert.deepEqual(codes(`<p>${a('https:guide', 'x')}</p>`, '[x](other)\n'), [CHANGED]);
    assert.deepEqual(codes(`<p>${a('https:guide', 'x')}</p>`, '[x](guide)\n'), [UNVERIFIED]);
  });

  it('controls: a target that such a base does not move, and an empty target without a base element', () => {
    assert.deepEqual(codes(`<p>${a('/login', 'Sign in')}</p>`, '[Sign in](/login)\n', { head: '<base href="/other/">' }), []);
    assert.deepEqual(codes(`<p>${a('https://good.example/x', 'X')}</p>`, '[X](https://good.example/x)\n', { head: '<base href="/other/">' }), []);
    assert.deepEqual(codes(`<p>${a('', 'Verify')}</p>`, '[Verify]()\n'), []);
    assert.deepEqual(codes(`<p>${a('', 'Verify')}</p>`, '[Verify]()\n', { base: PAGE }), []);
  });
});

describe('referenceThrough', () => {
  it('gives the address that the URL parser gives through the base, for every page', () => {
    let seed = 20261228;
    const next = (): number => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const PIECES = ['/', '/', '//', 'a', 'b.html', '.', '..', '%2e', '?', '?q=1', '#', '#f', '\\', 'h.example', ' ', '\t', 'https:', 'http:/', ':', ''];
    const some = (n: number): string => Array.from({ length: Math.floor(next() * n) }, () => PIECES[Math.floor(next() * PIECES.length)]!).join('');
    const PAGES = ['https://page.example/dir/file.html?x=1#y', 'http://page.example/', 'http://other.example/a/b/c/d/e/'];
    // The URL parser of Node 22 drops the empty query of a base, as in "/x?", when the reference is empty or only a fragment.
    // Chromium, Firefox, WebKit and Node 24 and 26 keep it. Where the parser has that fault, both sides are read without the empty query.
    const dropsEmptyQuery = !new URL('', 'https://page.example/x?').href.endsWith('?');
    const through = (target: string, base: string): string | null => {
      try {
        const { href } = new URL(target, base);
        return dropsEmptyQuery ? href.replace(/^([^?#]*)\?(?=#|$)/, '$1') : href;
      } catch {
        return null;
      }
    };
    let compared = 0;
    for (let i = 0; i < 60000; i++) {
      const base = some(5);
      const target = some(5);
      // An absolute base is resolved as one and never comes here.
      if (URL.canParse(base)) continue;
      const joined = referenceThrough(base, target);
      if (joined === null) continue;
      for (const at of PAGES) {
        const viaBase = through(base, at);
        if (viaBase === null) continue;
        assert.equal(through(joined, at), through(target, viaBase), JSON.stringify({ base, target, joined, at }));
        compared++;
      }
    }
    assert.ok(compared > 100000, `compared ${compared}`);
  });
});
