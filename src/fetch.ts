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
    throw new FetchError('protocol', input, `Only http and https URLs are fetched (got ${u.protocol}).`);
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

/** The charset parameter of a Content-Type value, lower-cased, or null. The parameters are read as the WHATWG MIME
 * parser reads them (0.2.51, F21 of the outside review of 2026-12-05): after the type and subtype, name=value pairs
 * separated by ";", a quoted value ending at its unescaped closing quote (a backslash escapes the next character), the
 * first non-empty charset wins. A "charset=" inside another parameter's quoted value is text of that value, not a
 * parameter: a server could otherwise show this tool a different encoding than a browser uses and hide content from
 * the comparison. A parameter is its own name (0.2.45, R21.3): x-charset=... is another parameter. */
function headerCharset(contentType: string | null): string | null {
  const s = contentType ?? '';
  let i = s.indexOf(';');
  while (i >= 0 && i < s.length) {
    i++; // past the ";"
    while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
    let j = i;
    while (j < s.length && s[j] !== ';' && s[j] !== '=') j++;
    if (j >= s.length || s[j] === ';') {
      // A name with no value is no parameter.
      i = j >= s.length ? -1 : j;
      continue;
    }
    const name = s.slice(i, j).toLowerCase();
    j++; // past the "="
    let value = '';
    if (s[j] === '"') {
      j++;
      while (j < s.length && s[j] !== '"') {
        if (s[j] === '\\' && j + 1 < s.length) j++;
        value += s[j++];
      }
      // What follows the closing quote, up to the next ";", belongs to no parameter.
      const semi = s.indexOf(';', j);
      i = semi < 0 ? -1 : semi;
    } else {
      const semi = s.indexOf(';', j);
      // ASCII white space only, as the MIME parser and the encoding lookup strip it: trim() also removed U+00A0, so
      // charset=<U+00A0>windows-1251 was read as windows-1251 where a browser finds no encoding (0.2.71, Strix deep run 2026-12-21).
      value = (semi < 0 ? s.slice(j) : s.slice(j, semi)).replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
      i = semi < 0 ? -1 : semi;
    }
    if (name === 'charset' && value !== '') return value.toLowerCase();
  }
  return null;
}

/** The encoding a HTML page declares in a meta element among its first 1024 bytes (the HTML standard's prescan). A
 * comment is skipped, and a declared UTF-16 is read as UTF-8, because a page that can be read this far as ASCII is not
 * UTF-16. */
function metaCharset(buf: Buffer): string | null {
  // A comment ends at the first > that two hyphens precede, and the two may be those of its own <!--, as in the prescan of
  // the HTML standard: <!--> and <!---> are whole comments. Up to 0.2.70 they ran on and hid a meta charset after them
  // (Strix deep run 2026-12-21).
  const head = buf.subarray(0, 1024).toString('latin1').replace(/<!--(?:>|->|[\s\S]*?(?:-->|$))/g, '');
  const start = /<meta(?=[\s/>])/gi;
  for (let s = start.exec(head); s !== null; s = start.exec(head)) {
    const { attrs, end } = metaAttributes(head, s.index + s[0].length);
    start.lastIndex = end;
    let label: string | null = null;
    const direct = attrs.get('charset');
    if (direct !== undefined) label = direct.trim().toLowerCase();
    else if (attrs.get('http-equiv')?.trim().toLowerCase() === 'content-type') {
      const m = /charset\s*=\s*["']?\s*([^\s"'>;/]+)/i.exec(attrs.get('content') ?? '');
      if (m) label = m[1]!.toLowerCase();
    }
    // Every label the runtime reads as UTF-16 (utf-16, ucs-2, unicode, csunicode, ...) is read as UTF-8, because a page
    // that can be read this far as ASCII is not UTF-16. Up to 0.2.44 only labels that began with "utf-16" were.
    const known = label ? decoderFor(label) : null;
    if (label && known) return known.encoding === 'utf-16le' || known.encoding === 'utf-16be' ? 'utf-8' : label;
  }
  return null;
}

/** The attributes of one meta start tag, read the way the HTML standard's prescan reads them: a tag ends at a ">" that
 * is outside quotes, a name is matched exactly (so data-charset is not charset), and the first occurrence of a name
 * wins. A value whose closing quote is missing is dropped. `from` is the position right after "<meta". */
function metaAttributes(head: string, from: number): { attrs: Map<string, string>; end: number } {
  const attrs = new Map<string, string>();
  const n = head.length;
  let i = from;
  for (;;) {
    while (i < n && /[\s/]/.test(head[i]!)) i++;
    if (i >= n) return { attrs, end: n };
    if (head[i] === '>') return { attrs, end: i + 1 };
    let name = '';
    if (head[i] === '=') name += head[i++];
    while (i < n && !/[\s/>=]/.test(head[i]!)) name += head[i++];
    while (i < n && /\s/.test(head[i]!)) i++;
    let value = '';
    let complete = true;
    if (head[i] === '=') {
      i++;
      while (i < n && /\s/.test(head[i]!)) i++;
      const q = head[i];
      if (q === '"' || q === "'") {
        const close = head.indexOf(q, i + 1);
        if (close < 0) {
          value = head.slice(i + 1);
          complete = false;
          i = n;
        } else {
          value = head.slice(i + 1, close);
          i = close + 1;
        }
      } else {
        while (i < n && !/[\s>]/.test(head[i]!)) value += head[i++];
      }
    }
    const key = name.toLowerCase();
    if (complete && !attrs.has(key)) attrs.set(key, value);
  }
}

/** HTML is decoded the way the HTML standard orders the evidence: a byte order mark, then the charset of the
 * Content-Type header, then the meta declaration, and UTF-8 when none of them names an encoding the runtime knows
 * (MP-18). The standard's own default is windows-1252; UTF-8 is this tool's default for pages that say nothing. */
function decodeHtml(buf: Buffer, contentType: string | null): string {
  const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? 'utf-8' : buf[0] === 0xff && buf[1] === 0xfe ? 'utf-16le' : buf[0] === 0xfe && buf[1] === 0xff ? 'utf-16be' : null;
  const fromBom = bom === null ? null : decoderFor(bom);
  if (fromBom) return fromBom.decode(buf);
  const header = headerCharset(contentType);
  const fromHeader = header === null ? null : decoderFor(header);
  if (fromHeader) return fromHeader.decode(buf);
  const meta = metaCharset(buf);
  const fromMeta = meta === null ? null : decoderFor(meta);
  return (fromMeta ?? new TextDecoder('utf-8')).decode(buf);
}

function decodeBody(buf: Buffer, contentType: string | null): string {
  const type = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
  if (type === 'text/html' || type === 'application/xhtml+xml') return decodeHtml(buf, contentType);
  const charset = headerCharset(contentType) ?? 'utf-8';
  try {
    return new TextDecoder(charset, { fatal: false }).decode(buf);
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
  body: Buffer;
  bytes: number;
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
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks), bytes });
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
    const ct = res.headers['content-type'] ?? null;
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
