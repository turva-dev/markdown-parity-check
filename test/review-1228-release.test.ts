// Release chain findings of the outside review of 2026-12-26. The registry is a stand-in; the attestation has the
// shape registry.npmjs.org served for 0.3.0. The workflow cannot run here, so its tests read the properties from it.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import * as release from '../tools/release-check.js';
import { ROOT } from './helpers.js';

const COMMIT = 'f'.repeat(40);
const REPOSITORY = 'https://github.com/turva-dev/fixture';
const ATTESTATIONS = 'https://registry.test/-/npm/v1/attestations/fixture-pkg@1.0.0';

/** A gzipped ustar archive of one file; sizeField replaces the real size. */
function tarball(sizeField?: string): Buffer {
  const content = Buffer.from('{}\n');
  const header = Buffer.alloc(512);
  header.write('package/package.json', 0);
  header.write('0000644\0', 100);
  header.write(sizeField ?? `${content.length.toString(8).padStart(11, '0')}\0`, 124);
  header[156] = 0x30;
  const body = Buffer.alloc(512);
  content.copy(body);
  return zlib.gzipSync(Buffer.concat([header, body, Buffer.alloc(1024)]));
}
const PACKED = tarball();

let tmp: string;
before(() => {
  fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
  tmp = fs.mkdtempSync(path.join(ROOT, '.tmp', 'review-1228-'));
  fs.writeFileSync(path.join(tmp, 'packed.tgz'), PACKED);
});
after(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    // A sandbox without delete permission leaves the temp folder behind.
  }
});

interface Attested {
  commit?: string;
  repository?: string;
  workflow?: string;
  subject?: Buffer;
}

function attestation(a: Attested = {}): string {
  const statement = {
    _type: 'https://in-toto.io/Statement/v1',
    subject: [{ name: 'pkg:npm/fixture-pkg@1.0.0', digest: { sha512: crypto.createHash('sha512').update(a.subject ?? PACKED).digest('hex') } }],
    predicateType: 'https://slsa.dev/provenance/v1',
    predicate: {
      buildDefinition: {
        externalParameters: { workflow: { ref: 'refs/heads/main', repository: a.repository ?? REPOSITORY, path: a.workflow ?? '.github/workflows/release.yml' } },
        resolvedDependencies: [{ uri: `git+${REPOSITORY}@refs/heads/main`, digest: { gitCommit: a.commit ?? COMMIT } }],
      },
    },
  };
  const entry = (predicateType: string, payload: unknown) => ({ predicateType, bundle: { dsseEnvelope: { payload: Buffer.from(JSON.stringify(payload)).toString('base64') } } });
  return JSON.stringify({ attestations: [entry('https://github.com/npm/attestation/tree/main/specs/publish/v0.1', {}), entry('https://slsa.dev/provenance/v1', statement)] });
}

/** A registry that shows the attestation from the request number `from` of the version record on. */
function registry(a: Attested = {}, from = 1): release.FetchLike {
  let records = 0;
  return async (url) => {
    const make = (status: number, data: string | Buffer) => {
      const b = Buffer.from(data);
      return { status, text: async () => b.toString('utf8'), arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer };
    };
    if (url.endsWith('/fixture-pkg/1.0.0')) {
      records++;
      const dist = { tarball: 'https://registry.test/p.tgz', integrity: release.sha512Integrity(PACKED), ...(records >= from ? { attestations: { url: ATTESTATIONS } } : {}) };
      return make(200, JSON.stringify({ version: '1.0.0', dist }));
    }
    if (url === ATTESTATIONS) return make(200, attestation(a));
    return make(200, PACKED);
  };
}

const run = (fetchFn: release.FetchLike, extra: string[] = []) =>
  release.main(['--tarball', path.join(tmp, 'packed.tgz'), '--name', 'fixture-pkg', '--version', '1.0.0', '--registry', 'https://registry.test', ...extra], fetchFn, async () => {});
const EXPECT = ['--commit', COMMIT, '--repository', REPOSITORY];
const WAIT = ['--wait-for-publish', '--attempts', '4', '--interval-ms', '1'];

describe('a version found on the registry needs a provenance attestation of this commit', () => {
  it('passes when the attestation names the tarball, the commit, the repository and the workflow (control)', async () => {
    assert.equal(await run(registry(), EXPECT), 0);
  });
  it('waits for an attestation that appears after the version, and fails when none appears', async () => {
    assert.equal(await run(registry({}, 3), [...EXPECT, ...WAIT]), 0);
    assert.equal(await run(registry({}, 99), [...EXPECT, ...WAIT]), 1);
    assert.equal(await run(registry({}, 99), EXPECT), 1);
  });
  it('fails on another commit, repository, workflow or tarball', async () => {
    for (const wrong of [{ commit: 'a'.repeat(40) }, { repository: 'https://github.com/someone/fork' }, { workflow: '.github/workflows/other.yml' }, { subject: Buffer.from('another') }]) {
      assert.equal(await run(registry(wrong), [...EXPECT, ...WAIT]), 1, JSON.stringify(wrong));
    }
  });
  it('an empty or half expectation is an error, not a check switched off', async () => {
    assert.equal(await run(registry(), ['--commit', '', '--repository', REPOSITORY]), 1);
    assert.equal(await run(registry(), ['--commit', COMMIT]), 1);
  });
});

