// Bounded HTTP(S) fetch for the URL mode. Only the given URL and its redirects are fetched, never a site
// crawl. The address policy in netguard.ts is applied to the URL host, to every DNS answer and to every
// redirect target, and the validated address is handed to the socket through a custom lookup so that a
// separate re-resolution cannot bypass the check (DNS rebinding).

import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import zlib from 'node:zlib';
import type { Readable } from 'node:stream';
import type { LookupFunction } from 'node:net';
import { effectiveType } from './contenttype.js';
import { assertPublicHost, assertPublicResolved, BlockedAddressError, ipVersion } from './netguard.js';
import { maskBareUserinfo, maskEnteredValue, maskUrl, movedUserinfoMask, redactText, shownForEntry } from './normalize.js';
import { TOOL_NAME, TOOL_VERSION } from './version.js';

export type FetchErrorKind = 'invalid_url' | 'blocked' | 'timeout' | 'too_large' | 'redirect_loop' | 'too_many_redirects' | 'network' | 'protocol';

export class FetchError extends Error {
  kind: FetchErrorKind;
  url: string;
  constructor(kind: FetchErrorKind, url: string, message: string) {
    super(message);
    this.name = 'FetchError';
    this.kind = kind;
    // movedUserinfoMask first: maskUrl showed --url 'CORP\erik:secret@host/p' as given (F2 of the seventh check).
    // maskBareUserinfo after maskUrl: a refused user:secret@host.example/p, as a --url or a Location, is a URL with the
    // scheme "user" and no authority, so maskUrl kept it whole (finding 1 of the tenth check).
    this.url = movedUserinfoMask(url) ?? maskBareUserinfo(maskUrl(url));
  }
}

export type Resolver = (hostname: string) => Promise<Array<{ address: string; family: 4 | 6 }>>;

export interface FetchOptions {
  accept: string;
  timeoutMs: number;
  /** Cap on decoded (decompressed) body bytes. */
  maxBytes: number;
  maxRedirects?: number;
  userAgent?: string;
  /** Injectable resolver for tests. Defaults to dns.lookup with all addresses. */
  resolver?: Resolver;
  /**
   * Test harness only: exact host names whose address policy check is skipped, so that a loopback
   * test server can be reached. Not reachable from the CLI; the production default is an empty list.
   */
  testAllowHosts?: string[];
  /** Test harness only: agent for TLS tests. */
  agent?: http.Agent | https.Agent;
}

export interface FetchResult {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  contentType: string | null;
  body: string;
  /** Decoded body size in bytes. */
  bytes: number;
  redirects: number;
  accept: string;
  /** What a report shows in place of the final address, set only when that address can hold text that the masking hides:
   * after a followed redirect whose Location movedUserinfoMask reads as hiding user information, as in
   * user_name:secret@host.example, and since 0.2.75 for a typed address that shownForEntry shows in another form than
   * the parsed one. It is that form while no redirect has been followed, and otherwise the scheme, two slashes, three
   * asterisks and a slash. The links resolved against the final address are then shown as written. */
  shownFinalUrl?: string;
}

const defaultResolver: Resolver = async (hostname) => {
  const answers = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return answers.map((a) => ({ address: a.address, family: a.family as 4 | 6 }));
};

