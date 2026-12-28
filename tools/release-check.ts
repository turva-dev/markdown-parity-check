// Release gate (audit finding P2-2, 2026-09-10): the tarball that goes to npm and the tarball attached
// to the GitHub release must be the same package. This tool compares a locally packed tarball with the
// version on the registry and never treats a network or registry error as "the version is missing".
//
// The release workflow runs this file with no install, through Node's type stripping, so it imports only
// Node's own modules and uses only syntax that can be erased.
//
// Usage (from the repository root):
//   node tools/release-check.ts --tarball <file.tgz> --name <pkg> --version <x.y.z> [--registry <url>] [--save <path>]
//   [--commit <sha> --repository <https url>]: also require the registry's provenance attestation to name them.
//   After npm publish: add --wait-for-publish [--attempts <n>] [--interval-ms <ms>] to wait out npm's processing
//   delay (default 20 attempts 15 s apart, capped at 40 attempts and 10 minutes); see waitForRelease.
//   node tools/release-check.ts --tarball <file.tgz> --pack-only: only look for sync conflict copies, no registry.
// Exit codes:
//   0   the version exists on the registry, its integrity matches and its content equals the local tarball
//   10  the version does not exist on the registry (HTTP 404); the local tarball may be published
//   1   mismatch, wrong integrity or attestation, or a registry or network error
// With --save, the registry tarball is written to <path> once verified, for use as the release asset.

import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';

export const EXIT_VERIFIED = 0;
export const EXIT_MISSING = 10;
export const EXIT_MISMATCH = 1;

export class ReleaseCheckError extends Error {
  /** HTTP status of the registry response that caused the error, when there was one. */
  httpStatus?: number;
  constructor(message: string, httpStatus?: number) {
    super(message);
    this.name = 'ReleaseCheckError';
    this.httpStatus = httpStatus;
  }
}

/** Registry statuses that mean "not available yet or right now", not "wrong". A 404 on the tarball is
 * the same publish delay as a 404 on the version record. Everything else is a real error. */
export const TEMPORARY_STATUSES: ReadonlySet<number> = new Set([404, 429, 502, 503, 504]);

/** Hard caps of the wait after a publish, whatever the command line asks for. */
export const MAX_WAIT_ATTEMPTS = 40;
export const MAX_WAIT_TOTAL_MS = 10 * 60 * 1000;

export interface RegistryVersion {
  tarball: string;
  integrity?: string;
  shasum?: string;
  /** As the registry sends it; read and checked by verifyProvenance. */
  attestations?: unknown;
}

/** What the provenance attestation of the release has to name. */
export interface ProvenanceExpectation {
  commit: string;
  /** The repository address as the attestation writes it, https://github.com/<owner>/<name>. */
  repository: string;
}

export const PROVENANCE_PREDICATE = 'https://slsa.dev/provenance/v1';
export const PROVENANCE_WORKFLOW = '.github/workflows/release.yml';

export interface TarEntry {
  name: string;
  mode: number;
  size: number;
  type: string;
  content: Buffer;
}

/** The most bytes the check reads from the registry for one download: a tarball of this package is under 100 kB, so 16 MiB
 * is far above any real one, and the unpacked limit below stays the second bound (F12 of the 2026-12-02 review). */
export const MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024;
/** The most bytes of a version record, which is a few kilobytes of JSON. */
export const MAX_RECORD_BYTES = 4 * 1024 * 1024;
/** Time limits of one registry request, so a server that stops answering does not hold the job until its own timeout. */
export const REQUEST_TIMEOUT_MS = 60 * 1000;

export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; redirect?: 'error'; signal?: AbortSignal },
) => Promise<{ status: number; arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string>; headers?: { get(name: string): string | null }; body?: AsyncIterable<Uint8Array> | null }>;

