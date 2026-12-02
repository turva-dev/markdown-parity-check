// Regression tests for release 0.2.47 (the fixes of the 2026-12-02 outside review): a doctype with white space of any
// length is HTML, an invisible format character in front of a credential does not unmask it, a colon and a tab in front
// of one is masked in a link finding, the raw HTML wrapper work is bounded, the report file is written through a
// random temporary name that is never deleted unless it was created, a selector and a source address are masked
// before they are cut, the release check reads the registry with limits, and a link under a <base href> is not
// confirmed by the same written target.
// Every test fails on 0.2.46, except those whose name ends in "(control)", which pin behaviour that must not change,
// and the U+FEFF case of the invisible-prefix set, which 0.2.46 already masked and which stays as a guard.
// No test here measures time: the bound of F2 is a count of characters. The secrets in this file are made up.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { main } from '../src/cli.js';
import { renderJson, renderText } from '../src/report.js';
import { run, deliveryFindings, type RunOptions, type SourceInput, type SourceMeta } from '../src/run.js';
import { downloadVerified, fetchRegistryVersion, type FetchLike } from '../tools/release-check.js';

const fileSource = (body: string, base: string | null = null): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base });
const offline: RunOptions = { strict: false, mode: 'offline' };
const urlMeta = (contentType: string): SourceMeta => ({ kind: 'url', url: 'https://example.com/p', status: 200, contentType, bytes: 1 });
const chr = (cp: number) => String.fromCodePoint(cp);
// The link fields of a finding: the message and the two targets. The excerpt of a block shows its text, as the README says.
const linkFields = (findings: Array<{ code: string; message: string; before?: string; after?: string }>) => JSON.stringify(findings.filter((f) => f.code.startsWith('LINK_')).map((f) => [f.message, f.before, f.after]));

describe('F5: a doctype with long white space (0.2.47)', () => {
  const page = (gap: string) => `<!doctype${gap}html>\n<head><title>T</title></head><body><main><h1>Title</h1><p>Hello world paragraph.</p></main></body>`;
  const codes = (gap: string, prefix = '') => deliveryFindings(urlMeta('text/markdown'), prefix + page(gap)).map((f) => f.code);

  it('is read as HTML whatever the length or kind of the white space', () => {
    for (const gap of [' '.repeat(19), ' '.repeat(20), ' '.repeat(21), ' '.repeat(40), '\n'.repeat(25), '\t'.repeat(25), ' '.repeat(5000)]) {
      assert.deepEqual(codes(gap), ['DELIVERY_MARKDOWN_IS_HTML'], `gap of ${gap.length}`);
    }
    assert.deepEqual(codes(' '.repeat(25), '<!-- c -->'), ['DELIVERY_MARKDOWN_IS_HTML']);
  });
  it('fails a strict URL run that would otherwise pass on equal content', () => {
    const html = { meta: urlMeta('text/html'), body: page(' '), base: null };
    const md = { meta: urlMeta('text/markdown'), body: page(' '.repeat(25)), base: null };
    const r = run(html, md, { strict: true, mode: 'url' });
    assert.equal(r.summary.result, 'fail');
    assert.equal(r.summary.exitCode, 1);
    assert.ok(r.findings.some((f) => f.code === 'DELIVERY_MARKDOWN_IS_HTML'));
  });
  it('reads a gap of two million characters', () => {
    assert.deepEqual(codes(' '.repeat(2_000_000)), ['DELIVERY_MARKDOWN_IS_HTML']);
  });
  it('still lets plain Markdown, and a declaration that is not a doctype, through (control)', () => {
    assert.deepEqual(deliveryFindings(urlMeta('text/markdown'), '# Title\n\nHello.\n').map((f) => f.code), []);
    assert.deepEqual(deliveryFindings(urlMeta('text/markdown'), '<!ENTITY x "y">\n# Title\n').map((f) => f.code), []);
    assert.deepEqual(deliveryFindings(urlMeta('text/markdown'), `<!doctype${' '.repeat(25)}svg>\n# Title\n`).map((f) => f.code), []);
  });
});

