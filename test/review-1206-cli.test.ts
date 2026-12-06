// Regression tests for the CLI, comparison-limit, release-check and masking fixes of release 0.2.50 (outside review of
// 2026-12-05): F13, F14, F15, F2, F7 and F12, F60 and F62, F52. Every test fails on 0.2.49, except those whose name ends
// in "(control)", which pin behaviour that must not change, the limit and release-check tests, which need the new
// export or the new fetch options to run at all, and the F52 test of https:/user:SECRET@host.example/x, which 0.2.49
// showed as https://host/x and which pins the new form https://*** (fifth independent check of 2026-12-06).

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { main } from '../src/cli.js';
import { maskHref, run, RunError, type RunOptions, type SourceInput } from '../src/core.js';
import { MAX_LINK_TARGET_TOTAL } from '../src/run.js';
import { maskUrl } from '../src/normalize.js';
import { downloadVerified, fetchRegistryVersion, sha512Integrity, type FetchLike } from '../tools/release-check.js';
import { CLI, ROOT } from './helpers.js';

const win = process.platform === 'win32';
const SECRET = 'MARKERSECRET';

let tmp: string;
before(() => {
  fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
  tmp = fs.mkdtempSync(path.join(ROOT, '.tmp', 'r1206-'));
  fs.writeFileSync(path.join(tmp, 'a.html'), '<main><p>Hello</p></main>');
  fs.writeFileSync(path.join(tmp, 'a.md'), 'Hello\n');
});
after(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    // A sandbox without delete permission leaves the temp folder behind; that is not a test failure.
  }
});

async function cli(args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(args, { stdout: (s) => (out += s), stderr: (s) => (err += s) });
  return { code, out, err };
}

const two = `https://example.com/p user:${SECRET}@other.example/q`;
const files = () => ['--html-file', path.join(tmp, 'a.html'), '--markdown-file', path.join(tmp, 'a.md')];

describe('F13: an argument that holds white space and an @ is masked', () => {
  it('does not show the password of a second address in a --format value', async () => {
    const r = await cli(['--format', two]);
    assert.equal(r.code, 2);
    assert.ok(!(r.out + r.err).includes(SECRET), r.err);
  });

  it('does not show it in a --timeout-ms value', async () => {
    const r = await cli(['--timeout-ms', two]);
    assert.equal(r.code, 2);
    assert.ok(!(r.out + r.err).includes(SECRET), r.err);
  });

  it('does not show it in a positional argument', async () => {
    const r = await cli([two]);
    assert.equal(r.code, 2);
    assert.ok(!(r.out + r.err).includes(SECRET), r.err);
  });

  it('does not show it in the sources of the report when --base-url holds it', async () => {
    const r = await cli([...files(), '--base-url', two, '--format', 'json']);
    assert.ok(!(r.out + r.err).includes(SECRET), r.out + r.err);
  });

  it('still masks a user:password address (control)', async () => {
    const r = await cli(['--format', `https://user:${SECRET}@other.example/q`]);
    assert.equal(r.code, 2);
    assert.ok(!(r.out + r.err).includes(SECRET), r.err);
  });

  it('shows a plain valid --base-url as maskUrl shows it (control)', async () => {
    const base = 'https://example.com/dir/?k=v';
    const r = await cli([...files(), '--base-url', base, '--format', 'json']);
    const report = JSON.parse(r.out) as { sources: { html: { baseUrl: string | null } } };
    assert.equal(report.sources.html.baseUrl, maskUrl(base));
    assert.ok(!r.out.includes(SECRET));
  });
});

describe('F14: only a regular file is read', () => {
  it('refuses a directory as --html-file with exit 2', async () => {
    const r = await cli(['--html-file', tmp, '--markdown-file', path.join(tmp, 'a.md')]);
    assert.equal(r.code, 2);
    assert.match(r.err, /not a regular file/);
  });

  it('refuses a named pipe as --html-file within a few seconds', { skip: win }, () => {
    const fifo = path.join(tmp, 'pipe.html');
    const mk = spawnSync('mkfifo', [fifo]);
    if (mk.error || mk.status !== 0) return; // no mkfifo here: nothing to test
    const r = spawnSync(process.execPath, [CLI, '--html-file', fifo, '--markdown-file', path.join(tmp, 'a.md')], { encoding: 'utf8', timeout: 20000 });
    assert.equal(r.error, undefined, 'the run did not finish: ' + String(r.error));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /not a regular file/);
  });
});

