// Regression tests for release 0.2.75: an address typed on the command line is named in its masked typed form wherever a
// report or an error names it. The URL parser writes a space as %20, drops a tab and a line break and reads the rest as a
// path or a query, so the parsed address of "https://host.example/p user:secret@other.example/q" is another text than the
// typed one, and the two were masked by different rules. Every test fails on 0.2.74, except those with "(control)" in the
// name: they pin what must stay as it was. The canary is a made-up value, no real credential, and the unusual characters
// are built from code points, so no escape in this file has to survive an editor.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { main } from '../src/cli.js';
import { fetchUrl, type Resolver } from '../src/fetch.js';
import { maskEnteredValue, maskUrl } from '../src/normalize.js';
import { renderJson, renderText } from '../src/report.js';
import { run, type Report, type SourceInput } from '../src/run.js';

const CANARY = 'QzXv7Kp9Wm';
const BS = String.fromCharCode(92);
const cp = (n: number): string => String.fromCodePoint(n);
const HOST = 'parity.test';
const CREDENTIAL = `user:${CANARY}@other.example/q`;
/** What stands between the path of the address and the user information. `spaced` says that it is or holds white space, which
 * decides the form docs/masking.md gives the value. `masked` marks the ones whose password 0.2.74 did not show either,
 * although it named the address of the spaced ones in another form. */
const GAPS: Array<{ name: string; gap: string; spaced: boolean; masked: boolean; shown?: string }> = [
  { name: 'a space', gap: ' ', spaced: true, masked: false },
  { name: 'U+00A0 no-break space', gap: cp(0xa0), spaced: true, masked: true },
  { name: 'U+3000 ideographic space', gap: cp(0x3000), spaced: true, masked: false },
  { name: 'a tab', gap: cp(0x09), spaced: true, masked: false },
  { name: 'a line feed', gap: cp(0x0a), spaced: true, masked: false },
  { name: 'a vertical tab', gap: cp(0x0b), spaced: true, masked: false },
  { name: 'U+2028 line separator', gap: cp(0x2028), spaced: true, masked: true },
  { name: 'U+200B zero width space', gap: cp(0x200b), spaced: false, masked: false },
  { name: 'U+2060 word joiner', gap: cp(0x2060), spaced: false, masked: true },
  { name: 'a query with a space', gap: '?foo ', spaced: true, masked: false },
  { name: 'a query with a value and a space', gap: '?a=1&b ', spaced: true, masked: false },
  { name: 'a fragment with a space', gap: '#x ', spaced: true, masked: true, shown: '***' },
];
const control = (is: boolean): string => (is ? ' (control)' : '');

// Three changed links: a relative one, one whose HTML side leads to the page itself and one whose Markdown side does.
const HTML = '<main><h1>Hello</h1><p>See <a href="next">next</a>, <a href="#x">x</a> and <a href="z">z</a>.</p></main>';
const MARKDOWN = '# Hello\n\nSee [next](other), [x](y) and [z](#z).\n';

let server: http.Server;
let origin = '';
/** The request targets of the addresses that the tests give, each under itself (`cli` adds them). A server that repeats the
 * address it was asked for answers from here and never writes the text of a request into a response (0.2.76). */