/** Throws when the response announces more than `limit` bytes. A response with no length header is checked after the read. */
function checkAnnouncedSize(res: { headers?: { get(name: string): string | null } }, limit: number, what: string, url: string): void {
  const announced = res.headers?.get('content-length');
  if (announced === null || announced === undefined) return;
  const n = Number(announced);
  if (Number.isFinite(n) && n > limit) throw new ReleaseCheckError(`${what} for ${url} announces ${n} bytes, more than the limit of ${limit}.`);
}

/**
 * The body of a response, never more than `limit` bytes of it in memory. A compressed body is refused: the request asks
 * for identity, fetch would decompress it anyway, and Content-Length then says nothing about the size read.
 */
async function readCapped(res: Awaited<ReturnType<FetchLike>>, limit: number, what: string, url: string, as: 'text' | 'bytes'): Promise<Buffer> {
  const encoding = res.headers?.get('content-encoding')?.trim().toLowerCase();
  if (encoding && encoding !== 'identity') throw new ReleaseCheckError(`${what} for ${url} has Content-Encoding ${encoding}; only identity is read.`);
  checkAnnouncedSize(res, limit, what, url);
  const tooLong = () => new ReleaseCheckError(`${what} for ${url} is longer than ${limit} bytes, more than the limit of ${limit}.`);
  if (res.body) {
    const chunks: Uint8Array[] = [];
    let total = 0;
    // Leaving the loop by the throw cancels the stream, so the rest is not downloaded.
    for await (const chunk of res.body) {
      total += chunk.byteLength;
      if (total > limit) throw tooLong();
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  // A response with no stream (an empty body, or a stand-in for fetch) is read whole; text and tarball as before.
  const whole = as === 'text' ? Buffer.from(await res.text(), 'utf8') : Buffer.from(await res.arrayBuffer());
  if (whole.byteLength > limit) throw tooLong();
  return whole;
}

export function sha512Integrity(buf: Buffer): string {
  return `sha512-${crypto.createHash('sha512').update(buf).digest('base64')}`;
}

export function sha1Hex(buf: Buffer): string {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

/** The most the release check unpacks from one tarball. A tarball of this package is under 100 kB packed, so a gzip
 * stream that expands past this is not one, and the check stops instead of filling the memory of the job that holds the
 * publishing permission. */
export const MAX_TARBALL_BYTES = 64 * 1024 * 1024;

/** Reads a gzipped ustar/pax archive into entries with their content. Only regular files are returned. */
export function readTarball(gz: Buffer): TarEntry[] {
  let tar: Buffer;
  try {
    tar = zlib.gunzipSync(gz, { maxOutputLength: MAX_TARBALL_BYTES });
  } catch (err) {
    throw new ReleaseCheckError(`The tarball could not be unpacked within ${MAX_TARBALL_BYTES} bytes: ${(err as Error).message}`);
  }
  const entries: TarEntry[] = [];
  let offset = 0;
  let paxPath: string | undefined;
  const str = (b: Buffer) => b.toString('utf8').replace(/\0.*$/s, '');
  const octal = (b: Buffer) => parseInt(str(b).trim() || '0', 8);
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((x) => x === 0)) break;
    let name = str(header.subarray(0, 100));
    const prefix = str(header.subarray(345, 500));
    if (prefix) name = `${prefix}/${name}`;
    const mode = octal(header.subarray(100, 108)) & 0o777;
    // Octal digits only: parseInt would take a sign, and a negative size walks the reader backwards for ever.
    const sizeField = str(header.subarray(124, 136)).trim();
    if (!/^[0-7]*$/.test(sizeField)) throw new ReleaseCheckError(`The tarball has an entry whose size field is not octal: ${JSON.stringify(sizeField)}.`);
    const size = parseInt(sizeField || '0', 8);
    const type = String.fromCharCode(header[156]!) || '0';
    const start = offset + 512;
    if (start + size > tar.length) throw new ReleaseCheckError(`The tarball has an entry of ${size} bytes that ends past the end of the archive.`);
    const content = tar.subarray(start, start + size);
    offset = start + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      // pax extended header: records "<len> <key>=<value>\n"
      const text = content.toString('utf8');
      for (const line of text.split('\n')) {
        const m = /^\d+ path=(.*)$/.exec(line);
        if (m) paxPath = m[1];
      }
      continue;
    }
    if (type === 'L') {
      // GNU long name: the content is the name of the next entry.
      paxPath = str(content);
      continue;
    }
    if (type === 'g' || type === 'K') continue;
    const entryName = paxPath ?? name;
    paxPath = undefined;
    if (type === '0' || type === '\0') entries.push({ name: entryName, mode, size, type: '0', content: Buffer.from(content) });
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return entries;
}

/** Compares two package tarballs. Byte-identical archives match at once; otherwise the list of regular files,
 * every file's bytes and the executable bit are compared and every difference is listed. Links, directories and
 * other entry types are not compared (readTarball returns regular files only; npm pack writes no others). Archives
 * that differ in bytes always return at least one difference, so an empty result means byte-identical. */
export function compareTarballs(local: Buffer, remote: Buffer): string[] {
  if (local.equals(remote)) return [];
  const a = readTarball(local);
  const b = readTarball(remote);
  const diffs: string[] = [];
  const namesA = new Set(a.map((e) => e.name));
  const namesB = new Set(b.map((e) => e.name));
  for (const n of namesA) if (!namesB.has(n)) diffs.push(`only in local tarball: ${n}`);
  for (const n of namesB) if (!namesA.has(n)) diffs.push(`only in registry tarball: ${n}`);
  const byName = new Map(b.map((e) => [e.name, e]));
  for (const e of a) {
    const r = byName.get(e.name);
    if (!r) continue;
    if (!e.content.equals(r.content)) diffs.push(`content differs: ${e.name} (${e.size} vs ${r.size} bytes)`);
    if ((e.mode & 0o111) !== (r.mode & 0o111)) diffs.push(`executable bit differs: ${e.name} (${e.mode.toString(8)} vs ${r.mode.toString(8)})`);
  }
  if (diffs.length === 0) diffs.push('archives differ in bytes but not in file list, content or executable bits; treating the difference as a mismatch because it was not identified');
  return diffs;
}

/** Basename forms of a sync client's conflict copies: "NAME (# Edit conflict ... #).EXT",
 * "NAME-konfliktikopio-YYYY-MM-DD-ID.EXT" (konfliktikopio is Finnish for conflict copy, the form one sync tool writes)
 * and "NAME[conflict-N].EXT". A package that contains one has collected a stale copy from the working tree. */
const CONFLICT_COPY_PATTERNS: readonly RegExp[] = [
  /^(.*?) \(# (Edit conflict|Delete conflict|Name clash) [^)]*#\)(\.[A-Za-z0-9]+)?$/,
  /^(.*?)-konfliktikopio-\d{4}-\d{2}-\d{2}-[A-Za-z0-9]+(\.[A-Za-z0-9]+)?$/,
  /^(.*?)\[conflict-\d+\](\.[^\\/]*)?$/,
];

/** Returns the paths of the entries whose file name has a conflict-copy form. */
export function findConflictCopies(entries: readonly TarEntry[]): string[] {
  return entries
    .filter((e) => {
      const base = e.name.slice(e.name.lastIndexOf('/') + 1);
      return CONFLICT_COPY_PATTERNS.some((re) => re.test(base));
    })
    .map((e) => e.name);
}

/** Fetches the registry record of one version. Returns null only for an explicit HTTP 404. */
export async function fetchRegistryVersion(registry: string, name: string, version: string, fetchFn: FetchLike): Promise<RegistryVersion | null> {
  // A scoped name keeps its leading @ and encodes the rest; the registry accepts @scope%2Fname.
  const encodedName = name.startsWith('@') ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);
  const base = registry.endsWith('/') ? registry.slice(0, -1) : registry;
  const url = `${base}/${encodedName}/${encodeURIComponent(version)}`;
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    // No redirect is followed, and the request asks for an uncompressed body with accept-encoding identity (F60 and F62
    // of the outside review of 2026-12-05): a redirect could take the request to another host after the host check, and
    // a compressed body grew in memory before the length check read it. readCapped refuses one that comes anyway.
    res = await fetchFn(url, { headers: { accept: 'application/json', 'accept-encoding': 'identity' }, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    throw new ReleaseCheckError(`Registry request failed for ${url}: ${(err as Error).message}`);
  }
  if (res.status === 404) return null;
  if (res.status !== 200) throw new ReleaseCheckError(`Registry returned HTTP ${res.status} for ${url}; not treating this as a missing version.`, res.status);
  let parsed: unknown;
  try {
    parsed = JSON.parse((await readCapped(res, MAX_RECORD_BYTES, 'Registry response', url, 'text')).toString('utf8'));
  } catch (err) {
    if (err instanceof ReleaseCheckError) throw err;
    throw new ReleaseCheckError(`Registry response for ${url} is not JSON: ${(err as Error).message}`);
  }
  // The registry is an outside source: a null, an array or a field of the wrong type is a clear error and not a TypeError.
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ReleaseCheckError(`Registry response for ${url} is not a JSON object.`);
  const data = parsed as { dist?: unknown; version?: unknown };
  if (data.dist === undefined || data.dist === null) throw new ReleaseCheckError(`Registry response for ${url} has no dist.tarball.`);
  if (typeof data.dist !== 'object' || Array.isArray(data.dist)) throw new ReleaseCheckError(`Registry response for ${url} has a dist that is not an object.`);
  const dist = data.dist as { tarball?: unknown; integrity?: unknown; shasum?: unknown };
  if (typeof dist.tarball !== 'string' || dist.tarball === '') throw new ReleaseCheckError(`Registry response for ${url} has no dist.tarball.`);
  if (dist.integrity !== undefined && typeof dist.integrity !== 'string') throw new ReleaseCheckError(`Registry response for ${url} has a dist.integrity that is not a string.`);
  if (dist.shasum !== undefined && typeof dist.shasum !== 'string') throw new ReleaseCheckError(`Registry response for ${url} has a dist.shasum that is not a string.`);
  if (data.version !== undefined && typeof data.version !== 'string') throw new ReleaseCheckError(`Registry response for ${url} has a version that is not a string.`);
  if (data.version !== undefined && data.version !== version) throw new ReleaseCheckError(`Registry returned version ${data.version} for ${url}.`);
  // The tarball is fetched from where the record says, so the record may only name the registry that was asked, over https.
  let tarballUrl: URL;
  let registryUrl: URL;
  try {
    tarballUrl = new URL(dist.tarball);
    registryUrl = new URL(registry);
  } catch {
    throw new ReleaseCheckError(`Registry response for ${url} has a dist.tarball that is not an address.`);
  }
  if (tarballUrl.protocol !== 'https:') throw new ReleaseCheckError(`Registry response for ${url} has a dist.tarball that is not an https address.`);
  if (tarballUrl.host !== registryUrl.host) throw new ReleaseCheckError(`Registry response for ${url} has a dist.tarball on another host than the registry (${tarballUrl.host}); it is not downloaded.`);
  return dist as RegistryVersion;
}

export async function downloadVerified(dist: RegistryVersion, fetchFn: FetchLike): Promise<Buffer> {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchFn(dist.tarball, { headers: { 'accept-encoding': 'identity' }, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    throw new ReleaseCheckError(`Tarball download failed for ${dist.tarball}: ${(err as Error).message}`);
  }
  if (res.status !== 200) throw new ReleaseCheckError(`Tarball download returned HTTP ${res.status} for ${dist.tarball}.`, res.status);
  const buf = await readCapped(res, MAX_DOWNLOAD_BYTES, 'Tarball download', dist.tarball, 'bytes');
  if (!dist.integrity && !dist.shasum) throw new ReleaseCheckError('Registry record has neither dist.integrity nor dist.shasum; cannot verify the tarball.');
  if (dist.integrity) {
    if (!dist.integrity.startsWith('sha512-')) throw new ReleaseCheckError(`Unsupported integrity algorithm in ${dist.integrity.split('-')[0]}; expected sha512.`);
    const actual = sha512Integrity(buf);
    if (actual !== dist.integrity) throw new ReleaseCheckError(`Registry tarball integrity mismatch: dist.integrity ${dist.integrity}, downloaded ${actual}.`);
  }
  if (dist.shasum && sha1Hex(buf) !== dist.shasum) throw new ReleaseCheckError(`Registry tarball shasum mismatch: dist.shasum ${dist.shasum}, downloaded ${sha1Hex(buf)}.`);
  return buf;
}

/**
 * Requires the registry's SLSA provenance of this version to name this tarball, this commit, this repository and the
 * release workflow. Without it, a version found on the registry with the same content could have been published by hand
 * or from an earlier commit, and the release would tag a commit the package does not name. npm can show a version before
 * its attestation, so a missing one is reported as 404, which waitForRelease waits out. The signature of the bundle is
 * not verified here; `npm audit signatures` does that.
 */
export async function verifyProvenance(dist: RegistryVersion, tarball: Buffer, expected: ProvenanceExpectation, registry: string, fetchFn: FetchLike): Promise<void> {
  const address = (dist.attestations as { url?: unknown } | null | undefined)?.url;
  if (typeof address !== 'string') throw new ReleaseCheckError(`The registry record of ${dist.tarball} has no provenance attestation.`, 404);
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new ReleaseCheckError(`The attestation address ${address} is not an address.`);
  }
  if (url.protocol !== 'https:' || url.host !== new URL(registry).host) throw new ReleaseCheckError(`The attestation address ${address} is not an https address on the registry; it is not downloaded.`);
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchFn(address, { headers: { accept: 'application/json', 'accept-encoding': 'identity' }, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    throw new ReleaseCheckError(`Attestation request failed for ${address}: ${(err as Error).message}`);
  }
  if (res.status !== 200) throw new ReleaseCheckError(`Attestation request returned HTTP ${res.status} for ${address}, so there is no provenance attestation to read.`, res.status);
  const body = await readCapped(res, MAX_RECORD_BYTES, 'Attestation', address, 'text');
  type Statement = {
    predicateType?: unknown;
    subject?: Array<{ digest?: { sha512?: unknown } }>;
    predicate?: { buildDefinition?: { externalParameters?: { workflow?: { repository?: unknown; path?: unknown } }; resolvedDependencies?: Array<{ digest?: { gitCommit?: unknown } }> } };
  };
  let statements: Statement[];
  try {
    const all = (JSON.parse(body.toString('utf8')) as { attestations: Array<{ predicateType?: unknown; bundle?: { dsseEnvelope?: { payload?: unknown } } }> }).attestations;
    statements = all.filter((a) => a.predicateType === PROVENANCE_PREDICATE).map((a) => JSON.parse(Buffer.from(String(a.bundle?.dsseEnvelope?.payload), 'base64').toString('utf8')) as Statement);
  } catch (err) {
    throw new ReleaseCheckError(`The attestation at ${address} cannot be read: ${(err as Error).message}`);
  }
  if (statements.length === 0) throw new ReleaseCheckError(`The attestation at ${address} holds no provenance attestation.`, 404);
  const sha512 = crypto.createHash('sha512').update(tarball).digest('hex');
  for (const s of statements) {
    const build = s?.predicate?.buildDefinition;
    const workflow = build?.externalParameters?.workflow;
    const commits = Array.isArray(build?.resolvedDependencies) ? build.resolvedDependencies.map((d) => d?.digest?.gitCommit).filter((c) => c !== undefined) : [];
    const wrong: string[] = [];
    if (s?.predicateType !== PROVENANCE_PREDICATE) wrong.push('the statement is not SLSA provenance v1');
    if (!Array.isArray(s?.subject) || !s.subject.some((x) => x?.digest?.sha512 === sha512)) wrong.push('its subject is not this tarball');
    if (commits.length === 0 || !commits.every((c) => c === expected.commit)) wrong.push(`it names commit ${commits.join(', ') || 'none'}, not ${expected.commit}`);
    if (workflow?.repository !== expected.repository) wrong.push(`it names repository ${String(workflow?.repository)}, not ${expected.repository}`);
    if (workflow?.path !== PROVENANCE_WORKFLOW) wrong.push(`it names workflow ${String(workflow?.path)}, not ${PROVENANCE_WORKFLOW}`);
    if (wrong.length > 0) throw new ReleaseCheckError(`The provenance attestation at ${address} does not describe this release: ${wrong.join('; ')}.`);
  }
}

export interface CheckResult {
  code: 0 | 10 | 1;
  message: string;
  registryTarball?: Buffer;
}

export async function checkRelease(opts: { tarball: Buffer; name: string; version: string; registry: string; fetchFn: FetchLike; provenance?: ProvenanceExpectation }): Promise<CheckResult> {
  // Before any registry request: a tarball with a conflict copy must not be published or compared (G-29).
  const conflicts = findConflictCopies(readTarball(opts.tarball));
  if (conflicts.length > 0) {
    return { code: EXIT_MISMATCH, message: `${opts.name}@${opts.version}: the local tarball holds ${conflicts.length} sync conflict cop${conflicts.length === 1 ? 'y' : 'ies'}; remove ${conflicts.length === 1 ? 'it' : 'them'}, rebuild dist/ and pack again:\n  ${conflicts.join('\n  ')}` };
  }
  const dist = await fetchRegistryVersion(opts.registry, opts.name, opts.version, opts.fetchFn);
  if (dist === null) return { code: EXIT_MISSING, message: `${opts.name}@${opts.version} is not on the registry (HTTP 404); the local tarball may be published.` };
  const remote = await downloadVerified(dist, opts.fetchFn);
  const diffs = compareTarballs(opts.tarball, remote);
  if (diffs.length > 0) {
    return { code: EXIT_MISMATCH, message: `${opts.name}@${opts.version} on the registry differs from the local tarball:\n  ${diffs.join('\n  ')}` };
  }
  // compareTarballs returned no difference, which only byte-identical archives do.
  let attested = '';
  if (opts.provenance) {
    await verifyProvenance(dist, remote, opts.provenance, opts.registry, opts.fetchFn);
    attested = ` The provenance attestation names commit ${opts.provenance.commit}.`;
  }
  return { code: EXIT_VERIFIED, message: `${opts.name}@${opts.version} verified: registry integrity ${dist.integrity ?? dist.shasum} matches and the tarball is byte-identical to the local one.${attested}`, registryTarball: remote };
}

export type SleepFn = (ms: number) => Promise<void>;

const realSleep: SleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The check after `npm publish`. npm can accept a version and still answer 404 for a few minutes while it
 * processes it ("Your package is being processed and may take a few minutes to become available"), and
 * the 0.2.0 release failed on exactly that. This retries only a missing version, a missing attestation
 * and the temporary statuses in TEMPORARY_STATUSES, at most `attempts` times with `intervalMs` between them,
 * both capped.
 * A content mismatch, a wrong integrity or shasum, any other HTTP status, a response that is not JSON and
 * a failed network request end the wait at once, as they would without it. A version that never appears
 * ends as EXIT_MISMATCH with its own message, so the release stops instead of looking skipped.
 */
export async function waitForRelease(opts: { tarball: Buffer; name: string; version: string; registry: string; fetchFn: FetchLike; provenance?: ProvenanceExpectation; attempts: number; intervalMs: number; sleep?: SleepFn }): Promise<CheckResult & { attempts: number }> {
  if (!Number.isInteger(opts.attempts) || opts.attempts < 1 || opts.attempts > MAX_WAIT_ATTEMPTS) throw new ReleaseCheckError(`--attempts must be an integer from 1 to ${MAX_WAIT_ATTEMPTS} (got ${opts.attempts}).`);
  if (!Number.isInteger(opts.intervalMs) || opts.intervalMs < 0 || opts.intervalMs * (opts.attempts - 1) > MAX_WAIT_TOTAL_MS) throw new ReleaseCheckError(`--interval-ms times the attempts may not exceed ${MAX_WAIT_TOTAL_MS} ms of waiting (got ${opts.intervalMs} ms for ${opts.attempts} attempts).`);
  const sleep = opts.sleep ?? realSleep;
  let last = '';
  for (let attempt = 1; attempt <= opts.attempts; attempt++) {
    try {
      const r = await checkRelease(opts);
      if (r.code !== EXIT_MISSING) return { ...r, attempts: attempt };
      last = r.message;
    } catch (err) {
      if (!(err instanceof ReleaseCheckError) || err.httpStatus === undefined || !TEMPORARY_STATUSES.has(err.httpStatus)) throw err;
      last = err.message;
    }
    if (attempt < opts.attempts) await sleep(opts.intervalMs);
  }
  return { code: EXIT_MISMATCH, attempts: opts.attempts, message: `${opts.name}@${opts.version} is still not available on the registry after ${opts.attempts} attempts ${opts.intervalMs} ms apart; last answer: ${last}` };
}

function arg(argv: string[], key: string): string | undefined {
  const i = argv.indexOf(key);
  return i >= 0 ? argv[i + 1] : undefined;
}

export async function main(argv: string[], fetchFn: FetchLike = fetch as unknown as FetchLike, sleep: SleepFn = realSleep): Promise<number> {
  const tarballPath = arg(argv, '--tarball');
  const name = arg(argv, '--name');
  const version = arg(argv, '--version');
  const registry = arg(argv, '--registry') ?? 'https://registry.npmjs.org';
  const save = arg(argv, '--save');
  const wait = argv.includes('--wait-for-publish');
  const packOnly = argv.includes('--pack-only');
  const attest = argv.includes('--commit') || argv.includes('--repository');
  const commit = arg(argv, '--commit') ?? '';
  const repository = arg(argv, '--repository') ?? '';
  // An empty or partial expectation must not turn the attestation check off without saying so.
  const badExpectation = attest && !(/^[0-9a-f]{40}$/.test(commit) && /^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(repository));
  if (!tarballPath || badExpectation || (!packOnly && (!name || !version))) {
    process.stderr.write('Usage: release-check --tarball <file.tgz> (--pack-only | --name <pkg> --version <x.y.z> [--registry <url>] [--save <path>] [--commit <sha> --repository <https url>] [--wait-for-publish [--attempts <n>] [--interval-ms <ms>]])\n');
    return EXIT_MISMATCH;
  }
  try {
    const tarball = fs.readFileSync(tarballPath);
    if (packOnly) {
      const conflicts = findConflictCopies(readTarball(tarball));
      process.stdout.write(conflicts.length === 0 ? 'No sync conflict copy in the tarball.\n' : `The tarball holds sync conflict copies:\n  ${conflicts.join('\n  ')}\n`);
      return conflicts.length === 0 ? EXIT_VERIFIED : EXIT_MISMATCH;
    }
    const opts = { tarball, name: name!, version: version!, registry, fetchFn, ...(attest ? { provenance: { commit, repository } } : {}) };
    const result = wait
      ? await waitForRelease({ ...opts, sleep, attempts: Number(arg(argv, '--attempts') ?? '20'), intervalMs: Number(arg(argv, '--interval-ms') ?? '15000') })
      : await checkRelease(opts);
    process.stdout.write(`${result.message}\n`);
    if (result.code === EXIT_VERIFIED && save && result.registryTarball) {
      fs.writeFileSync(save, result.registryTarball);
      process.stdout.write(`Registry tarball saved to ${save} (${result.registryTarball.length} bytes).\n`);
    }
    return result.code;
  } catch (err) {
    process.stderr.write(`release-check: ${(err as Error).message}\n`);
    return EXIT_MISMATCH;
  }
}

if (process.argv[1] && /release-check\.[jt]s$/.test(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