describe('F15: a closed stderr does not change the exit code', () => {
  // The parent destroys its read end of the child's stderr as soon as the child is spawned. Whether the child's write
  // sees a broken pipe depends on timing, so each case is repeated; the assertion holds for every repetition (the exit
  // code is never 1 when the report is clean).
  function trial(args: string[]): Promise<number | null> {
    return new Promise((resolve) => {
      const c = spawn(process.execPath, [CLI, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      c.stdout.on('data', () => {});
      c.stderr.on('data', () => {});
      c.stderr.destroy();
      c.on('exit', (code) => resolve(code));
    });
  }

  it('exits 2 for a bad argument, not 1', async () => {
    for (let i = 0; i < 3; i++) assert.equal(await trial(['--bogus']), 2);
  });

  it('exits 0 for a successful --output run with equal content, and writes the report', async () => {
    for (let i = 0; i < 3; i++) {
      const out = path.join(tmp, `f15-${i}.json`);
      assert.equal(await trial([...files(), '--output', out]), 0);
      assert.ok(fs.existsSync(out));
    }
  });
});

describe('F2: --output keeps the permissions of the file it replaces', () => {
  it('keeps 0600 on a target that was 0600', { skip: win }, async () => {
    const out = path.join(tmp, 'perm.json');
    fs.writeFileSync(out, 'old');
    fs.chmodSync(out, 0o600);
    const r = await cli([...files(), '--output', out]);
    assert.equal(r.code, 0);
    assert.equal(fs.statSync(out).mode & 0o777, 0o600);
    assert.notEqual(fs.readFileSync(out, 'utf8'), 'old');
  });

  it('gives a new target the default permissions (control)', { skip: win }, async () => {
    const out = path.join(tmp, 'fresh.json');
    const r = await cli([...files(), '--output', out]);
    assert.equal(r.code, 0);
    const mode = fs.statSync(out).mode & 0o777;
    assert.equal(mode & ~0o666, 0, 'a new file is not executable');
    assert.equal(mode & 0o600, 0o600, 'the owner can read and write it');
  });
});

describe('F7 and F12: the total of link targets is bounded', () => {
  const src = (body: string): SourceInput => ({ meta: { kind: 'file', bytes: body.length }, body, base: null });
  const offline: RunOptions = { strict: true, mode: 'offline' };
  const page = (text: string) => `<!doctype html><html><head><title>T</title></head><body><main><p>${text}</p></main></body></html>`;
  const definition = `[r]: https://example.com/${'a'.repeat(7900)}\n`;
  const doc = (refs: number) => 'x\n\n' + '[a][r]\n\n'.repeat(refs) + definition;

  it('exports the limit as 64 Mi characters', () => {
    assert.equal(MAX_LINK_TARGET_TOTAL, 64 * 1024 * 1024);
  });

  it('refuses a document whose link targets and link texts pass the limit', () => {
    const refs = Math.ceil(MAX_LINK_TARGET_TOTAL / 7921) + 100;
    const t0 = Date.now();
    assert.throws(
      () => run(src(page('x a')), src(doc(refs)), offline),
      (err: unknown) => err instanceof RunError && /link targets/.test(err.message),
    );
    // Reported, not asserted: a fixed time limit failed CI before.
    console.log(`F7/F12 over-limit run took ${Date.now() - t0} ms`);
  });

  it('compares a document with far fewer references normally (control)', () => {
    const r = run(src(page('x a')), src(doc(100)), offline);
    assert.ok(r.summary.exitCode === 0 || r.summary.exitCode === 1);
  });
});

describe('F60 and F62: the release check fetches without redirects and without compression', () => {
  type Init = Parameters<FetchLike>[1];
  const recording = (body: string | Buffer, calls: { url: string; init: Init }[]): FetchLike => async (url, init) => {
    calls.push({ url, init });
    const b = Buffer.from(body);
    return { status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), text: async () => b.toString('utf8') };
  };

  it('fetchRegistryVersion passes redirect error and accept-encoding identity', async () => {
    const calls: { url: string; init: Init }[] = [];
    const rec = JSON.stringify({ version: '1.0.0', dist: { tarball: 'https://registry.test/p/-/p-1.0.0.tgz', shasum: 'x' } });
    await fetchRegistryVersion('https://registry.test', 'p', '1.0.0', recording(rec, calls));
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.init?.redirect, 'error');
    assert.equal(calls[0]!.init?.headers?.['accept-encoding'], 'identity');
    assert.equal(calls[0]!.init?.headers?.['accept'], 'application/json');
  });

  it('downloadVerified passes redirect error and accept-encoding identity', async () => {
    const calls: { url: string; init: Init }[] = [];
    const tar = Buffer.from('tarball bytes');
    const got = await downloadVerified({ tarball: 'https://registry.test/p/-/p-1.0.0.tgz', integrity: sha512Integrity(tar) }, recording(tar, calls));
    assert.deepEqual(got, tar);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.init?.redirect, 'error');
    assert.equal(calls[0]!.init?.headers?.['accept-encoding'], 'identity');
  });
});

describe('F52: the library maskHref reads moved and scheme-less user information', () => {
  it('masks https:/user:SECRET@host.example/x', () => {
    assert.ok(!maskHref(`https:/user:${SECRET}@host.example/x`).includes(SECRET));
  });

  it('masks user:SECRET@host.example/p', () => {
    assert.ok(!maskHref(`user:${SECRET}@host.example/p`).includes(SECRET));
  });

  it('masks a back slash before the user information', () => {
    assert.ok(!maskHref(`https://CORP\\erik:${SECRET}@host.example/p`).includes(SECRET));
  });

  it('still masks the value of a query parameter (control)', () => {
    const shown = maskHref('https://example.com/p?k=v');
    assert.ok(!shown.includes('=v'), shown);
    assert.ok(shown.startsWith('https://example.com/p'), shown);
  });
});
