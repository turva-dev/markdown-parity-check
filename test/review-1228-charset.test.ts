// The charset of a page and the type of a response are read as a browser reads them. Each case is a page where the
// tool and a browser saw different text, or a delivery check that a browser's reading would have failed. The meta cases
// follow the HTML standard's prescan, and Chromium and Firefox gave the same encoding for each.

import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { fetchUrl, type FetchResult } from '../src/fetch.js';
import { deliveryFindings, type SourceMeta } from '../src/run.js';

const routes = new Map<string, { types: string[]; body: Buffer }>();
let server: http.Server;
let port = 0;
let counter = 0;

before(async () => {
  server = http.createServer((req, res) => {
    const route = routes.get(req.url ?? '')!;
    res.writeHead(200, route.types.flatMap((t) => ['Content-Type', t]));
    res.end(route.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
after(() => new Promise<void>((resolve) => void server.close(() => resolve())));

function serve(types: string[], body: Buffer): Promise<FetchResult> {
  const path = `/c${++counter}`;
  routes.set(path, { types, body });
  return fetchUrl(`http://parity.example:${port}${path}`, {
    accept: 'text/html',
    timeoutMs: 5000,
    maxBytes: 4 * 1024 * 1024,
    testAllowHosts: ['parity.example'],
    resolver: async () => [{ address: '127.0.0.1', family: 4 }],
  });
}

const latin1 = (s: string): Buffer => Buffer.from(s, 'latin1');
const ESC = '\x1b';

/** A page whose paragraph UTF-8 shows and ISO-2022-JP swallows into an attribute of a hidden element. */
function split(inHead: string, htmlTag = '<html>'): Buffer {
  let secret = 'SECRET-TEXT!';
  const mid = (t: string): string => `"></div><p>${t}</p><span/b="`;
  if (mid(secret).length % 2) secret += '!';
  return latin1(`<!doctype html>${htmlTag}<head>${inHead}</head><body><main><p>Safe</p><div hidden data-a="a${ESC}$B${mid(secret)}${ESC}(B"></span></div></main></body></html>`);
}
const UTF8 = '<meta charset="utf-8">';
const JIS = '<meta charset="iso-2022-jp">';

/** True when the paragraph is read, that is, the page was decoded as UTF-8 (or anything but ISO-2022-JP). */
async function reads(types: string[], body: Buffer): Promise<boolean> {
  return (await serve(types, body)).body.includes('SECRET-TEXT');
}

/** The Cyrillic word of a windows-1251 or KOI8-R page: was it decoded with that encoding? */
const WORD = '\u0442\u0435\u0441\u0442';
const cp1251 = (head: string, htmlTag = '<html>'): Buffer => latin1(`<!doctype html>${htmlTag}<head>${head}</head><body><p>\xf2\xe5\xf1\xf2</p></body></html>`);

describe('controls', () => {
  it('the split page is read one way by each encoding', async () => {
    assert.equal(await reads(['text/html; charset=utf-8'], split('')), true);
    assert.equal(await reads(['text/html; charset=iso-2022-jp'], split('')), false);
    assert.equal(await reads(['text/html'], split(JIS)), false);
  });
});

describe('F-f53e7c4030: the meta prescan is the HTML standard\'s', () => {
  it('F-f53e7c4030 a meta written inside an attribute of another tag is not a meta', async () => {
    const body = (await serve(['text/html'], cp1251('<meta charset=windows-1251>', '<html data-x="<meta charset=utf-8>">'))).body;
    assert.ok(body.includes(WORD));
  });
  it('F-f53e7c4030 a vertical tab is not white space after <meta', async () => {
    assert.equal(await reads(['text/html'], split('<meta\x0bcharset=iso-2022-jp>' + UTF8)), true);
  });
  it('F-f53e7c4030 http-equiv is compared without trimming', async () => {
    assert.equal(await reads(['text/html'], split('<meta http-equiv=" content-type" content="text/html; charset=iso-2022-jp">' + UTF8)), true);
  });
  it('F-f53e7c4030 </x, <! and <? run to the next ">" and hide a meta before it', async () => {
    for (const open of ['</ x=', '<! x=', '<? x=']) assert.equal(await reads(['text/html'], split(`${open}"<meta charset=iso-2022-jp>` + UTF8)), true, open);
  });
  it('F-f53e7c4030 an XML declaration names the encoding when no meta does', async () => {
    const body = (await serve(['text/html'], latin1('<?xml version="1.0" encoding="windows-1251"?><p>\xf2\xe5\xf1\xf2</p>'))).body;
    assert.ok(body.includes(WORD));
  });
  it('a meta tag that starts before byte 1024 is read to its end, and one that starts there is not read', async () => {
    // Chromium 159, Firefox 159 and WebKit 27.2 read each of these that starts before byte 1024 (2026-12-28).
    const lead = '<!doctype html><html><head>';
    const at = (start: number, tag: string): Buffer =>
      latin1(`${lead}<!--${'x'.repeat(start - lead.length - 7)}-->${tag}</head><body><p>\xf2\xe5\xf1\xf2</p></body></html>`);
    const read = async (start: number, tag: string): Promise<boolean> => (await serve(['text/html'], at(start, tag))).body.includes(WORD);
    const tags = ['<meta charset="windows-1251">', '<meta charset=windows-1251 a="">', '<meta http-equiv="content-type" content="text/html; charset=windows-1251">'];
    for (const tag of tags) for (const start of [900, 1000, 1010, 1020, 1023]) assert.ok(await read(start, tag), `${start} ${tag}`);
    assert.equal(await read(1024, tags[0]!), false);
    assert.equal(await read(1000, '<link title="<meta charset=windows-1251>">'), false);
  });
});

describe('F-f5f253e179: other attributes, comments, white space and quotes', () => {
  it('F-f5f253e179 a meta inside the html tag\'s attribute is skipped', async () => {
    assert.equal(await reads(['text/html'], split(UTF8, '<html data-x="<meta charset=iso-2022-jp>">')), true);
  });
  it('F-f5f253e179 a "<!--" inside an attribute opens no comment', async () => {
    assert.equal(await reads(['text/html'], split(JIS, '<html data-x="<!--">')), false);
  });
  it('F-f5f253e179 a comment is not removed before the tags are read', async () => {
    assert.equal(await reads(['text/html'], split('<m<!-- -->eta charset="iso-2022-jp">')), true);
  });
  it('F-f5f253e179 U+00A0 is not stripped from a charset value', async () => {
    assert.equal(await reads(['text/html'], split('<meta charset="\xa0iso-2022-jp">' + UTF8)), true);
  });
  it('F-f5f253e179 an unmatched quote in content gives no encoding', async () => {
    assert.equal(await reads(['text/html'], split('<meta http-equiv="content-type" content="text/html; charset=\'iso-2022-jp">' + UTF8)), true);
  });
  it('a content attribute counts only with http-equiv content-type, and a charset attribute before it wins (control)', async () => {
    assert.equal(await reads(['text/html'], split('<meta content="text/html; charset=iso-2022-jp">' + UTF8)), true);
    assert.equal(await reads(['text/html'], split('<meta charset=utf-8 content="text/html; charset=iso-2022-jp" http-equiv=content-type>')), true);
    assert.equal(await reads(['text/html'], split('<meta content="charsetx charset = iso-2022-jp;" http-equiv=content-type>')), false);
  });
  it('a label of the replacement encoding leaves no text to compare', async () => {
    assert.equal((await serve(['text/html; charset=iso-2022-kr'], latin1('<p>Hello</p>'))).body, '\ufffd');
    assert.equal((await serve(['text/html'], latin1('<meta charset=hz-gb-2312><p>Hello</p>'))).body, '\ufffd');
  });
});

describe('F-fef4a43ad6 and F-93e626a190: every Content-Type value counts, the last one wins', () => {
  it('F-fef4a43ad6 two header lines: the last charset decides', async () => {
    const r = await serve(['text/html; charset=iso-2022-jp', 'text/html; charset=utf-8'], split(''));
    assert.ok(r.body.includes('SECRET-TEXT'));
    assert.equal(r.contentType, 'text/html; charset=iso-2022-jp, text/html; charset=utf-8');
  });
  it('F-fef4a43ad6 two header lines: a later text/html makes the page HTML', async () => {
    assert.equal(await reads(['text/plain', 'text/html; charset=iso-2022-jp'], split('')), false);
  });
  it('F-93e626a190 a comma after a parameter separates two values', async () => {
    assert.equal(await reads(['text/html; charset=iso-2022-jp; x=1, text/html; charset=utf-8'], split('')), true);
  });
  it('the charset carries over while the type stays, and a value that does not parse is skipped', async () => {
    assert.equal(await reads(['text/html;charset=iso-2022-jp;a=b, text/html;x=y'], split('')), false);
    assert.equal(await reads(['text/html;charset=iso-2022-jp, */*, cannot-parse'], split('')), false);
    assert.equal(await reads(['text/html;a="x, text/html;charset=utf-8";charset=iso-2022-jp'], split('')), false);
  });
  it('a header where nothing parses gives no charset, and the meta declaration counts', async () => {
    assert.equal(await reads(['roska; charset=iso-2022-jp'], split(UTF8)), true);
    assert.equal(await reads(['roska'], split(JIS)), false);
  });
});

const meta = (contentType: string): SourceMeta => ({ kind: 'url', bytes: 1, status: 200, contentType });
const codes = (contentType: string, body: string): string[] => deliveryFindings(meta(contentType), body).map((f) => f.code);
const FRAGMENT = '<main><p>Safe</p></main>';

describe('X-be33b51434: the delivery check reads the type a browser takes', () => {
  it('X-be33b51434 a later text/html in a joined value is HTML', () => {
    assert.deepEqual(codes('text/markdown; charset=utf-8, text/html', FRAGMENT), ['DELIVERY_MARKDOWN_IS_HTML']);
  });
  it('X-be33b51434 two header lines are reported as HTML through the fetch', async () => {
    const r = await serve(['text/markdown; charset=utf-8', 'text/html'], latin1(FRAGMENT));
    assert.deepEqual(codes(r.contentType!, r.body), ['DELIVERY_MARKDOWN_IS_HTML']);
  });
  it('X-be33b51434 the last value decides the other way too', () => {
    assert.deepEqual(codes('text/plain, text/markdown', '# Title'), []);
    assert.deepEqual(codes('text/markdown, application/json', '# Title'), ['DELIVERY_UNEXPECTED_CONTENT_TYPE']);
  });
  it('a header where nothing parses does not pass', () => {
    assert.deepEqual(codes('text/markdown\xa0', '# Title'), ['DELIVERY_UNEXPECTED_CONTENT_TYPE']);
    assert.deepEqual(codes('text/html\xa0', '# Title'), ['DELIVERY_MARKDOWN_IS_HTML']);
    assert.deepEqual(codes('text/ markdown', '# Title'), ['DELIVERY_UNEXPECTED_CONTENT_TYPE']);
    assert.deepEqual(codes('text/markdown ; charset=utf-8', '# Title'), []);
  });
});

describe('X-40f0a1105f: white space references before the first content', () => {
  const PAGE = '\n\n<!doctype html>\n<html><head></head><body><p>Hi</p></body></html>\n';
  for (const ref of ['&#x20;', '&Tab;', '&NewLine;', '&#10;', '&#32', '&#x0000000d;', '&#12;', ' &#9; &#13;<!-- c -->&#32;']) {
    it(`X-40f0a1105f ${ref} does not hide a HTML page`, () => {
      assert.deepEqual(codes('text/markdown', ref + PAGE), ['DELIVERY_MARKDOWN_IS_HTML']);
    });
  }
  it('a reference to U+00A0 or to a letter is text (control)', () => {
    for (const ref of ['&nbsp;', '&#160;', '&#320;', '&#x41;', '&Tab', '&amp;']) assert.deepEqual(codes('text/markdown', ref + PAGE), [], ref);
  });
});

describe('long runs of one character are read in linear time', () => {
  const n = 1 << 20;
  it('in the body, in the references and in the header', async () => {
    const started = process.hrtime.bigint();
    for (const unit of ['<', '<meta ', '=', '"', '&#x20;', ',', ';', '<meta content=charset ']) {
      const text = unit.repeat(Math.ceil(n / unit.length));
      await serve(['text/html'], latin1(text));
      codes('text/markdown', text);
      codes(text, '# Title');
    }
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(ms < 8000, `${Math.round(ms)} ms`);
  });
});
