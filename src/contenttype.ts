// The Content-Type of a response as a browser reads it: the Fetch standard's "extract a MIME type" over every
// Content-Type value, and the MIME Sniffing standard's "parse a MIME type". No Node.js import: the library entry
// reaches this file through run.ts. Every step reads the input once, forward.

export interface EffectiveType {
  /** type/subtype in lower case. */
  essence: string;
  /** The charset parameter as written, or null when the type has none. It can be the empty string (charset=""). */
  charset: string | null;
}

/** HTTP token code points. */
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** HTTP quoted-string token code points. */
const QUOTED_TOKEN = /^[\t\x20-\x7e\x80-\xff]*$/;

const isHttpSpace = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r';

/** Trimmed by index: an anchored "+$" expression takes quadratic time on a long inner run of spaces. */
function trim(s: string, isSpace: (c: string | undefined) => boolean): string {
  let a = 0;
  let b = s.length;
  while (a < b && isSpace(s[a])) a++;
  while (b > a && isSpace(s[b - 1])) b--;
  return s.slice(a, b);
}

/** The index after the quoted string that starts at `from`, and the text inside it with the escapes resolved. */
function quotedString(s: string, from: number): { end: number; value: string } {
  let j = from + 1;
  let value = '';
  while (j < s.length && s[j] !== '"') {
    if (s[j] === '\\' && j + 1 < s.length) j++;
    value += s[j++];
  }
  return { end: j < s.length ? j + 1 : j, value };
}

/** The Fetch standard's "get, decode, and split": a comma inside a quoted string does not separate values. */
function splitValues(header: string): string[] {
  const values: string[] = [];
  let start = 0;
  let i = 0;
  const isTabOrSpace = (c: string | undefined): boolean => c === ' ' || c === '\t';
  while (i < header.length) {
    if (header[i] === '"') i = quotedString(header, i).end;
    else if (header[i] === ',') {
      values.push(trim(header.slice(start, i), isTabOrSpace));
      start = ++i;
    } else i++;
  }
  values.push(trim(header.slice(start), isTabOrSpace));
  return values;
}

function parseMimeType(input: string): EffectiveType | null {
  const s = trim(input, isHttpSpace);
  const slash = s.indexOf('/');
  if (slash < 0) return null;
  let i = slash + 1;
  while (i < s.length && s[i] !== ';') i++;
  const type = s.slice(0, slash);
  // White space goes from the end of a subtype or a value only: "text/ html" is no type.
  const upTo = (from: number, to: number): string => {
    while (to > from && isHttpSpace(s[to - 1])) to--;
    return s.slice(from, to);
  };
  const subtype = upTo(slash + 1, i);
  if (!TOKEN.test(type) || !TOKEN.test(subtype)) return null;
  let charset: string | null = null;
  while (i < s.length) {
    i++; // past the ";"
    while (isHttpSpace(s[i])) i++;
    let j = i;
    while (j < s.length && s[j] !== ';' && s[j] !== '=') j++;
    const name = s.slice(i, j).toLowerCase();
    i = j;
    if (i >= s.length) break;
    if (s[i] === ';') continue;
    i++; // past the "="
    if (i >= s.length) break;
    let value: string;
    if (s[i] === '"') {
      const q = quotedString(s, i);
      value = q.value;
      i = q.end;
      // What follows the closing quote, up to the next ";", belongs to no parameter.
      while (i < s.length && s[i] !== ';') i++;
    } else {
      j = i;
      while (i < s.length && s[i] !== ';') i++;
      value = upTo(j, i);
      if (value === '') continue;
    }
    if (name === 'charset' && charset === null && QUOTED_TOKEN.test(value)) charset = value;
  }
  return { essence: `${type}/${subtype}`.toLowerCase(), charset };
}

/**
 * The effective type of a Content-Type header, or null when no value parses. `header` is every Content-Type line
 * joined with ", ", as Response.headers gives it. The last value that parses wins, a charset is carried over while
 * the essence stays the same, and "*\/*" is skipped. A browser reads it so; Node's headers object keeps the first line.
 */
export function effectiveType(header: string | null | undefined): EffectiveType | null {
  if (header === null || header === undefined) return null;
  let essence: string | null = null;
  let carried: string | null = null;
  let result: EffectiveType | null = null;
  for (const value of splitValues(header)) {
    const mime = parseMimeType(value);
    if (mime === null || mime.essence === '*/*') continue;
    if (mime.essence !== essence) {
      carried = mime.charset;
      essence = mime.essence;
    } else if (mime.charset === null) {
      mime.charset = carried;
    }
    result = mime;
  }
  return result;
}
