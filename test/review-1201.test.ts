// Regression tests for release 0.2.45 (the fixes of the 2026-12-01 repository review): a link resolved against a base
// that hides user information is shown as written, an unquoted attribute that ends in a slash and a nested
// self-closing svg do not break the inline HTML reading, an empty front matter fence closed by "...", a meta or header
// charset that names UCS-2, explicit undefined limits, argument errors found by the raw scan, a sign in front of a
// currency symbol and the local name blocks of the address policy.
// A test whose name ends in "(control)" pins behaviour that must not change; the others fail on 0.2.44.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { resolveLimits } from '../src/align.js';
import { fetchUrl, type FetchOptions } from '../src/fetch.js';
import { extractMarkdown } from '../src/markdown.js';
import { extractNumbers } from '../src/normalize.js';
import { assertPublicHost } from '../src/netguard.js';
import { CLI } from './helpers.js';

const BS = String.fromCharCode(92);

interface CliRun {
  status: number | null;
  out: string;
  err: string;
  report: { mode: string; summary: { result: string; error?: string; exitCode: number }; findings: Array<{ code: string; severity: string; before?: string; after?: string }> } | null;
}

/** Runs the real CLI on two local files; the report is parsed when stdout holds JSON. */
function compareFiles(html: string, md: string, extra: string[] = []): CliRun {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-1201-'));
  try {
    const h = path.join(dir, 'a.html');
    const m = path.join(dir, 'a.md');
    fs.writeFileSync(h, html);
    fs.writeFileSync(m, md);
    const r = spawnSync(process.execPath, [CLI, '--html-file', h, '--markdown-file', m, '--format', 'json', ...extra], { encoding: 'utf8' });
    let report: CliRun['report'] = null;
    try {
      report = JSON.parse(r.stdout);
    } catch {
      report = null;
    }
    return { status: r.status, out: r.stdout, err: r.stderr, report };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const codes = (r: CliRun) => (r.report?.findings ?? []).map((f) => f.code);

describe('K1: a link resolved against a base that hides user information is shown as written (R2.1)', () => {
  const base = `https://CORP${BS}erik:TestSecret99@host.example/dir/`;
  it('https:subpage against such a base does not put the password into the JSON report', () => {
    const r = compareFiles('<main><p>Intro</p><p><a href="https:subpage">go</a></p></main>', 'Intro\n\n[go](https://host.example/dir/subpage)\n', ['--base-url', base]);
    assert.ok(r.report !== null, r.out + r.err);
    assert.doesNotMatch(r.out + r.err, /TestSecret99/);
  });
  it('a plain relative link keeps being shown as written (control)', () => {
    const r = compareFiles('<main><p>Intro</p><p><a href="subpage">go</a></p></main>', 'Intro\n\n[go](https://host.example/dir/other)\n', ['--base-url', base]);
    assert.ok(r.report !== null, r.out + r.err);
    assert.doesNotMatch(r.out + r.err, /TestSecret99/);
    const f = r.report!.findings.find((x) => x.code === 'LINK_TARGET_CHANGED');
    assert.ok(f, r.out);
    assert.equal(f.before, 'subpage');
  });
});

describe('K2: an unquoted attribute that ends in a slash and a nested self-closing svg (R14.2)', () => {
  const html = '<main><p>Text</p></main>';
  it('an svg with an unquoted attribute value that ends in "/" is not self-closing', () => {
    const r = compareFiles(html, 'Text <svg data-url=https://example.com/>HIDDEN</svg>\n');
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(codes(r), []);
  });
  it('a self-closing svg inside an svg does not take the closing tag of the outer one', () => {
    const r = compareFiles(html, 'Text <svg><svg/>hidden</svg>\n');
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(codes(r), []);
  });
  it('a quoted attribute and a plain svg pass as before (control)', () => {
    assert.equal(compareFiles(html, 'Text <svg data-url="https://example.com/">HIDDEN</svg>\n').status, 0);
    assert.equal(compareFiles(html, 'Text <svg>hidden</svg>\n').status, 0);
    assert.equal(compareFiles(html, 'Text <svg/>\n').status, 0);
  });
  it('text after a self-closing svg stays visible (control)', () => {
    const r = compareFiles(html, 'Text <svg/> more\n');
    assert.equal(r.status, 1, r.out);
  });
  it('an unquoted attribute value that holds slashes belongs to the tag, so a raw anchor is a link', () => {
    const e = extractMarkdown('See <a href=/docs/page>the docs</a> now.\n');
    assert.deepEqual(e.blocks.map((b) => b.text), ['See the docs now.']);
    assert.deepEqual(e.blocks[0]!.links.map((l) => l.rawHref), ['/docs/page']);
  });
  it('code, an escaped tag and text that holds the private-use character itself keep every slash (control)', () => {
    const shield = String.fromCharCode(0xe000);
    assert.deepEqual(extractMarkdown('Use `<a href=x/y>` here.\n').blocks.map((b) => b.text), ['Use <a href=x/y> here.']);
    assert.deepEqual(extractMarkdown('```\n<a href=x/y>\n```\n').blocks.map((b) => b.code ?? b.text), ['<a href=x/y>']);
    assert.deepEqual(extractMarkdown('Say ' + String.fromCharCode(92) + '<a href=x/y>t now.\n').blocks.map((b) => b.text), ['Say <a href=x/y>t now.']);
    const odd = extractMarkdown(`Mark ${shield} <svg data-url=https://example.com/>HIDDEN</svg>\n`);
    assert.ok(odd.blocks[0]!.text.startsWith(`Mark ${shield}`), odd.blocks[0]!.text);
  });
  it('a quoted value, an invalid tag and a hostile run of tag starts are left alone and stay fast (control)', () => {
    assert.deepEqual(extractMarkdown('A <a href="/x/y">t</a> b\n').blocks[0]!.links.map((l) => l.rawHref), ['/x/y']);
    assert.deepEqual(extractMarkdown('A <a href=x/y t</a> b\n').blocks.map((b) => b.text), ['A <a href=x/y t b']);
    const started = Date.now();
    extractMarkdown('<a b="'.repeat(40000));
    extractMarkdown('<a b=c/d '.repeat(40000) + '>');
    assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
  });
});

describe('K3: a front matter fence closed by "..." with nothing in it (R14.3)', () => {
  const html = '<main><p>Body</p></main>';
  it('---, ... and a body is stripped as an empty front matter', () => {
    const r = compareFiles(html, '---\n...\n\nBody\n', ['--front-matter', 'strip']);
    assert.equal(r.status, 0, r.out);
    assert.ok(!codes(r).includes('BLOCK_ADDED'), r.out);
  });
  it('the extractor removes the fence and reports it as stripped', () => {
    const e = extractMarkdown('---\n...\n\nBody\n', { frontMatter: 'strip' });
    assert.deepEqual(e.blocks.map((b) => b.text), ['Body']);
    assert.ok(e.issues.some((i) => i.code === 'MARKDOWN_FRONT_MATTER_STRIPPED'));
  });
  it('an empty --- fence pair still passes with nothing stripped (control)', () => {
    const r = compareFiles(html, '---\n---\n\nBody\n', ['--front-matter', 'strip']);
    assert.equal(r.status, 0, r.out);
    const e = extractMarkdown('---\n---\n\nBody\n', { frontMatter: 'strip' });
    assert.deepEqual(e.blocks.map((b) => b.text), ['Body']);
    assert.ok(!e.issues.some((i) => i.code === 'MARKDOWN_FRONT_MATTER_STRIPPED'));
  });
  it('a fence with content and a "..." line later in the document is not widened (control)', () => {
    const e = extractMarkdown('---\na: 1\n---\n\nBody\n\n...\n', { frontMatter: 'strip' });
    assert.deepEqual(e.blocks.map((b) => b.text), ['Body', '...']);
  });
  it('without strip nothing is removed (control)', () => {
    const e = extractMarkdown('---\n...\n\nBody\n');
    assert.deepEqual(e.blocks.map((b) => b.text), ['...', 'Body']);
  });
});

describe('K6: the charset readings of 21.3', () => {
  const routes = new Map<string, { type?: string; body: Buffer }>();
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
  const E_ACUTE = String.fromCharCode(0xe9);
  const get = async (name: string, type: string | undefined, body: Buffer) => {
    routes.set(`/${name}`, type === undefined ? { body } : { type, body });
    return (await fetchUrl(`http://parity.test:${port}/${name}`, options)).body;
  };
  const utf8 = (head: string) => Buffer.from(`${head}<p>Caf${E_ACUTE}.</p>`, 'utf8');
  const latin1 = (head: string) => Buffer.concat([Buffer.from(`${head}<p>Caf`, 'latin1'), Buffer.from([0xe9]), Buffer.from('.</p>', 'latin1')]);

  before(async () => {
    server = http.createServer((req, res) => {
      const r = routes.get(req.url ?? '');
      if (!r) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, r.type ? { 'Content-Type': r.type } : {});
      res.end(r.body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('a meta charset of ucs-2 or unicode on a page that reads as ASCII is read as UTF-8, like utf-16', async () => {
    for (const label of ['ucs-2', 'unicode', 'iso-10646-ucs-2', 'utf-16', 'utf-16le']) {
      const body = await get(`meta-${label}`, 'text/html', utf8(`<meta charset="${label}">`));
      assert.ok(body.includes(`Caf${E_ACUTE}.`), `${label}: ${body}`);
    }
  });
  it('x-charset in the Content-Type header is not the charset parameter', async () => {
    const body = await get('x-charset', 'text/html; x-charset=windows-1252', latin1(''));
    assert.ok(!body.includes(`Caf${E_ACUTE}.`), body);
  });
  it('a charset parameter is read in any position, quoted or not (control)', async () => {
    assert.ok((await get('hdr-plain', 'text/html; charset=windows-1252', latin1(''))).includes(`Caf${E_ACUTE}.`));
    assert.ok((await get('hdr-nospace', 'text/html;charset=windows-1252', latin1(''))).includes(`Caf${E_ACUTE}.`));
    assert.ok((await get('hdr-quoted', 'text/html; charset="windows-1252"', latin1(''))).includes(`Caf${E_ACUTE}.`));
    assert.ok((await get('hdr-second', 'text/html; q=1; charset=windows-1252', latin1(''))).includes(`Caf${E_ACUTE}.`));
  });
  it('a meta charset of windows-1252 is still honoured (control)', async () => {
    assert.ok((await get('meta-1252', 'text/html', latin1('<meta charset="windows-1252">'))).includes(`Caf${E_ACUTE}.`));
  });
});

describe('K7: explicit undefined limits take the defaults (R22.1)', () => {
  it('resolveLimits with an undefined member returns the defaults for it', () => {
    const defaults = resolveLimits(undefined);
    assert.deepEqual(resolveLimits({ maxAlignmentPairs: undefined }), defaults);
    assert.deepEqual(resolveLimits({ maxAlignmentPairs: undefined, maxSimilarityWork: 5 }), { ...defaults, maxSimilarityWork: 5 });
  });
  it('a bad value is still refused (control)', () => {
    assert.throws(() => resolveLimits({ maxAlignmentPairs: 0 }), TypeError);
    assert.throws(() => resolveLimits({ maxAlignmentPairs: Number.NaN }), TypeError);
    assert.throws(() => resolveLimits({ maxAlignmentPairs: 'x' as unknown as number }), TypeError);
  });
});

describe('K8: the raw argument scan skips the value of an option (R22.2)', () => {
  const cli = (args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
    let report: CliRun['report'] = null;
    try {
      report = JSON.parse(r.stdout);
    } catch {
      report = null;
    }
    return { status: r.status, out: r.stdout, err: r.stderr, report };
  };
  it('--format json --selector --format gives a JSON error report', () => {
    const r = cli(['--format', 'json', '--selector', '--format']);
    assert.equal(r.status, 2, r.err);
    assert.ok(r.report !== null, `stdout: ${r.out} stderr: ${r.err}`);
    assert.equal(r.report!.summary.result, 'error');
  });
  it('--selector --url --format json is an offline error report, as no --url was given', () => {
    const r = cli(['--selector', '--url', '--format', 'json']);
    assert.equal(r.status, 2, r.err);
    assert.ok(r.report !== null, `stdout: ${r.out} stderr: ${r.err}`);
    assert.equal(r.report!.mode, 'offline');
  });
  it('a real --url keeps the URL mode of an argument error (control)', () => {
    const r = cli(['--url', 'https://example.com/', '--bogus', '--format', 'json']);
    assert.equal(r.status, 2, r.err);
    assert.ok(r.report !== null, r.out);
    assert.equal(r.report!.mode, 'url');
  });
  it('--format=json and a later --format text still follow the last occurrence (control)', () => {
    const r = cli(['--format=json', '--bogus']);
    assert.ok(r.report !== null, r.out);
    const t = cli(['--format', 'json', '--format', 'text', '--bogus']);
    assert.equal(t.report, null);
  });
});

describe('P2: a sign in front of a currency symbol is part of the number (R4.1)', () => {
  it('extractNumbers keeps the sign in front of a currency symbol', () => {
    assert.deepEqual(extractNumbers('Balance: -€120.'), ['-€120']);
    assert.deepEqual(extractNumbers('Fee -$50 or −$50 or +$5'), ['-$50', '-$50', '+$5']);
    assert.deepEqual(extractNumbers('Owed -£7,50'), ['-£7,50']);
  });
  it('the old readings stay (control)', () => {
    assert.deepEqual(extractNumbers('€120 and $50'), ['€120', '$50']);
    assert.deepEqual(extractNumbers('-120 EUR'), ['-120']);
    assert.deepEqual(extractNumbers('2026-09-10'), ['2026-09-10']);
    assert.deepEqual(extractNumbers('Costs €5-€10 today'), ['€5', '€10']);
    assert.deepEqual(extractNumbers('well-€5'), ['€5']);
  });
  for (const [h, m] of [['-€120', '€120'], ['-$50', '$50'], ['−$50', '$50']] as const) {
    it(`${JSON.stringify(h)} against ${JSON.stringify(m)} is a NUMBER_CHANGED error`, () => {
      const r = compareFiles(`<main><p>Balance: ${h}.</p></main>`, `Balance: ${m}.\n`);
      assert.equal(r.status, 1, r.out);
      assert.ok(codes(r).includes('NUMBER_CHANGED'), r.out);
      const f = r.report!.findings.find((x) => x.code === 'NUMBER_CHANGED')!;
      assert.equal(f.severity, 'error');
    });
  }
  it('-120 EUR against 120 EUR and €120 against €130 are errors as before (control)', () => {
    assert.equal(compareFiles('<main><p>Balance: -120 EUR.</p></main>', 'Balance: 120 EUR.\n').status, 1);
    assert.equal(compareFiles('<main><p>Balance: €120.</p></main>', 'Balance: €130.\n').status, 1);
  });
  it('the same signed amount on both sides passes (control)', () => {
    assert.equal(compareFiles('<main><p>Balance: -€120.</p></main>', 'Balance: -€120.\n').status, 0);
  });
  it('a minus sign in front of a letter stays a warning only (R4.2, control)', () => {
    const r = compareFiles('<main><p>f(x) = −x</p></main>', 'f(x) = x\n');
    assert.equal(r.status, 0, r.out);
  });
});

describe('P3: the local name blocks of the address policy (R5.3)', () => {
  const blocked = (h: string) => {
    try {
      assertPublicHost(h);
      return false;
    } catch {
      return true;
    }
  };
  it('home.arpa, a trailing-dot localhost, .lan, .corp and the rest of the eleven are blocked', () => {
    for (const h of ['home.arpa', 'localhost..', 'foo.localhost..', 'router.lan', 'a.corp', 'x.localdomain', 'x.home', 'a.test', 'a.invalid', 'a.onion', 'x.arpa', 'LOCALHOST.', 'foo.Home.ARPA.']) {
      assert.equal(blocked(h), true, h);
    }
  });
  it('the names that were blocked stay blocked (control)', () => {
    for (const h of ['foo.home.arpa', 'a.local', 'a.internal', 'localhost', 'foo.localhost', '[::1]', '127.0.0.1', '']) {
      assert.equal(blocked(h), true, h);
    }
  });
  it('public names stay allowed (control)', () => {
    for (const h of ['example.com', 'www.example.org', 'a.b.example.co.uk', 'localhostx.com', 'lan.example.com', 'corp.example.com', 'test.example.com', '8.8.8.8']) {
      assert.equal(blocked(h), false, h);
    }
  });
});