const expected = new Map<string, string>();
/** Targets that a repeating answer was asked for and no test gave. The last hook requires that there are none. */
const strangers: string[] = [];
const expect = (target: string): string => { expected.set(target, target); return target; };
const resolver: Resolver = async (h) => {
  if (h === HOST) return [{ address: '127.0.0.1', family: 4 }];
  throw new Error(`ENOTFOUND ${h}`);
};
before(async () => {
  server = http.createServer((req, res) => {
    const target = req.url ?? '/';
    const kind = /^\/([a-z]+)/.exec(target)?.[1] ?? '';
    const go = (location: string) => { res.writeHead(302, { location }); res.end(); };
    const asked = expected.get(target);
    if (asked === undefined && /^(?:loop|many|slash|echo)/.test(kind)) { strangers.push(target); res.writeHead(500); return res.end('no'); }
    if (kind.startsWith('missing')) { res.writeHead(404); return res.end('no'); }
    if (kind.startsWith('silent')) return;
    if (kind.startsWith('big')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('a'.repeat(200_000)); }
    if (kind.startsWith('loop')) return go(asked!);
    if (kind.startsWith('many')) return go(expect(`${asked}x`));
    if (kind.startsWith('noloc')) { res.writeHead(302); return res.end(); }
    if (kind.startsWith('badloc')) return go('http://[');
    if (kind.startsWith('relative') && !target.includes('landed')) return go('landed');
    if (kind.startsWith('slash') && !target.endsWith('/')) return go(expect(`${asked}/`));
    if (kind.startsWith('clean')) return go('/ok');
    if (kind.startsWith('encoding')) { res.writeHead(200, { 'content-encoding': 'unknown' }); return res.end('x'); }
    if (kind.startsWith('reset')) return void req.socket.destroy();
    if (kind.startsWith('echo')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(`<html><head><base href="${origin}${asked}"></head><body>${HTML}</body></html>`); }
    const markdown = (req.headers['accept'] ?? '').includes('text/markdown');
    res.writeHead(200, { 'content-type': markdown ? 'text/markdown' : 'text/html' });
    return res.end(markdown ? MARKDOWN : HTML);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://${HOST}:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
  assert.deepEqual(strangers, []);
});

interface Outcome { code: number; stdout: string; stderr: string; all: string }

async function cli(args: string[], timeoutMs = 10_000): Promise<Outcome> {
  for (const a of args.filter((x) => x.startsWith(origin))) { const u = new URL(a); expect(u.pathname + u.search); }
  let stdout = '';
  let stderr = '';
  const io = { stdout: (s: string) => { stdout += s; }, stderr: (s: string) => { stderr += s; } };
  const code = await main(args, io, { fetch: (u, o) => fetchUrl(u, { ...o, resolver, testAllowHosts: [HOST], maxBytes: 100_000, timeoutMs }) });
  return { code, stdout, stderr, all: stdout + stderr };
}

/** The arguments that give the typed address to --url, or to --markdown-url next to an ordinary --url. */
const forms: Record<string, (typed: string) => string[]> = {
  '--url': (typed) => ['--url', typed],
  '--markdown-url': (typed) => ['--url', `${origin}/ok`, '--markdown-url', typed],
};

describe('a typed address reaches no output with its password (0.2.75)', () => {
  // Every way a run can end, so every place that names the address is reached: the sources and the links of a finished
  // comparison, and each error of the fetch. The other gaps take one of each kind, since the address is named in one place.
  const every = ['ok', 'missing', 'silent', 'big', 'loop', 'many', 'noloc', 'badloc', 'relative', 'slash', 'clean', 'encoding', 'reset'];
  const some = ['ok', 'big', 'loop', 'slash'];
  for (const { name, gap, masked } of GAPS) {
    for (const [option, form] of Object.entries(forms)) {
      it(`${option}, ${name}${control(masked)}`, async () => {
        const leaks: string[] = [];
        await Promise.all((gap === ' ' ? every : some).flatMap((ending) => ['text', 'json'].map(async (format) => {
          const r = await cli([...form(`${origin}/${ending}${gap}${CREDENTIAL}`), '--format', format], ending === 'silent' ? 200 : undefined);
          if (r.all.includes(CANARY)) leaks.push(`${ending}/${format}`);
        })));
        assert.deepEqual(leaks, []);
      });
    }
  }

  it('a name that does not resolve and an address that is not public', async () => {
    for (const start of ['http://gone.test/p', 'http://127.0.0.1/p']) {
      const r = await cli(['--url', `${start} ${CREDENTIAL}`, '--format', 'json']);
      assert.equal(r.code, 2);
      assert.ok(!r.all.includes(CANARY), r.all);
      assert.ok(r.stderr.includes('for ***@other.example/q: '), r.stderr);
    }
  });

  it('the report file of --output', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-entry-'));
    try {
      for (const format of ['text', 'json']) {
        const target = path.join(dir, `report.${format}`);
        await cli(['--url', `${origin}/ok ${CREDENTIAL}`, '--format', format, '--output', target]);
        const written = fs.readFileSync(target, 'utf8');
        assert.ok(!written.includes(CANARY), written);
        assert.ok(written.includes('***@other.example/q'), written);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('how the address is named (docs/masking.md)', () => {
  for (const { name, gap, spaced, masked, shown } of GAPS) {
    it(`url, requestedUrl and baseUrl are the masked typed value: ${name}${control(masked && !spaced)}`, async () => {
      const typed = `${origin}/ok${gap}${CREDENTIAL}`;
      const source = (JSON.parse((await cli(['--url', typed, '--format', 'json'])).stdout) as Report).sources.html;
      const expected = shown ?? (spaced ? '***@other.example/q' : maskEnteredValue(typed));
      assert.ok(!expected.includes(CANARY));
      assert.deepEqual([source.url, source.requestedUrl, source.baseUrl], [expected, expected, expected]);
    });
  }

  it('a query after the last @ is shown as ?*** and not masked a second time', async () => {
    const out = JSON.parse((await cli(['--url', `${origin}/ok ${CREDENTIAL}?token=${CANARY}`, '--format', 'json'])).stdout) as Report;
    assert.equal(out.sources.html.url, '***@other.example/q?***');
    assert.equal(out.sources.html.requestedUrl, '***@other.example/q?***');
  });

  it('after a redirect the final address is its scheme and //***/, also when the Location is a root path', async () => {
    for (const ending of ['relative', 'slash', 'clean']) {
      const out = JSON.parse((await cli(['--url', `${origin}/${ending} ${CREDENTIAL}`, '--format', 'json'])).stdout) as Report;
      assert.equal(out.sources.html.url, 'http://***/', ending);
      assert.equal(out.sources.html.requestedUrl, '***@other.example/q', ending);
      assert.equal(out.sources.html.redirects, 1, ending);
    }
  });

  it('a relative link is shown as it is written, and a link to the page itself as the masked address', async () => {
    const out = JSON.parse((await cli(['--url', `${origin}/ok ${CREDENTIAL}`, '--format', 'json'])).stdout) as Report;
    const links = out.findings.filter((f) => f.code === 'LINK_TARGET_CHANGED').map((f) => [f.before, f.after]);
    assert.deepEqual(links, [['next', 'other'], ['***@other.example/q', 'y'], ['z', '***@other.example/q']]);
  });

  // The last "@" of these stands in a query value or in the fragment, which a report masks, so nothing after it is shown.
  // In the last group the last "@" stands in the path or in a query name, and only a query value holds the white space.
  const secrets: Array<[string, string]> = [
    [`/ok my page?email=a@b.example&token=${CANARY}`, '***'],
    [`/ok my page?token=abc@${CANARY}`, '***'],
    [`/ok my page#access=a@${CANARY}`, '***'],
    [`/ok my page#a@${CANARY}`, '***'],
    [`/ok my page?a=1#a@${CANARY}`, '***'],
    [`/ok?email=a@b.example&\ntoken=${CANARY}`, '***'],
    [`/ok?x user:pw=1@${CANARY}`, '***'],
    [`/ok?foo user:pw@other.example/q&token=${CANARY}`, '***@other.example/q'],
    [`/ok?foo user:pw@other.example/q=${CANARY}`, '***@other.example/q'],
    [`/ok?q=two words&email=a@b.example&token=${CANARY}`, '***'],
    [`/ok?password=my pass@${CANARY}`, '***'],
    [`/ok#access token=a@${CANARY}`, '***'],
    [`/ok?x=a b&user:${CANARY}@other.example/q`, '***@other.example/q'],
    [`/ok?user:${CANARY}@other.example/q&x=a b`, '***@other.example/q'],
    [`/ok?user:${CANARY}&x=a b@other.example/q`, '***'],
    [`/ok/user:${CANARY}@other.example/q?v=two words`, '***@other.example/q?***'],
  ];
  for (const [option, form] of Object.entries({ ...forms, '--base-url': null })) {
    it(`a query value or a fragment that holds the last @ is never shown: ${option}`, async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-entry-'));
      try {
        fs.writeFileSync(path.join(dir, 'a.html'), HTML);
        fs.writeFileSync(path.join(dir, 'a.md'), MARKDOWN);
        const args = form ?? ((typed: string) => ['--html-file', path.join(dir, 'a.html'), '--markdown-file', path.join(dir, 'a.md'), '--base-url', typed]);
        const side = option === '--markdown-url' ? 'markdown' : 'html';
        for (const [rest, expected] of secrets) {
          const typed = origin + rest;
          const text = await cli([...args(typed), '--format', 'text']);
          const json = await cli([...args(typed), '--format', 'json']);
          assert.ok(!(text.all + json.all).includes(CANARY), JSON.stringify(rest));
          assert.equal((JSON.parse(json.stdout) as Report).sources[side].baseUrl, expected, JSON.stringify(rest));
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      const failed = await cli([...(form ?? forms['--url']!)(`http://127.0.0.1/my page?email=a@b.example&token=${CANARY}`)]);
      assert.equal(failed.code, 2);
      assert.ok(!failed.all.includes(CANARY) && failed.stderr.includes('for ***: '), failed.stderr);
    });
  }

  // The typed and the parsed form are masked by different rules, and which one shows less depends on the shape. The one that
  // shows only what the other shows too is taken, and *** when each shows something that the other hides.
  it('the form that shows less is taken', async () => {
    const name = `k${cp(0xe4)}ytt${cp(0xe4)}j${cp(0xe4)}`;
    const encoded = encodeURIComponent(name);
    const cases: Array<[string, string]> = [
      [`/ok?${name}:${CANARY}@other.example/q`, `${origin}/ok?${encoded}%3A***%40other.example%2Fq=***`],
      [`/ok/a b@x${CANARY}/../c`, '***'],
    ];
    for (const [rest, expected] of cases) {
      const text = await cli(['--url', origin + rest, '--format', 'text']);
      const json = await cli(['--url', origin + rest, '--format', 'json']);
      const source = (JSON.parse(json.stdout) as Report).sources.html;
      assert.ok(!(text.all + json.all).includes(CANARY), JSON.stringify(rest));
      assert.deepEqual([source.url, source.requestedUrl, source.baseUrl], [expected, expected, expected]);
    }
  });

  it('a server that writes the requested address into its <base href> does not bring the password back', async () => {
    for (const gap of [' ', cp(0x3000)]) {
      const r = await cli(['--url', `${origin}/echo${gap}${CREDENTIAL}`, '--format', 'json']);
      assert.ok((JSON.parse(r.stdout) as Report).findings.length > 0);
      assert.ok(!r.all.includes(CANARY), r.all);
    }
  });

  it('the same for an address with a backslash domain, whose links 0.2.74 showed as written (control)', async () => {
    const r = await cli(['--url', `${origin}${BS}echo${BS}erik:${CANARY}@other.example/p`, '--markdown-url', `${origin}/ok`, '--format', 'json']);
    assert.ok((JSON.parse(r.stdout) as Report).findings.length > 0, r.all);
    assert.ok(!r.all.includes(CANARY), r.all);
  });

  it('maskEnteredValue counts a tab and a line break as white space', () => {
    for (const gap of [cp(0x09), cp(0x0a), cp(0x0d)]) {
      assert.equal(maskEnteredValue(`https://host.example/p${gap}${CANARY}@other.example/q`), '***@other.example/q');
      assert.equal(maskEnteredValue(`${gap}https://host.example/@user${gap}`), 'https://host.example/@user');
    }
  });

  it('maskEnteredValue leaves out the white space at the ends of a value', () => {
    assert.equal(maskEnteredValue(` https://host.example/p ${CREDENTIAL} `), '***@other.example/q');
  });

  it('a value that is no address and has its last @ after a # is shown as ***', () => {
    assert.equal(maskEnteredValue(`jane#a@${CANARY}`), '***');
  });
});

describe('--base-url is read in the same way (0.2.75)', () => {
  const offline = async (base: string, html = HTML, format = 'json', markdown = MARKDOWN): Promise<Outcome> => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-entry-'));
    try {
      fs.writeFileSync(path.join(dir, 'a.html'), html);
      fs.writeFileSync(path.join(dir, 'a.md'), markdown);
      return await cli(['--html-file', path.join(dir, 'a.html'), '--markdown-file', path.join(dir, 'a.md'), '--base-url', base, '--format', format]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  for (const { name, gap, masked } of GAPS) {
    it(`no password in the links resolved against it: ${name}${control(masked)}`, async () => {
      for (const format of ['text', 'json']) {
        const r = await offline(`https://host.example/p${gap}${CREDENTIAL}`, HTML, format);
        assert.equal(r.code, 1);
        assert.ok(!r.all.includes(CANARY), r.all);
      }
    });
  }
  it('a link to the page itself is shown as the masked base', async () => {
    const out = JSON.parse((await offline(`https://host.example/p ${CREDENTIAL}?a=1`)).stdout) as Report;
    assert.equal(out.sources.html.baseUrl, '***@other.example/q?***');
    assert.deepEqual(out.findings.map((f) => [f.before, f.after]), [['next', 'other'], ['***@other.example/q?***', 'y'], ['z', '***@other.example/q?***']]);
  });
  it('the same for a base with a backslash domain', async () => {
    const out = JSON.parse((await offline(`https://CORP${BS}erik:${CANARY}@host.example/dir/`)).stdout) as Report;
    assert.deepEqual(out.findings.map((f) => [f.before, f.after]), [['next', 'other'], ['https://***/', 'y'], ['z', 'https://***/']]);
  });
  const withBase = (href: string, body: string): string => `<html><head><base href="${href}"></head><body>${body}</body></html>`;
  it('links under a <base href> of the page are shown as written, and #x is not named as the page', async () => {
    for (const href of ['https://base.example/dir/', 'sub/']) {
      const r = await offline(`https://host.example/p ${CREDENTIAL}`, withBase(href, HTML));
      const out = JSON.parse(r.stdout) as Report;
      assert.ok(!r.all.includes(CANARY));
      assert.deepEqual(out.findings.map((f) => f.before), ['next', '', 'z'], href);
    }
  });
  it('a <base href> in raw HTML of the Markdown is read in the same way', async () => {
    const html = '<main><p>See <a href="next">next</a> and <a href="y">x</a>.</p></main>';
    for (const [href, expected] of [['https://base.example/dir/', ['other', '']], ['sub/', ['other', '']]] as const) {
      const r = await offline(`https://host.example/p ${CREDENTIAL}`, html, 'json', `<p><base href="${href}">See <a href="other">next</a> and <a href="#x">x</a>.</p>\n`);
      const out = JSON.parse(r.stdout) as Report;
      assert.ok(!r.all.includes(CANARY));
      assert.deepEqual(out.findings.filter((f) => f.code === 'LINK_TARGET_CHANGED').map((f) => f.after), expected);
    }
  });
});

describe('the comparison and ordinary addresses are unchanged', () => {
  it('white space at the ends of an address, which the URL parser removes, hides nothing (control)', async () => {
    for (const [lead, tail] of [['', '\n'], ['', '\r\n'], [' ', ' '], ['\t', '']] as const) {
      const typed = `${lead}${origin}/ok/@user${tail}`;
      const source = (JSON.parse((await cli(['--url', typed, '--format', 'json'])).stdout) as Report).sources.html;
      assert.deepEqual([source.url, source.requestedUrl], [`${origin}/ok/@user`, `${origin}/ok/@user`], JSON.stringify(typed));
    }
  });

  it('the result, the counts and the finding codes do not depend on the typed form (control)', async () => {
    const read = async (typed: string) => {
      const r = await cli(['--url', typed, '--format', 'json']);
      const out = JSON.parse(r.stdout) as Report;
      return { code: r.code, result: out.summary.result, errors: out.summary.errors, coverage: out.summary.coverage, findings: out.findings.map((f) => [f.code, f.severity, f.direction, f.message]) };
    };
    assert.deepEqual(await read(`${origin}/ok ${CREDENTIAL}`), await read(`${origin}/ok`));
  });

  it('the request goes to the address that was typed (control)', async () => {
    const typed = `${origin}/ok ${CREDENTIAL}`;
    const r = await fetchUrl(typed, { accept: 'text/html', timeoutMs: 3000, maxBytes: 100_000, resolver, testAllowHosts: [HOST] });
    assert.equal(r.finalUrl, new URL(typed).href);
    assert.equal(r.requestedUrl, typed);
  });

  it('an address with an @ and no white space is named as before (control)', async () => {
    for (const p of ['/ok/team@example.com', '/ok/@user', '/ok/a@2x.png', '/ok?mail=a@b.example', '/ok#a@b', `/ok/${cp(0xe4)}@x`]) {
      const typed = `${origin}${p}`;
      const r = await fetchUrl(typed, { accept: 'text/html', timeoutMs: 3000, maxBytes: 100_000, resolver, testAllowHosts: [HOST] });
      assert.equal(r.shownFinalUrl, undefined, p);
      const source = (JSON.parse((await cli(['--url', typed, '--format', 'json'])).stdout) as Report).sources.html;
      assert.deepEqual([source.url, source.requestedUrl], [maskUrl(typed), maskUrl(typed)], p);
    }
  });

  it('a query name with a letter outside ASCII in front of an e-mail address is named as before (control)', async () => {
    const typed = `${origin}/ok?tekij${cp(0xe4)}:matti@other.example/sivu`;
    const out = JSON.parse((await cli(['--url', typed, '--format', 'json'])).stdout) as Report;
    assert.equal(out.sources.html.url, maskUrl(new URL(typed).href));
    assert.equal(out.findings[0]!.before, `${origin}/next`);
  });

  it('an address with white space and no @ is named as it was parsed (control)', async () => {
    const source = (JSON.parse((await cli(['--url', `${origin}/ok my page`, '--format', 'json'])).stdout) as Report).sources.html;
    assert.deepEqual([source.url, source.requestedUrl], [`${origin}/ok%20my%20page`, `${origin}/ok%20my%20page`]);
  });

  it('user information that is a path segment is shown, as docs/masking.md says (control)', async () => {
    for (const slash of ['/', BS]) {
      const source = (JSON.parse((await cli(['--url', `${origin}/ok${slash}${CREDENTIAL}`, '--format', 'json'])).stdout) as Report).sources.html;
      assert.deepEqual([source.url, source.requestedUrl], [`${origin}/ok/${CREDENTIAL}`, `${origin}/ok/${CREDENTIAL}`]);
    }
  });

  it('a library caller with an ordinary base gets the resolved address of a link to the page (control)', () => {
    const source = (body: string): SourceInput => ({ meta: { kind: 'url', url: 'https://host.example/p', contentType: 'text/markdown', bytes: body.length }, body, base: 'https://host.example/p' });
    const report = run(source(HTML), source(MARKDOWN), { strict: false, mode: 'url' });
    assert.deepEqual(report.findings.map((f) => f.before), ['https://host.example/next', 'https://host.example/p', 'https://host.example/z']);
    assert.equal((JSON.parse(renderJson(report)) as Report).findings[1]!.before, 'https://host.example/p');
    assert.equal(renderText(report).split('\n').filter((line) => line.trim() === 'before: https://host.example/p').length, 1);
  });
});
