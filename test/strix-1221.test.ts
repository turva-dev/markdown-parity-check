// Regression tests for release 0.2.71 (Strix deep run of 2026-12-21). A scheme-less link target whose password holds a < or
// a > showed the password, a Content-Type charset with a leading U+00A0 was read as the encoding a browser does not find,
// a <!--> or <!---> comment hid the meta charset after it, and a body sent in many small chunks was kept as one Buffer per
// chunk. The secret is a made-up canary value, no real credential. A test whose name ends in "(control)" pins a shape that
// must be read as before.

import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { fetchUrl, type FetchOptions, type Resolver } from '../src/fetch.js';
import { maskUrl } from '../src/normalize.js';

const SECRET = 'CANARYPWD1221';

describe('0.2.71: a scheme-less link target is read as a whole', () => {
  it('masks a password that holds a > or a <', () => {
    for (const t of [`user:>${SECRET}@host.example/p`, `user:<${SECRET}@host.example/p`, `user:a>${SECRET}@host.example/p?x=1`]) {
      const shown = maskUrl(t);
      assert.ok(!shown.includes(SECRET), shown);
      assert.match(shown, /^user:\*\*\*@host\.example\/p/, shown);
    }
  });
  it('shows a target without user information as written (control)', () => {
    assert.equal(maskUrl('/docs/a>b'), '/docs/a>b');
    assert.ok(!maskUrl('Contact:jane@example.com').includes('***'), maskUrl('Contact:jane@example.com'));
  });
});

describe('0.2.71: charset and comments as a browser reads them', () => {
  const host = 'strix-1221.example';
  let server: http.Server;
  let port = 0;
  // 0xC0 0xC1 is "\u0410\u0411" in windows-1251 and not UTF-8.
  const cyrillic = Buffer.from([0xc0, 0xc1]);
  const page = (head: string) => Buffer.concat([Buffer.from(`${head}<html><body><p>`, 'latin1'), cyrillic, Buffer.from('</p></body></html>', 'latin1')]);
  before(async () => {
    server = http.createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      if (path === '/nbsp') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=\u00a0windows-1251' });
        return res.end(page(''));
      }
      if (path === '/plain-charset') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset= windows-1251 ' });
        return res.end(page(''));
      }
      if (path === '/short-comment' || path === '/short-comment-2') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        return res.end(page(path === '/short-comment' ? '<!--><meta charset="windows-1251">' : '<!---><meta charset="windows-1251">'));
      }
      if (path === '/long-comment') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        return res.end(page('<!-- <meta charset="iso-8859-2"> --><meta charset="windows-1251">'));
      }
      if (path === '/small-chunks') {
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        let i = 0;
        const next = () => {
          if (i >= 5000) return res.end();
          res.write(String.fromCharCode(97 + (i % 26)));
          i++;
          setImmediate(next);
        };
        return next();
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as AddressInfo).port;
  });
  after(async () => {
    await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  });
  const resolver: Resolver = async (hostname) => {
    if (hostname === host) return [{ address: '127.0.0.1', family: 4 }];
    throw new Error(`ENOTFOUND ${hostname}`);
  };
  const options = (accept: string): FetchOptions => ({ accept, timeoutMs: 10000, maxBytes: 1024 * 1024, resolver, testAllowHosts: [host] });
  const get = (path: string, accept = 'text/html') => fetchUrl(`http://${host}:${port}${path}`, options(accept));

  it('does not strip U+00A0 from a charset value, so no encoding is found and UTF-8 is used', async () => {
    const r = await get('/nbsp');
    assert.ok(!r.body.includes('\u0410\u0411'), r.body);
    assert.ok(r.body.includes('\ufffd'), r.body);
  });
  it('strips ASCII white space around a charset value (control)', async () => {
    assert.ok((await get('/plain-charset')).body.includes('\u0410\u0411'));
  });
  it('ends a <!--> and a <!---> comment at once, so the meta charset after it counts', async () => {
    assert.ok((await get('/short-comment')).body.includes('\u0410\u0411'));
    assert.ok((await get('/short-comment-2')).body.includes('\u0410\u0411'));
  });
  it('still skips a meta charset inside a whole comment (control)', async () => {
    assert.ok((await get('/long-comment')).body.includes('\u0410\u0411'));
  });
  it('keeps a body sent in many small writes whole and in order', async () => {
    const r = await get('/small-chunks', 'text/markdown');
    assert.equal(r.bytes, 5000);
    assert.equal(r.body, Array.from({ length: 5000 }, (_, i) => String.fromCharCode(97 + (i % 26))).join(''));
  });
});
