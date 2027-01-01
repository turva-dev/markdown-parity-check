// The Markdown writer of render.ts against micromark's own HTML compiler (0.3.0). Both start from the same parser, so the
// two outputs have the same tags, text and line breaks once the differences render.ts names are taken out: link targets
// and titles, image addresses, the language class of a code block, cell alignment, the "/" of a void
// tag, and the line break in front of </li>, which micromark leaves out after raw HTML.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { micromark } from 'micromark';
import { gfm, gfmHtml } from 'micromark-extension-gfm';
import type { Definition, Root } from 'mdast';
import { gfmTreeExtensions } from '../src/markdown.js';
import { renderMarkdown, type Rendered } from '../src/render.js';
import { ROOT } from './helpers.js';

const PROLOGUE = '<!doctype html><body>';

function ours(md: string): Rendered {
  const tree: Root = fromMarkdown(md, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const definitions = new Map<string, Definition>();
  const collect = (node: { children?: unknown[] }): void => {
    for (const c of (node.children ?? []) as Array<Definition & { children?: unknown[] }>) {
      if (c.type === 'definition' && !definitions.has(c.identifier)) definitions.set(c.identifier, c);
      collect(c);
    }
  };
  collect(tree);
  return renderMarkdown(tree, definitions, { isMasked: () => false });
}

const plain = (html: string): string =>
  html
    .replace(/<a href="[^"]*"(?: title="[^"]*")?>/g, '<a>')
    .replace(/<img src="[^"]*" alt="([^"]*)"(?: title="[^"]*")? \/>/g, '<img alt="$1">')
    .replace(/<code class="language-[^"]*">/g, '<code>')
    .replace(/<(t[hd]) align="[a-z]+">/g, '<$1>')
    .replace(/<(br|hr) \/>/g, '<$1>')
    .replace(/<input type="checkbox" disabled=""( checked="")? \/>/g, (_m, checked: string | undefined) => `<input type="checkbox" disabled${checked ? ' checked' : ''}>`)
    .replace(/\n+(<\/li>)/g, '$1')
    .replace(/\n+$/, '');

function same(md: string): void {
  const { html } = ours(md);
  assert.ok(html.startsWith(PROLOGUE));
  const theirs = micromark(md, { allowDangerousHtml: true, allowDangerousProtocol: true, extensions: [gfm()], htmlExtensions: [gfmHtml()] });
  assert.equal(plain(html.slice(PROLOGUE.length)), plain(theirs), JSON.stringify(md.slice(0, 400)));
}

/** A small generator with a fixed seed, so a failure can be run again. */
function random(seed: number): (n: number) => number {
  let s = seed;
  return (n) => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((s / 0x80000000) * n);
  };
}

const INLINE = ['word', 'two words', '**bold**', '*em*', '~~gone~~', '`code <b>`', '[link](/x "t")', '[ref]', '![alt](/i.png)', '<b>raw</b>', '<span hidden>', '</span>', 'a  \nb', 'a\nb', '&amp; &lt; "q"', '<https://e.example/a>', 'www.e.example/x', '\\*', '***both***', '[a *b*](/y)'];
const FLOW: Array<(r: (n: number) => number, text: () => string, inner: () => string) => string> = [
  (_r, text) => text(),
  (r, text) => `${'#'.repeat(1 + r(6))} ${text().replace(/\s*\n\s*/g, ' ')}`,
  (r, text) => Array.from({ length: 1 + r(3) }, () => `- ${text().replace(/\n/g, '\n  ')}`).join('\n'),
  (r, text) => Array.from({ length: 1 + r(3) }, (_, i) => `${i + 3}. ${text().replace(/\n/g, '\n   ')}`).join(r(2) ? '\n' : '\n\n'),
  (_r, text) => `- [x] ${text().replace(/\n/g, ' ')}\n- [ ] b`,
  (_r, _text, inner) => inner().split('\n').map((l) => `> ${l}`).join('\n'),
  (_r, _text, inner) => `- ${inner().split('\n').join('\n  ')}`,
  () => '```js\nlet a = "<b>";\n\n  x\n```',
  () => '    indented\n    code',
  () => '***',
  () => '<div class="x">\n<p>raw *not md*\n</div>',
  () => '<!-- note -->',
  (_r, text) => `| a | b |\n|:--|--:|\n| ${text().replace(/[\n|]/g, ' ')} |\n| 1 | 2 | 3 |`,
  () => '```\n```',
];

describe('the Markdown writer against the HTML compiler of micromark', () => {
  it('writes the documents of this repository the same', () => {
    const files = ['README.md', 'SECURITY.md', 'CHANGELOG.md', 'docs/reference.md', 'docs/starlight.md', 'docs/masking.md', 'test/fixtures/same/page.md'];
    for (const f of files) same(fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n'));
  });

  it('writes 4 000 generated documents the same', () => {
    const r = random(1227);
    const text = (): string => Array.from({ length: 1 + r(3) }, () => INLINE[r(INLINE.length)]!).join(' ');
    const flow = (depth: number): string =>
      Array.from({ length: 1 + r(3) }, () => FLOW[r(FLOW.length)]!(r, text, () => (depth > 0 ? flow(depth - 1) : text()))).join('\n\n');
    for (let i = 0; i < 4000; i++) same(`${flow(2)}\n\n[ref]: /r "title"\n`);
  });

  it('finds the literal autolinks that mdast-util-gfm finds, in 4 000 generated documents', () => {
    const r = random(20261227);
    const parts = ['www.a.example', 'https://b.example/x_(y)', 'http://c.example.', 'me@d.example', '_me@e.example_', 'mailto:f@g.example', '*www.h.example*', '[www.i.example](/i)', '[j@k.example][r]', '`www.l.example`', '~~www.m.example/?a=1&amp;b~~', '![www.n.example](/n)', '(www.o.example/p)', 'x', ' ', ' ', '\n', '/', '.', '<b>', '\\@', '| ', '> '];
    let links = 0;
    for (let i = 0; i < 4000; i++) {
      const md = `${Array.from({ length: 1 + r(12) }, () => parts[r(parts.length)]!).join('')}\n\n[r]: /r\n`;
      const whole = fromMarkdown(md, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
      const alone = fromMarkdown(md, { extensions: [gfm()], mdastExtensions: gfmTreeExtensions() });
      assert.deepEqual(alone, whole, JSON.stringify(md));
      links += JSON.stringify(whole).split('"type":"link"').length - 1;
    }
    assert.ok(links > 4000, String(links));
  });

  it('keeps the target of each link and the place of each raw block', () => {
    const md = '[a](/x?q="1"&b=2)\n\n<div>one</div>\n\n[b][r] <https://e.example/>\n\n[r]: </y z>\n';
    const { html, linkTargets, raws } = ours(md);
    assert.deepEqual([...linkTargets.values()], ['/x?q="1"&b=2', '/y z', 'https://e.example/']);
    for (const at of linkTargets.keys()) assert.equal(html.slice(at, at + 11), '<a href="">');
    assert.deepEqual(raws.map((x) => [html.slice(x.start, x.end), x.line]), [['<div>one</div>', 3]]);
  });
});