describe('F10: an invisible format character in front of //user:secret@host (0.2.47)', () => {
  const marks = [0x2060, 0x200c, 0x200d, 0x200e, 0x00ad, 0xfeff, 0x2061, 0x034f, 0x115f];
  for (const cp of marks) {
    it(`U+${cp.toString(16).toUpperCase().padStart(4, '0')} does not show the user information in a link finding`, () => {
      const href = `${chr(cp)}//user:SuperSecret@host.example/p`;
      const html = `<main><p>Hello <a href="${href}">go</a></p></main>`;
      const md = 'Hello [go](https://other.example/z)\n';
      const r = run(fileSource(html, 'https://base.example/dir/'), fileSource(md, 'https://base.example/dir/'), offline);
      assert.ok(r.findings.some((f) => f.code === 'LINK_TARGET_CHANGED'), 'the link difference is still reported');
      assert.equal(renderJson(r).includes('SuperSecret'), false);
      assert.equal(renderText(r).includes('SuperSecret'), false);
    });
  }
  it('masks the plain form and a space in front of it as before (control)', () => {
    for (const lead of ['', ' ']) {
      const html = `<main><p>Hello <a href="${lead}//user:SuperSecret@host.example/p">go</a></p></main>`;
      const r = run(fileSource(html, 'https://base.example/dir/'), fileSource('Hello [go](https://other.example/z)\n', 'https://base.example/dir/'), offline);
      assert.equal(renderJson(r).includes('SuperSecret'), false);
    }
  });
});

describe('F11: a colon and a tab in front of secret@host/path (0.2.47)', () => {
  const BS = String.fromCharCode(92);
  const cases: Array<[string, string]> = [
    [':\tSuperSecret@host.example/p', 'bare colon and tab'],
    ['x :\tSuperSecret@host.example/p y', 'colon and tab after a space'],
    [`${BS}${BS}corp${BS}erik:\tSuperSecret@host.example/p`, 'backslash user name'],
  ];
  for (const [text, label] of cases) {
    it(`does not show the address in a link finding: ${label}`, () => {
      const html = `<main><p>${text.replace(/\t/g, ' ').replace(/\\/g, '&#92;')}</p></main>`;
      const r = run(fileSource(html), fileSource(`${text}\n`), offline);
      const links = r.findings.filter((f) => f.code.startsWith('LINK_'));
      assert.ok(links.length > 0, 'the e-mail link that the Markdown parser made is reported');
      assert.equal(linkFields(links).includes('SuperSecret'), false);
    });
  }
  it('keeps the label forms masked as before (control)', () => {
    for (const text of ['Email:\tSuperSecret@host.example/p', 'user:\tSuperSecret@host.example/p']) {
      const r = run(fileSource('<main><p>' + text.replace(/\t/g, ' ') + '</p></main>'), fileSource(`${text}\n`), offline);
      assert.equal(linkFields(r.findings).includes('SuperSecret'), false);
    }
  });
});

describe('F4: a source address with a space in its query or fragment (0.2.47)', () => {
  it('is masked in both formats', () => {
    for (const u of ['https://example.com/p?token=part1 SuperSecret', 'https://example.com/p#frag1 SuperSecret']) {
      const report = run(fileSource('<main><p>Hello</p></main>'), fileSource('Hello\n'), offline);
      report.sources.html = { kind: 'url', url: u, requestedUrl: u, baseUrl: u, status: 200, contentType: 'text/html', bytes: 1 };
      assert.equal(renderJson(report).includes('SuperSecret'), false, u);
      assert.equal(renderText(report).includes('SuperSecret'), false, u);
    }
  });
  it('leaves an address without a secret as it was (control)', () => {
    const report = run(fileSource('<main><p>Hello</p></main>'), fileSource('Hello\n'), offline);
    report.sources.html = { kind: 'url', url: 'https://example.com/docs/page', status: 200, contentType: 'text/html', bytes: 1 };
    assert.match(renderJson(report), /https:\/\/example\.com\/docs\/page/);
  });
});