describe('the tar reader and the downloads are bounded before the bytes are in memory', () => {
  it('a negative tar size is refused instead of walking backwards until the heap is full', () => {
    const file = path.join(tmp, 'negative.tgz');
    fs.writeFileSync(file, tarball('-0000001000\0'));
    const module_ = pathToFileURL(path.join(ROOT, 'dist', 'tools', 'release-check.js')).href;
    const code = `import fs from 'node:fs'; import { readTarball } from ${JSON.stringify(module_)}; try { readTarball(fs.readFileSync(process.argv[1])); } catch (e) { console.log(e.name); }`;
    const r = spawnSync(process.execPath, ['--max-old-space-size=128', '--input-type=module', '-e', code, file], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(r.status, 0, r.stderr.slice(-300));
    assert.equal(r.stdout.trim(), 'ReleaseCheckError');
  });
  it('an entry that ends past the archive is refused', () => {
    assert.throws(() => release.readTarball(tarball('77777777\0')), release.ReleaseCheckError);
  });
  it('a body without a length is left after the cap, and another Content-Encoding is refused', async () => {
    let pulled = 0;
    const endless: release.FetchLike = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (pulled >= 64) return controller.close();
            pulled++;
            controller.enqueue(new Uint8Array(1024 * 1024));
          },
        }),
      ) as unknown as Awaited<ReturnType<release.FetchLike>>;
    await assert.rejects(release.fetchRegistryVersion('https://registry.test', 'pkg', '1.0.0', endless), release.ReleaseCheckError);
    assert.ok(pulled <= 8, `record: ${pulled} MiB read for a 4 MiB cap`);
    pulled = 0;
    await assert.rejects(release.downloadVerified({ tarball: 'https://registry.test/p.tgz', integrity: 'sha512-x' }, endless), release.ReleaseCheckError);
    assert.ok(pulled <= 20, `tarball: ${pulled} MiB read for a 16 MiB cap`);
    const zipped: release.FetchLike = async () =>
      new Response('{"dist":{"tarball":"https://registry.test/p.tgz"}}', { headers: { 'content-encoding': 'gzip' } }) as unknown as Awaited<ReturnType<release.FetchLike>>;
    await assert.rejects(release.fetchRegistryVersion('https://registry.test', 'pkg', '1.0.0', zipped), /Content-Encoding/);
  });
});

describe('the release check runs from the source file with no build and no install', () => {
  it('node runs tools/release-check.ts', { skip: !(process.features as { typescript?: unknown }).typescript }, () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'release-check.ts'), '--tarball', path.join(tmp, 'packed.tgz'), '--pack-only'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /No sync conflict copy/);
  });
});

const YML = fs
  .readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8')
  .split('\n')
  .filter((l) => !l.trimStart().startsWith('#'))
  .join('\n');
const JOBS: string[] = YML.slice(YML.indexOf('\njobs:\n') + 7).split(/\n(?= {2}[a-z-]+:\n)/);
const jobsWith = (re: RegExp) => JOBS.filter((j) => re.test(j));

describe('release.yml', () => {
  it('the job with id-token: write runs no code from the repository or the build artifact', () => {
    const [publish, ...more] = jobsWith(/id-token: write/);
    assert.ok(publish && more.length === 0);
    assert.doesNotMatch(publish, /actions\/checkout|\bnode\s+[^\n-]*\.[cm]?[jt]s\b|\bnpm (ci|install|run|test|exec)\b|\bnpx\b|\b(bash|sh|source)\s+\S*release-pack/);
    assert.match(publish, /npm publish [^\n]*--ignore-scripts/);
  });
  it('the tarball and the notes are hashed in a job that runs no tests, and the later jobs check both', () => {
    const [build] = jobsWith(/npm pack [^\n]*release-pack/);
    assert.ok(build);
    assert.doesNotMatch(build, /npm (run )?test\b|node --test/);
    const notes = build.indexOf('sha256sum release-pack/notes.md');
    assert.ok(notes > 0 && notes < build.indexOf('npm ci'), 'the notes are hashed before a dependency is installed');
    assert.match(build, /npm ci --ignore-scripts/);
    const [releaseJob] = jobsWith(/gh release create/);
    assert.match(releaseJob!, /needs\.build\.outputs\.sha256/);
    assert.match(releaseJob!, /needs\.build\.outputs\.notes_sha256/);
  });
  it('the tests gate the publication', () => {
    const [tests] = jobsWith(/\bnpm test\b/);
    const name = /^ {2}([a-z-]+):/.exec(tests!)![1]!;
    const [publish] = jobsWith(/id-token: write/);
    assert.match(publish!, new RegExp(`needs: \\[[^\\]]*\\b${name}\\b`));
  });
  it('only a successful push run of this repository joins the concurrency group of the releases', () => {
    const concurrency = YML.slice(YML.indexOf('\nconcurrency:'), YML.indexOf('cancel-in-progress'));
    const raw = concurrency.slice(concurrency.indexOf('group:') + 6).replace(/^\s*>-/, '').trim();
    const expression = /^\$\{\{([\s\S]*)\}\}$/.exec(raw)?.[1];
    // The expression uses only ==, && and ||, which JavaScript reads the same way.
    const group = (conclusion: string, event: string, from: string): string => {
      if (expression === undefined) return raw;
      const github = { repository: 'own/repo', run_id: 7, event: { workflow_run: { conclusion, event, head_repository: { full_name: from } } } };
      const format = (text: string, value: unknown) => text.replace('{0}', String(value));
      return String(new Function('github', 'format', `return (${expression});`)(github, format));
    };
    assert.equal(group('success', 'push', 'own/repo'), 'release');
    assert.notEqual(group('success', 'pull_request', 'fork/repo'), 'release');
    assert.notEqual(group('success', 'push', 'fork/repo'), 'release');
    assert.notEqual(group('failure', 'push', 'own/repo'), 'release');
  });
});