export function validateUrl(input: string): URL {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    // The value goes through the one masking of a typed-in value (0.2.67, K5): a "token@host" that is no URL is shown as
    // ***@host, as the command line shows the same shape in --format.
    throw new FetchError('invalid_url', input, `Not a valid absolute URL: ${maskEnteredValue(input)}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    // Without a scheme, user:password@host.example/p is a URL whose scheme is the user name (0.3.1), so it is not repeated.
    throw new FetchError('protocol', input, `Only http and https URLs are fetched${input.includes('@') ? '' : ` (got ${u.protocol})`}.`);
  }
  if (u.username !== '' || u.password !== '') {
    throw new FetchError('invalid_url', input, 'URLs with embedded credentials are refused.');
  }
  return u;
}

async function pickAddress(hostname: string, options: FetchOptions): Promise<{ address: string; family: 4 | 6 }> {
  const allowed = (options.testAllowHosts ?? []).includes(hostname.toLowerCase());
  if (!allowed) assertPublicHost(hostname);
  // A bracketed IPv6 literal is an address and not a name (MP-20): it never goes to DNS, where the brackets made the
  // lookup a name lookup of a string that is no name. The policy runs on the literal itself before any connection.
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    const literal = hostname.slice(1, -1);
    if (ipVersion(literal) === 6) {
      if (!allowed) assertPublicResolved(hostname, literal);
      return { address: literal, family: 6 };
    }
  }
  const resolver = options.resolver ?? defaultResolver;
  let answers: Array<{ address: string; family: 4 | 6 }>;
  try {
    answers = await resolver(hostname);
  } catch (err) {
    throw new FetchError('network', hostname, `DNS lookup failed for ${hostname}: ${(err as Error).message}`);
  }
  if (answers.length === 0) throw new FetchError('network', hostname, `DNS lookup returned no address for ${hostname}.`);
  if (!allowed) {
    // Every answer must be public: an attacker who controls the name can otherwise mix answers.
    for (const a of answers) assertPublicResolved(hostname, a.address);
  }
  return answers[0]!;
}

/** A decoder for an encoding label, or null when the runtime does not know the label. */
function decoderFor(label: string): InstanceType<typeof TextDecoder> | null {
  try {
    return new TextDecoder(label, { fatal: false });
  } catch {
    return null;
  }
}

/** White space as the HTML prescan and the meta content algorithm count it: tab, LF, FF, CR and space. */
const isAsciiSpace = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\f' || c === '\r';
const isAsciiLetter = (c: string | undefined): boolean => c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'));

/** The labels of the Encoding standard's "replacement" encoding, which TextDecoder refuses. */
const REPLACEMENT_LABELS = new Set(['csiso2022kr', 'hz-gb-2312', 'iso-2022-cn', 'iso-2022-cn-ext', 'iso-2022-kr', 'replacement']);

/** "get an encoding": the name of the encoding a label stands for, or null. */
function encodingName(label: string): string | null {
  const known = decoderFor(label);
  if (known) return known.encoding;
  let a = 0;
  let b = label.length;
  while (a < b && isAsciiSpace(label[a])) a++;
  while (b > a && isAsciiSpace(label[b - 1])) b--;
  return REPLACEMENT_LABELS.has(label.slice(a, b).toLowerCase()) ? 'replacement' : null;
}

/** A browser shows one U+FFFD for the whole of a document in the replacement encoding, so no text of it is read. */
function decodeAs(name: string, buf: Buffer): string | null {
  if (name === 'replacement') return buf.length === 0 ? '' : '\ufffd';
  const decoder = decoderFor(name);
  return decoder ? decoder.decode(buf) : null;
}

/** Thrown by the prescan when it runs out of bytes, which ends it wherever it is. */
const OUT_OF_BYTES = Symbol('out of bytes');

/** No tag that starts at or after this byte is looked at. */
const PRESCAN_BYTES = 1024;
/** How far a tag that starts before that byte is read to find its end. */
const PRESCAN_TAG_END = 65536;

/**
 * The encoding a HTML page declares among its first 1024 bytes: the HTML standard's "prescan a byte stream to
 * determine its encoding", step by step, because every place where this reads other than a browser lets a page show
 * the tool one text and the visitor another. One forward pass. One step differs: the standard stops at the 1024th
 * byte, and here a tag that starts before it is read to its end, as Chromium, Firefox and WebKit read it.
 */
function metaCharset(buf: Buffer): string | null {
  const head = buf.subarray(0, PRESCAN_TAG_END).toString('latin1');
  if (head.startsWith('<\0?\0x\0')) return 'utf-16le';
  if (head.startsWith('\0<\0?\0x')) return 'utf-16be';
  const n = head.length;
  let p = 0;
  const byte = (): string => {
    if (p >= n) throw OUT_OF_BYTES;
    return head[p]!;
  };
  const skipPast = (text: string, from: number): void => {
    const at = head.indexOf(text, from);
    if (at < 0) throw OUT_OF_BYTES;
    p = at + text.length - 1;
  };
  /** "get an attribute": null when the tag has no further one. */
  const attribute = (): { name: string; value: string } | null => {
    while (isAsciiSpace(byte()) || byte() === '/') p++;
    if (byte() === '>') return null;
    let start = p;
    p++; // the first byte belongs to the name even when it is "="
    while (!isAsciiSpace(byte()) && byte() !== '/' && byte() !== '>' && byte() !== '=') p++;
    const name = head.slice(start, p).toLowerCase();
    while (isAsciiSpace(byte())) p++;
    if (byte() !== '=') return { name, value: '' };
    p++;
    while (isAsciiSpace(byte())) p++;
    const quote = byte();
    if (quote === '"' || quote === "'") {
      start = ++p;
      while (byte() !== quote) p++;
      return { name, value: head.slice(start, p++).toLowerCase() };
    }
    if (quote === '>') return { name, value: '' };
    start = p;
    while (!isAsciiSpace(byte()) && byte() !== '>') p++;
    return { name, value: head.slice(start, p).toLowerCase() };
  };
  try {
    for (; p < n && p < PRESCAN_BYTES; p++) {
      if (head[p] !== '<') continue;
      if (head.startsWith('<!--', p)) {
        // The two hyphens of the end may be those of the opening: <!--> is a whole comment.
        skipPast('-->', p + 2);
      } else if (head.slice(p + 1, p + 5).toLowerCase() === 'meta' && (isAsciiSpace(head[p + 5]) || head[p + 5] === '/')) {
        p += 5;
        const seen = new Set<string>();
        let gotPragma = false;
        let needPragma: boolean | null = null;
        // undefined: none yet. null: a charset attribute that names no encoding, which a content attribute cannot replace.
        let charset: string | null | undefined;
        for (let a = attribute(); a !== null; a = attribute()) {
          if (seen.has(a.name)) continue;
          seen.add(a.name);
          if (a.name === 'http-equiv') {
            if (a.value === 'content-type') gotPragma = true;
          } else if (a.name === 'content') {
            const found = charsetInContent(a.value);
            if (found !== null && charset === undefined) {
              charset = found;
              needPragma = true;
            }
          } else if (a.name === 'charset') {
            charset = encodingName(a.value);
            needPragma = false;
          }
        }
        if (needPragma === null || (needPragma && !gotPragma) || !charset) continue;
        if (charset === 'utf-16le' || charset === 'utf-16be') return 'utf-8';
        return charset === 'x-user-defined' ? 'windows-1252' : charset;
      } else if (isAsciiLetter(head[p + 1]) || (head[p + 1] === '/' && isAsciiLetter(head[p + 2]))) {
        while (!isAsciiSpace(byte()) && byte() !== '>') p++;
        while (attribute() !== null);
      } else if (head[p + 1] === '!' || head[p + 1] === '/' || head[p + 1] === '?') {
        skipPast('>', p + 1);
      }
    }
  } catch (err) {
    if (err !== OUT_OF_BYTES) throw err;
  }
  return xmlEncoding(head.slice(0, PRESCAN_BYTES));
}

/** The HTML standard's "extracting a character encoding from a meta element". */
function charsetInContent(value: string): string | null {
  let at = 0;
  for (;;) {
    at = value.indexOf('charset', at);
    if (at < 0) return null;
    let p = at + 'charset'.length;
    while (isAsciiSpace(value[p])) p++;
    if (value[p] !== '=') {
      at = p;
      continue;
    }
    p++;
    while (isAsciiSpace(value[p])) p++;
    const q = value[p];
    if (q === undefined) return null;
    if (q === '"' || q === "'") {
      const close = value.indexOf(q, p + 1);
      return close < 0 ? null : encodingName(value.slice(p + 1, close));
    }
    let end = p;
    while (end < value.length && !isAsciiSpace(value[end]) && value[end] !== ';') end++;
    return encodingName(value.slice(p, end));
  }
}

/** The HTML standard's "get an XML encoding", which the prescan returns when it finds no meta declaration. */
function xmlEncoding(head: string): string | null {
  if (!head.startsWith('<?xml')) return null;
  const end = head.indexOf('>');
  if (end < 0) return null;
  let p = head.slice(0, end).indexOf('encoding');
  if (p < 0) return null;
  p += 'encoding'.length;
  while (p < head.length && head.charCodeAt(p) <= 0x20) p++;
  if (head[p] !== '=') return null;
  p++;
  while (p < head.length && head.charCodeAt(p) <= 0x20) p++;
  const q = head[p];
  if (q !== '"' && q !== "'") return null;
  const close = head.indexOf(q, p + 1);
  if (close < 0) return null;
  const label = head.slice(p + 1, close);
  if (/[\x00-\x20]/.test(label)) return null;
  const name = encodingName(label);
  return name === 'utf-16le' || name === 'utf-16be' ? 'utf-8' : name;
}

/** HTML is decoded the way the HTML standard orders the evidence: a byte order mark, then the charset of the
 * Content-Type header, then the meta declaration, and UTF-8 when none of them names an encoding the runtime knows
 * (MP-18). The standard's own default is windows-1252; UTF-8 is this tool's default for pages that say nothing. */
function decodeHtml(buf: Buffer, charset: string | null): string {
  const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? 'utf-8' : buf[0] === 0xff && buf[1] === 0xfe ? 'utf-16le' : buf[0] === 0xfe && buf[1] === 0xff ? 'utf-16be' : null;
  const fromBom = bom === null ? null : decoderFor(bom);
  if (fromBom) return fromBom.decode(buf);
  const header = charset === null ? null : encodingName(charset);
  const fromHeader = header === null ? null : decodeAs(header, buf);
  if (fromHeader !== null) return fromHeader;
  const meta = metaCharset(buf);
  const fromMeta = meta === null ? null : decodeAs(meta, buf);
  return fromMeta ?? new TextDecoder('utf-8').decode(buf);
}

/** The header is read as a browser reads it (effectiveType). A response whose header gives no type at all is
 * content-sniffed by a browser and read as HTML, so its meta declaration counts, and no charset of a value that
 * does not parse does. */
function decodeBody(buf: Buffer, contentType: string | null): string {
  const type = effectiveType(contentType);
  if (type === null || type.essence === 'text/html' || type.essence === 'application/xhtml+xml') return decodeHtml(buf, type?.charset ?? null);
  try {
    return new TextDecoder(type.charset || 'utf-8', { fatal: false }).decode(buf);
  } catch {
    return new TextDecoder('utf-8').decode(buf);
  }
}

function decompressor(encoding: string | undefined): zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null {
  switch ((encoding ?? '').trim().toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return zlib.createGunzip();
    case 'deflate':
      return zlib.createInflate();
    case 'br':
      return zlib.createBrotliDecompress();
    case '':
    case 'identity':
      return null;
    default:
      // The header is the server's text: masked and cut before it goes into a message (0.2.12).
      throw new FetchError('protocol', '', `Unsupported Content-Encoding: ${redactText(String(encoding)).slice(0, 100)}`);
  }
}

/**
 * One wall-clock deadline for a whole fetchUrl call: DNS, connect, headers, body, decompression and every
 * redirect hop. When it fires, the active request, its response and its decompression stream are destroyed
 * and the pending step rejects.
 */
class Deadline {
  private timer: NodeJS.Timeout;
  private expired = false;
  private active: http.ClientRequest | null = null;
  private waiters = new Set<(err: FetchError) => void>();
  // Teardown callbacks of the response streams of the active hop. Destroying only the request leaves the
  // decompression stream decoding what it already received (a gzip bomb of about 64 KiB on the wire decodes to
  // 64 MiB, a brotli one to hundreds of MiB), so the streams are destroyed as well.
  private teardowns = new Set<() => void>();
  private readonly error: FetchError;

  constructor(url: string, timeoutMs: number) {
    this.error = new FetchError('timeout', url, `Timed out after ${timeoutMs} ms (whole fetch including DNS, redirects and body).`);
    this.timer = setTimeout(() => this.fire(), timeoutMs);
  }

  private fire(): void {
    this.expired = true;
    if (this.active) this.active.destroy(this.error);
    for (const t of this.teardowns) t();
    this.teardowns.clear();
    for (const w of this.waiters) w(this.error);
    this.waiters.clear();
  }

  /** Registers a callback that destroys the response streams of the active hop when the deadline fires.
   * Returns a function that removes it again. */
  onFire(teardown: () => void): () => void {
    if (this.expired) {
      teardown();
      return () => {};
    }
    this.teardowns.add(teardown);
    return () => {
      this.teardowns.delete(teardown);
    };
  }

  attach(req: http.ClientRequest): void {
    this.active = req;
    if (this.expired) req.destroy(this.error);
  }

  /** Forgets the request only if it is still the active one. The close event of a redirect hop fires after the
   * next hop was attached, so an unconditional reset left the next hop outside the deadline. */
  detach(req: http.ClientRequest): void {
    if (this.active === req) this.active = null;
  }

  /** Races a promise against the deadline. */
  race<T>(p: Promise<T>): Promise<T> {
    if (this.expired) return Promise.reject(this.error);
    return new Promise<T>((resolve, reject) => {
      const waiter = (err: FetchError) => reject(err);
      this.waiters.add(waiter);
      p.then(
        (v) => {
          this.waiters.delete(waiter);
          resolve(v);
        },
        (e) => {
          this.waiters.delete(waiter);
          reject(this.expired ? this.error : e);
        },
      );
    });
  }

  close(): void {
    clearTimeout(this.timer);
  }
}

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  /** Every Content-Type line as received, joined with ", "; headers keeps the first one only. */
  contentType: string | null;
  body: Buffer;
  bytes: number;
}

function contentTypeLines(raw: string[]): string | null {
  const lines: string[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) if (raw[i]!.toLowerCase() === 'content-type') lines.push(raw[i + 1]!);
  return lines.length === 0 ? null : lines.join(', ');
}

function requestOnce(url: URL, address: { address: string; family: 4 | 6 }, options: FetchOptions, deadline: Deadline): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const lookup: LookupFunction = (_hostname, opts, cb) => {
      // Hand the validated address to the socket; no second DNS resolution takes place. Node may ask
      // for all addresses (autoSelectFamily); answer with the single validated one in either shape.
      const callback = cb as unknown as (err: Error | null, address: string | Array<{ address: string; family: number }>, family?: number) => void;
      if ((opts as { all?: boolean }).all) callback(null, [{ address: address.address, family: address.family }]);
      else callback(null, address.address, address.family);
    };
    const req = lib.request(
      url,
      {
        method: 'GET',
        lookup,
        agent: options.agent ?? false,
        headers: {
          Accept: options.accept,
          'Accept-Encoding': 'gzip, deflate, br',
          'User-Agent': options.userAgent ?? `${TOOL_NAME}/${TOOL_VERSION} (+local content comparison)`,
        },
        // Explicit default: TLS verification is never disabled.
        rejectUnauthorized: true,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        // Raw chunks since the last join. Memory grew with the number of chunks and not with their bytes: a 5 MiB body
        // sent in one-byte chunks held about five million Buffer objects, over 2 GB, under --max-bytes (0.2.71, Strix
        // deep run 2026-12-21). Every 1024 raw chunks are joined into one, so each byte is copied once more at most.
        let pending = 0;
        let done = false;
        let stream: Readable = res;
        let dec: ReturnType<typeof decompressor>;
        try {
          dec = decompressor(res.headers['content-encoding']);
        } catch (err) {
          // Close the connection at once. Up to 0.2.11 this path drained the body with res.resume(), and since neither
          // the byte count nor the deadline is attached here, a server that kept sending held the socket open and
          // reading after the fetch had already failed (found by an outside review 2026-09-26).
          res.destroy();
          req.destroy();
          reject(new FetchError('protocol', url.href, (err as Error).message));
          return;
        }
        // Destroys the decompression stream and the response and detaches the pipe between them, so nothing decodes
        // or reads on after the fetch has failed. No error is passed to destroy(), so neither stream emits one.
        const teardown = () => {
          if (dec) {
            res.unpipe(dec);
            dec.destroy();
          }
          res.destroy();
        };
        const unregister = deadline.onFire(teardown);
        if (dec) {
          stream = res.pipe(dec);
          dec.on('error', (err) => finish(new FetchError('protocol', url.href, `Decompression failed: ${err.message}`)));
          // A response that breaks off mid-body is a network failure; without this listener the error of the
          // source stream of a pipe is not handled by anything.
          res.on('error', (err) => finish(new FetchError('network', url.href, err.message)));
        }
        const finish = (err: Error | null) => {
          if (done) return;
          done = true;
          unregister();
          if (err) {
            teardown();
            req.destroy();
            reject(err);
          } else {
            resolve({ status: res.statusCode ?? 0, headers: res.headers, contentType: contentTypeLines(res.rawHeaders), body: Buffer.concat(chunks), bytes });
          }
        };
        stream.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > options.maxBytes) {
            finish(new FetchError('too_large', url.href, `Response body exceeded --max-bytes (${options.maxBytes} bytes of decoded content).`));
            return;
          }
          chunks.push(chunk);
          if (++pending === 1024) {
            chunks.push(Buffer.concat(chunks.splice(chunks.length - 1024)));
            pending = 0;
          }
        });
        stream.on('end', () => finish(null));
        stream.on('error', (err) => finish(new FetchError('network', url.href, err.message)));
      },
    );
    req.on('error', (err) => {
      if (err instanceof FetchError) reject(err);
      else reject(new FetchError('network', url.href, err.message));
    });
    req.on('close', () => deadline.detach(req));
    deadline.attach(req);
    req.end();
  });
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * The text of a Location header. Node hands a header over as the bytes read as latin1, one code unit per byte, but the
 * URL standard reads the value of Location as UTF-8, as a browser does. Without this, the three bytes of U+3000 at the
 * start of a Location stood as three Latin-1 characters that no edge trimming knows, so a followed address that held
 * user information after them was shown whole (0.2.43, PU1 of the second outside masking run), and a path with
 * non-ASCII characters was followed double encoded. A value that holds a code unit above 0xFF is already text and
 * stays; bytes that are not valid UTF-8 become U+FFFD, as the standard decodes them.
 */
function locationText(value: string | undefined): string | undefined {
  if (value === undefined) return value;
  for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) > 0xff) return value;
  return Buffer.from(value, 'latin1').toString('utf8');
}

/**
 * Fetches one URL with the given Accept header, following at most maxRedirects redirects. Every hop is
 * validated by the address policy. Returns the decoded body; the raw response is not stored.
 */
export async function fetchUrl(input: string, options: FetchOptions): Promise<FetchResult> {
  const maxRedirects = options.maxRedirects ?? 5;
  const deadline = new Deadline(input, options.timeoutMs);
  try {
    return await fetchWithDeadline(input, options, maxRedirects, deadline);
  } finally {
    deadline.close();
  }
}

async function fetchWithDeadline(input: string, options: FetchOptions, maxRedirects: number, deadline: Deadline): Promise<FetchResult> {
  let url = validateUrl(input);
  const visited = new Set<string>();
  let redirects = 0;
  // A followed Location that movedUserinfoMask reads as hiding user information, as user_name:secret@host.example,
  // resolves into a path that holds the secret, and every later address keeps it. From that hop on the address is
  // named as its scheme and "//***/", in an error as in the result (the class of n1 of the independent rerun of
  // 2026-11-22, found in this fetch by reading it).
  // A typed --url of these shapes, as in http://host.example:8080\erik:secret@other.example/p, which the parser reads as
  // a host, a port and a path, is named the same way from the first request on (L1 of the ninth check). Another typed
  // address is named by the form that shows less, the typed or the parsed one (0.2.75, shownForEntry).
  let shown: string | null = movedUserinfoMask(input) !== null ? `${url.protocol}//***/` : shownForEntry(input, url.href);
  const named = (u: URL) => shown ?? maskUrl(u.href);
  for (;;) {
    if (visited.has(url.href)) throw new FetchError('redirect_loop', shown === null ? url.href : shown, `Redirect loop detected at ${named(url)}.`);
    visited.add(url.href);
    let address: { address: string; family: 4 | 6 };
    let res: Awaited<ReturnType<typeof requestOnce>>;
    try {
      try {
        address = await deadline.race(pickAddress(url.hostname, options));
      } catch (err) {
        if (err instanceof BlockedAddressError) throw new FetchError('blocked', url.href, err.message);
        throw err;
      }
      res = await deadline.race(requestOnce(url, address, options, deadline));
    } catch (err) {
      if (shown !== null && err instanceof FetchError) err.url = shown;
      throw err;
    }
    if (REDIRECT_STATUSES.has(res.status)) {
      const loc = locationText(res.headers['location']);
      // Both name the address after a hiding hop as shown, not as resolved (N1 of the eighth check).
      if (!loc) throw new FetchError('protocol', shown === null ? url.href : shown, `HTTP ${res.status} without a Location header.`);
      if (redirects >= maxRedirects) throw new FetchError('too_many_redirects', shown === null ? url.href : shown, `More than ${maxRedirects} redirects.`);
      let next: URL;
      try {
        next = new URL(loc, url);
      } catch {
        throw new FetchError('protocol', shown === null ? url.href : shown, `Invalid redirect target: ${movedUserinfoMask(loc) ?? maskUrl(loc)}`);
      }
      // Once an address is hidden, every later one is: a relative Location keeps its path, and a server can write the
      // text it was sent into any Location. The scheme is that of the address the redirect leads to (0.2.75).
      if (shown !== null || movedUserinfoMask(loc) !== null) shown = `${next.protocol}//***/`;
      try {
        url = validateUrl(next.href);
      } catch (err) {
        if (shown !== null && err instanceof FetchError) err.url = shown;
        throw err;
      }
      redirects++;
      continue;
    }
    const ct = res.contentType;
    return {
      requestedUrl: input,
      finalUrl: url.href,
      status: res.status,
      contentType: ct,
      body: decodeBody(res.body, ct),
      bytes: res.bytes,
      redirects,
      accept: options.accept,
      ...(shown !== null ? { shownFinalUrl: shown } : {}),
    };
  }
}