describe('F8: a matching selector that holds a credential (0.2.47)', () => {
  const html = (attr: string) => `<main><a href="https://user:SuperSecret@host.example/p" title="user:SuperSecret@host" class="${'a'.repeat(100)}" x="${attr}">link text here</a><p data-a="${attr}">Hello</p></main>`;
  it('is shown masked when it is written without a scheme', () => {
    for (const selector of ['a[href*="user:SuperSecret@host.example"]', 'a[title="user:SuperSecret@host"]']) {
      const r = run(fileSource(html('x')), fileSource('link text here\n\nHello\n'), { ...offline, selector });
      assert.equal(renderJson(r).includes('SuperSecret'), false, selector);
      assert.equal(renderText(r).includes('SuperSecret'), false, selector);
    }
  });
  it('is shown masked when the cut at 120 characters falls inside the password', () => {
    for (let pad = 76; pad <= 104; pad += 2) {
      const value = `${'q'.repeat(pad)}https://user:SuperSecret@host.example/p`;
      const r = run(fileSource(html(value)), fileSource('link text here\n\nHello\n'), { ...offline, selector: `[data-a="${value}"]` });
      assert.equal(renderJson(r).includes('Super'), false, `pad ${pad}`);
      assert.equal(renderText(r).includes('Super'), false, `pad ${pad}`);
    }
  });
  it('shows a selector without an at sign as it was (control)', () => {
    const r = run(fileSource('<main><p class="lead">Hello</p></main>'), fileSource('Hello\n'), { ...offline, selector: 'p.lead' });
    assert.equal(r.extraction?.html.strategy, 'selector:p.lead');
  });
});

