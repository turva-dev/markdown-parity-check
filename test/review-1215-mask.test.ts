// Regression tests for release 0.2.66 (U3 of the outside audit of 2026-12-15): a link target or a Location whose user
// information is hidden behind an invisible character that is not a leading format character. Up to 0.2.65 a leading
// U+2800, U+FFFC or noncharacter, and an invisible character between the slashes of "//user:secret@host", showed the
// secret. Every test that names a secret fails on 0.2.65. A test whose name ends in "(control)" pins a shape that must
// be shown as before. The secret is a made-up canary value, no real credential. The invisible characters are built from
// code points, so no escape in this file has to survive an editor.

import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { fetchUrl, type FetchOptions, type Resolver } from '../src/fetch.js';
import { maskUrl, movedUserinfoMask } from '../src/normalize.js';

const SECRET = 'CANARYPWD7f3a';
const cp = (n: number): string => String.fromCodePoint(n);
const INVISIBLE: Array<[string, number]> = [
  ['U+2800 braille blank', 0x2800],
  ['U+FFFC object replacement character', 0xfffc],
  ['U+FDD0 noncharacter', 0xfdd0],
  ['U+FFFF noncharacter', 0xffff],
  ['U+1FFFE noncharacter', 0x1fffe],
  ['U+200B zero width space', 0x200b],
  ['U+2060 word joiner', 0x2060],
  ['U+034F combining grapheme joiner', 0x034f],
  ['U+200E left-to-right mark', 0x200e],
  ['U+202E right-to-left override', 0x202e],
  ['U+0007 control', 0x07],
  ['U+2028 line separator', 0x2028],
];

describe('U3: a leading invisible character hides nothing (0.2.66)', () => {
  // A leading control character at or below U+0020 is trimmed by the URL parser itself, so it is no case here.
  for (const [name, n] of INVISIBLE.filter(([, c]) => c > 0x20)) {
    it(`${name} in front of //user:secret@host is shown as ***`, () => {
      const t = `${cp(n)}//user:${SECRET}@example.com/x`;
      assert.equal(movedUserinfoMask(t), '***');
      assert.ok(!maskUrl(t).includes(SECRET), maskUrl(t));
    });
  }
  it('U+2800, U+FFFC and a noncharacter in front of https://user:secret@host/x are shown as ***', () => {
    for (const n of [0x2800, 0xfffc, 0xfdd0]) {
      const t = `${cp(n)}https://user:${SECRET}@example.com/x`;
      assert.equal(movedUserinfoMask(t), '***');
      assert.ok(!maskUrl(t).includes(SECRET), maskUrl(t));
    }
  });
  it('a target without an at sign behind a leading U+2800 is unchanged (control)', () => {
    assert.equal(movedUserinfoMask(`${cp(0x2800)}/docs/page`), null);
    assert.equal(maskUrl(`${cp(0x2800)}/docs/page`), `${cp(0x2800)}/docs/page`);
  });
});

describe('U3: an invisible character between the slashes of a user information address (0.2.66)', () => {
  for (const [name, n] of INVISIBLE) {
    it(`a slash, ${name}, a slash and user:secret@host/x is shown as //***`, () => {
      const t = `/${cp(n)}/user:${SECRET}@example.com/x`;
      assert.equal(movedUserinfoMask(t), '//***');
      assert.equal(maskUrl(t), '//***');
    });
  }
  it('the invisible character may stand in the scheme part too: https:/ U+200B /user:secret@host/x', () => {
    const t = `https:/${cp(0x200b)}/user:${SECRET}@example.com/x`;
    assert.ok(!maskUrl(t).includes(SECRET), maskUrl(t));
  });
  it('an invisible character that makes a moved shape visible: https://CORP U+200B backslash erik:secret@host is masked', () => {
    const bs = String.fromCharCode(92);
    const t = `https://CORP${cp(0x200b)}${bs}erik:${SECRET}@example.com/x`;
    assert.ok(!maskUrl(t).includes(SECRET), maskUrl(t));
  });
  it('a relative path with an at sign stays a path: /user:secret@host/x (control)', () => {
    assert.equal(movedUserinfoMask(`/user:${SECRET}@example.com/x`), null);
  });
  it('a password that starts with a slash stays shown: alice:/secret@host (documented limit, control)', () => {
    assert.equal(movedUserinfoMask(`alice:/${SECRET}@example.com`), null);
  });
  it('an at sign in the path of an address with an invisible character is not masked as user information (control)', () => {
    const t = `https://example.com/a${cp(0x200b)}/b@c`;
    assert.equal(movedUserinfoMask(t), null);
  });
  it('an invisible character in an address without an at sign is not touched (control)', () => {
    const t = `https://example.com/a${cp(0x200b)}b`;
    assert.equal(movedUserinfoMask(t), null);
    assert.ok(!maskUrl(t).includes('***'), maskUrl(t));
  });
  it('a plain protocol-relative address with user information keeps its old display (control)', () => {
    assert.equal(movedUserinfoMask(`//user:${SECRET}@example.com/x`), null);
  });
});

describe('U3: a followed Location with an invisible character (0.2.66)', () => {
  const host = 'parity.test';
  let server: http.Server;
  let port = 0;
  const resolver: Resolver = async (h) => {
    if (h === host) return [{ address: '127.0.0.1', family: 4 }];
    throw new Error(`ENOTFOUND ${h}`);
  };
  const options = (accept: string): FetchOptions => ({ accept, timeoutMs: 3000, maxBytes: 1 << 20, resolver, testAllowHosts: [host] });
  const url = (p: string) => `http://${host}:${port}${p}`;
  const bytes = (s: string) => Buffer.from(s, 'utf8').toString('latin1');
  before(async () => {
    server = http.createServer((req, res) => {
      const p = new URL(req.url ?? '/', 'http://x').pathname;
      const go = (location: string) => { res.writeHead(302, { location }); res.end(); };
      if (p === '/mid') return go(bytes(`/${cp(0x200b)}/user:${SECRET}@example.com/p`));
      if (p === '/braille') return go(bytes(`/${cp(0x2800)}/user:${SECRET}@example.com/p`));
      if (p === '/lead') return go(bytes(`${cp(0x2800)}//user:${SECRET}@example.com/p`));
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<main><p>x</p></main>');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  after(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));

  for (const p of ['/mid', '/braille', '/lead']) {
    it(`the followed address of Location ${p} shows as its scheme and //***/`, async () => {
      const r = await fetchUrl(url(p), options('text/html'));
      assert.equal(r.shownFinalUrl, 'http://***/');
    });
  }
  it('a Location without an invisible character is followed as before (control)', async () => {
    const r = await fetchUrl(url('/ok'), options('text/html'));
    assert.equal(r.shownFinalUrl, undefined);
  });
});