describe('F2: the work of reading raw HTML blocks behind open elements is bounded (0.2.47)', () => {
  const page = '<html><body><main><p>ok</p></main></body></html>';
  const nested = (d: number, b: number) => '<div hidden>' + '<div>'.repeat(d - 1) + '\n\n' + '<hr>\n\n'.repeat(b) + '</div>'.repeat(d) + '\n\n<p>ok</p>\n';
  const anchored = (b: number) => `<div><a href='${'"'.repeat(8192)}'>` + '\n\n' + '<hr>\n\n'.repeat(b) + '</a></div>\n\n<p>ok</p>\n';

  it('stops a deep stack read again for many blocks with a message that names the limit', () => {
    assert.throws(() => run(fileSource(page), fileSource(nested(800, 1600)), offline), /Raw HTML wrapper limit exceeded/);
  });
  it('stops one long link target held open over many blocks', () => {
    assert.throws(() => run(fileSource(page), fileSource(anchored(600)), offline), /Raw HTML wrapper limit exceeded/);
  });
  it('is a run error for the command line (exit code 2)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-1202-'));
    try {
      fs.writeFileSync(path.join(dir, 'a.html'), page);
      fs.writeFileSync(path.join(dir, 'a.md'), nested(800, 1600));
      let err = '';
      const code = await main(['--html-file', path.join(dir, 'a.html'), '--markdown-file', path.join(dir, 'a.md'), '--format', 'json'], { stdout: () => undefined, stderr: (s) => (err += s) });
      assert.equal(code, 2);
      assert.match(err, /Raw HTML wrapper limit exceeded/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('still reads a stack and block count that a document may have (control)', () => {
    const r = run(fileSource(page), fileSource(nested(100, 200)), offline);
    assert.equal(r.summary.exitCode, 0);
    const shallow = run(fileSource(page), fileSource('<div>\n\n' + '<hr>\n\n'.repeat(5000) + '</div>\n\n<p>ok</p>\n'), offline);
    assert.equal(shallow.summary.exitCode, 0);
  });
});

describe('F7: the report file is written through a random temporary name (0.2.47)', () => {
  function workDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-1202-'));
    fs.writeFileSync(path.join(dir, 'a.html'), '<main><p>Hello</p></main>');
    fs.writeFileSync(path.join(dir, 'a.md'), 'Hello\n');
    return dir;
  }
  const args = (dir: string, out: string) => ['--html-file', path.join(dir, 'a.html'), '--markdown-file', path.join(dir, 'a.md'), '--format', 'json', '--output', out];

  it('does not delete or stop on a file that has the name the old scheme built from the process id and the clock', async () => {
    const dir = workDir();
    const realNow = Date.now;
    try {
      Date.now = () => 1234567890123;
      const victim = path.join(dir, `.report.json.${process.pid}.1234567890123.tmp`);
      fs.writeFileSync(victim, 'a file that was there before');
      let err = '';
      const code = await main(args(dir, path.join(dir, 'report.json')), { stdout: () => undefined, stderr: (s) => (err += s) });
      Date.now = realNow;
      assert.equal(code, 0, err);
      assert.equal(fs.readFileSync(victim, 'utf8'), 'a file that was there before');
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8')).summary.result, 'pass');
    } finally {
      Date.now = realNow;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('leaves no temporary file behind after a write that worked (control)', async () => {
    const dir = workDir();
    try {
      const code = await main(args(dir, path.join(dir, 'report.json')), { stdout: () => undefined, stderr: () => undefined });
      assert.equal(code, 0);
      assert.deepEqual(fs.readdirSync(dir).sort(), ['a.html', 'a.md', 'report.json']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('removes the temporary file it created when the rename fails, and nothing else (control)', async () => {
    const dir = workDir();
    try {
      fs.mkdirSync(path.join(dir, 'report.json'));
      fs.writeFileSync(path.join(dir, 'keep.tmp'), 'x');
      let err = '';
      const code = await main(args(dir, path.join(dir, 'report.json')), { stdout: () => undefined, stderr: (s) => (err += s) });
      assert.equal(code, 2);
      assert.match(err, /Cannot write report/);
      assert.deepEqual(fs.readdirSync(dir).sort(), ['a.html', 'a.md', 'keep.tmp', 'report.json']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('F12: the release check reads the registry with limits (0.2.47)', () => {
  type Res = Awaited<ReturnType<FetchLike>>;
  const res = (status: number, body: string | ArrayBuffer, headers: Record<string, string> = {}): Res => ({
    status,
    arrayBuffer: async () => (typeof body === 'string' ? new TextEncoder().encode(body).buffer : body) as ArrayBuffer,
    text: async () => (typeof body === 'string' ? body : ''),
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  });
  const record = (tarball: string) => JSON.stringify({ version: '1.0.0', dist: { tarball, integrity: 'sha512-AAAA' } });
  const fetchRecord = (tarball: string) => fetchRegistryVersion('https://registry.test', 'fixture-pkg', '1.0.0', async () => res(200, record(tarball)));

  it('refuses a tarball address on another host than the registry', async () => {
    await assert.rejects(fetchRecord('https://evil.example/fixture-pkg-1.0.0.tgz'), /another host/);
  });
  it('refuses a tarball address that is not https, and one that is not an address', async () => {
    await assert.rejects(fetchRecord('http://registry.test/fixture-pkg-1.0.0.tgz'), /not an https address/);
    await assert.rejects(fetchRecord('not an address'), /not an address/);
  });
  it('accepts the registry host over https (control)', async () => {
    const dist = await fetchRecord('https://registry.test/fixture-pkg/-/fixture-pkg-1.0.0.tgz');
    assert.equal(dist?.integrity, 'sha512-AAAA');
  });
  it('gives every request a time limit', async () => {
    const seen: Array<AbortSignal | undefined> = [];
    await fetchRegistryVersion('https://registry.test', 'fixture-pkg', '1.0.0', async (_u, init) => {
      seen.push(init?.signal);
      return res(200, record('https://registry.test/x.tgz'));
    });
    await downloadVerified({ tarball: 'https://registry.test/x.tgz', integrity: 'sha512-x' }, async (_u, init) => {
      seen.push(init?.signal);
      return res(200, new ArrayBuffer(4));
    }).catch(() => undefined);
    assert.equal(seen.length, 2);
    for (const s of seen) assert.ok(s instanceof AbortSignal);
  });
  it('does not read a tarball that announces more than the limit', async () => {
    let read = false;
    const big = { ...res(200, new ArrayBuffer(4), { 'content-length': String(17 * 1024 * 1024) }), arrayBuffer: async () => ((read = true), new ArrayBuffer(4)) };
    await assert.rejects(downloadVerified({ tarball: 'https://registry.test/x.tgz', integrity: 'sha512-x' }, async () => big), /announces 17825792 bytes/);
    assert.equal(read, false);
  });
  it('refuses a tarball over the limit that announced nothing', async () => {
    await assert.rejects(downloadVerified({ tarball: 'https://registry.test/x.tgz', integrity: 'sha512-x' }, async () => res(200, new ArrayBuffer(16 * 1024 * 1024 + 1))), /more than the limit/);
  });
  it('does not read a version record that announces more than the limit', async () => {
    let read = false;
    const big = { ...res(200, '{}', { 'content-length': String(5 * 1024 * 1024) }), text: async () => ((read = true), '{}') };
    await assert.rejects(fetchRegistryVersion('https://registry.test', 'fixture-pkg', '1.0.0', async () => big), /announces 5242880 bytes/);
    assert.equal(read, false);
  });
});

describe('D2: a <base href> and the same relative link, with no base URL given (0.2.47)', () => {
  const withBase = '<head><base href="https://other.example/"></head><main><p>Hello <a href="/x">Link text</a></p></main>';
  const without = '<main><p>Hello <a href="/x">Link text</a></p></main>';
  const md = 'Hello [Link text](/x)\n';

  it('is LINK_UNVERIFIED, and fails a strict run', () => {
    const r = run(fileSource(withBase), fileSource(md), { strict: true, mode: 'offline' });
    const f = r.findings.filter((x) => x.code === 'LINK_UNVERIFIED');
    assert.equal(f.length, 1);
    assert.equal(f[0]!.severity, 'warning');
    assert.match(f[0]!.message, /declares a <base href>/);
    assert.equal(r.summary.result, 'fail');
    assert.equal(r.summary.exitCode, 1);
  });
  it('is a warning only without --strict', () => {
    const r = run(fileSource(withBase), fileSource(md), offline);
    assert.equal(r.summary.exitCode, 0);
    assert.equal(r.summary.warnings, 1);
  });
  it('is LINK_UNVERIFIED also for a relative link in a longer page that agrees on every other point', () => {
    const r = run(fileSource('<head><base href="https://other.example/dir/"></head><main><h1>T</h1><p><a href="page">Link text</a> here</p></main>'), fileSource('# T\n\n[Link text](page) here\n'), offline);
    assert.deepEqual(r.findings.map((x) => x.code), ['LINK_UNVERIFIED']);
  });
  it('gives no finding without a <base href> (control)', () => {
    const r = run(fileSource(without), fileSource(md), { strict: true, mode: 'offline' });
    assert.deepEqual(r.findings, []);
  });
  it('gives no finding for an absolute link under a <base href> (control)', () => {
    const r = run(fileSource(withBase.replace('/x', 'https://a.example/x')), fileSource('Hello [Link text](https://a.example/x)\n'), { strict: true, mode: 'offline' });
    assert.deepEqual(r.findings, []);
  });
  it('is still a changed target when a base URL is given for both sides (control)', () => {
    const r = run(fileSource(withBase, 'https://example.com/'), fileSource(md, 'https://example.com/'), offline);
    assert.deepEqual(r.findings.map((x) => x.code), ['LINK_TARGET_CHANGED']);
  });
});
