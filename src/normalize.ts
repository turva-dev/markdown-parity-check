// Text normalization. Strict normalization preserves case, applies NFC, removes the characters in ZERO_WIDTH,
// maps the spaces in NBSP to a plain space and collapses whitespace. Loose normalization aligns blocks. The text key
// (textKey) classifies minor text differences (TEXT_MINOR_CHANGED): it keeps the marks and symbols that loose
// normalization drops, so a changed mark or symbol is a text change.

const NBSP = /[\u00a0\u2007\u202f]/g;
const WS = /[ \t\r\n\f\v]+/g;
// Zero width space, byte order mark and soft hyphen: invisible artefacts of editing and export. Up to 0.2.12 the
// zero width joiner and non-joiner went with them, and two texts that render differently, such as an emoji
// sequence with and without its joiner, compared equal (found by an outside review 2026-09-26). They stay in the
// strict text now, and JOINERS takes them out of the loose text, so a difference in them alone is a minor change.
const ZERO_WIDTH = /[\u200b\ufeff\u00ad]/g;
const JOINERS = /[\u200c\u200d]/g;

export function strictNormalize(text: string): string {
  return text
    .normalize('NFC')
    .replace(ZERO_WIDTH, '')
    .replace(NBSP, ' ')
    .replace(WS, ' ')
    .trim();
}

/** The folding the loose text and the text key share: joiners out, case folded, typographic quotes, dashes and the
 * ellipsis in their plain forms. */
function fold(text: string): string {
  return strictNormalize(text)
    .replace(JOINERS, '')
    .toLowerCase()
    // Map typographic quotes and dashes to plain forms, for alignment and for classifying minor text differences.
    .replace(/[\u2018\u2019\u201a\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\u2026/g, '...');
}

/** The key that aligns blocks: everything that is not a letter, a number or white space becomes a space, so two
 * blocks that differ in punctuation, marks or symbols still pair. */
export function looseNormalize(text: string): string {
  return fold(text)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Code points that render as nothing by default: variation selectors, the combining grapheme joiner, the word joiner
// and the like. They are not content, so a difference in them alone is not a text change.
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;

/** The key that classifies a text difference: the loose text, except that the marks (\p{M}) and the symbols (\p{S})
 * are kept, because a different vowel sign, check mark, arrow, comparison or plus sign shows the reader something
 * else. Only case, punctuation, typographic quotes and dashes, joiners and invisible code points stay minor
 * (MP-11). Two texts with the same key but different strict text are TEXT_MINOR_CHANGED; with different keys they
 * are TEXT_CHANGED. The key is not used for alignment. */
export function textKey(text: string): string {
  return fold(text)
    .replace(IGNORABLE, '')
    .replace(/[^\p{L}\p{N}\p{M}\p{S}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Code with every run of whitespace collapsed to one space, nothing else touched. Whitespace is the ASCII
 * whitespace characters and the Unicode space separators (\p{Zs}, which includes the no-break space). There is no
 * Unicode normalization and no removal of zero width characters. Two code blocks that are equal here differ only in whitespace or indentation;
 * a changed soft hyphen or a composed against a decomposed letter is a change of the code (0.2.22, found by an
 * outside review 2026-10-02). */
export function codeWhitespaceKey(code: string): string {
  return code.replace(/[\p{Zs}\t\r\n\f\v]+/gu, ' ').replace(/^ | $/g, '');
}

/** Code content: CRLF and CR line endings become LF and every trailing newline is removed; other whitespace is kept.
 * The trailing newlines are counted off from the end. The expression /\n+$/ that did this up to 0.2.38 starts a new
 * scan at every newline of a long run and takes time quadratic in its length. */
export function normalizeCode(code: string): string {
  const text = code.replace(/\r\n?/g, '\n');
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0x0a) end--;
  return end === text.length ? text : text.slice(0, end);
}

// Terminal control characters (ANSI escape sequences, C0 and C1 controls), the Unicode bidi controls, the line and
// paragraph separators and the tag characters reach a text report unescaped if a
// compared page or an argument carries one. --format json is safe only in part on its own: JSON.stringify escapes
// the C0 controls (U+0000 to U+001F) and lone surrogates, and leaves U+007F, the C1 controls and the bidi controls
// literal. It is safe in practice because renderJson sends every string value through redactText first, so this
// strip covers the JSON output as well. Tab, newline and carriage return are kept: they are ordinary formatting, and by the
// time most report text reaches this point strictNormalize has already collapsed them to a single space anyway.
// C1 controls (U+0080 to U+009F) include the single-byte CSI (U+009B), which some terminals read as an escape. The bidi
// controls (U+202A to U+202E and U+2066 to U+2069) reorder the text a reader sees, so a quoted excerpt could read
// differently in a report than in the page. Both ranges match the hosted validator's stripControls(stripBidi()).
// Since 0.2.39 the left-to-right and right-to-left marks and the Arabic letter mark (U+200E, U+200F, U+061C) go too,
// as the comment above said the bidi controls did, and so do U+2028 and U+2029, which some viewers read as a line
// break, and the tag characters (U+E0000 to U+E007F), which no reader sees and a program reading the report can. The
// zero width joiner and non-joiner and the variation selectors stay: emoji and several scripts need them.
const CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028\u2029\u202A-\u202E\u2066-\u2069\u{e0000}-\u{e007f}]/gu;

/** Removes the escape character (which starts an ANSI escape sequence), the other C0 and C1 controls and the Unicode
 * bidi controls from a value that may come from a compared page or a raw argument, so a plain --format text report
 * cannot replay them at the terminal (0.2.16, found by an outside review 2026-09-28). The printable rest of an escape
 * sequence, such as the "[2J" of ESC [ 2 J, stays as inert text. */
export function stripControlChars(text: string): string {
  return text.replace(CONTROL_CHARS, '');
}

// A numeric token: optional sign (ASCII hyphen, Unicode minus or plus) that is not preceded by a letter
// or digit (so the "-09" in 2026-09-10 is a separator, not a sign), digits of any script (\p{Nd}, so Arabic-Indic
// and fullwidth digits carry a sign too, MP-12) with inner separators (decimal, thousands, date, time, version),
// optional percent or currency sign on either side. A sign directly in front of a currency symbol (-€120, -$50,
// U+2212 then $50) is the sign of the amount and part of the token, as it is when the symbol stands behind the number
// (0.2.45, R4.1 of the 2026-12-01 review: up to 0.2.44 the token began at the symbol and the sign was dropped).
const NUMBER_RE = /(?<![\p{L}\p{N}])(?:[-\u2212+]?[€$£]\s?)?[-\u2212+]?\p{Nd}+(?:[.,:\/\-\u2010-\u2015\u2212]\p{Nd}+)*\s?(?:%|€|\$|£)?/gu;

/** Extracts numeric tokens (prices, percentages, dates, versions, signed values) in source order. */
export function extractNumbers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(NUMBER_RE)) {
    // Dash variants (hyphen, en dash, em dash, Unicode minus) are one separator or sign character.
    out.push(m[0].replace(/\s+/g, '').replace(/[\u2010-\u2015\u2212]/g, '-'));
  }
  return out;
}

/** Report excerpt: URLs inside the text are masked BEFORE truncation, so a cut query value cannot leak. The text goes
 * through displayText, so it is masked before its white space is collapsed as well as after. */
export function excerpt(text: string, max = 80): string {
  return cutText(displayText(text), max);
}

/** The text cut to max characters with an ellipsis. A cut never splits a surrogate pair: a lone high surrogate showed
 * as a replacement character in the text report (L50 of the outside review of 2026-12-05). */
function cutText(t: string, max: number): string {
  if (t.length <= max) return t;
  let end = max - 1;
  const last = t.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return t.slice(0, end) + '\u2026';
}

/**
 * The display cleanup of a raw text that a report shows: the white space inside a credential is removed from the raw
 * text by dropAuthorityControls, then the text is normalized, then masked. Every excerpt goes through it before it is
 * cut. A text built for display from a raw text must reach it raw, or keep a shown text made by shownNormalize: a
 * tab, a line break, U+2028 or U+2029 after the colon of "https://user:<tab>secret@host/p" that strictNormalize has
 * already turned into a plain space reads as prose, and the password reached a report (findings F5, F29, F37, F40 and
 * F44 of the outside review of 2026-12-05). The tab after the colon of a scheme-less "user:<tab>secret@host/p" is
 * removed here too, as shownNormalize does for a paragraph, so a code block, a front matter value and a raw HTML block
 * are shown masked like the paragraph (0.2.59, n15 and n51 of the review of 2026-12-10). Display only.
 */
export function displayText(raw: string): string {
  // The user information the authority rules read on the raw text is masked first: after dropAuthorityControls a tab that
  // stood right after the colon is gone and a plain space that followed it reads as prose ("https://user:<tab> pw@host/p",
  // 0.2.59, QA of the fixes of 2026-12-10), where the raw text, as redactText reads it, hides the password.
  return redactText(strictNormalize(dropColonTabs(dropAuthorityControls(maskTabbedUserinfo(raw)))));
}

/** The text of a display that is built from parts, as an excerpt shows it. The parts join with a space, which reads as the
 * end of a word, but GFM cuts "postgres://user:secret@host/db" into a text, an e-mail address and a text, and a user
 * information split by an element ("https://user:" and a span that holds the password) reads as prose when the parts join
 * with a space, so the password reached the excerpt (0.2.59, n52 of the review of 2026-12-10). When the parts joined
 * without a separator hide more user information than the parts joined with a space, that reading is the one shown. The
 * result is raw text for excerpt, which masks it. Display only. */
export function displayJoin(parts: readonly string[]): string {
  const n = parts.length;
  if (n < 2 || !parts.some((p) => p.includes('@'))) return parts.join(' ');
  // What a paragraph with the same text would show: only a reading that displayText itself masks counts, so "Bob" and
  // ":bob@corp.com" in two elements are read as a paragraph reads "Bob:bob@corp.com", which it shows.
  // A mask counts, and so does an at sign that the display dropped together with its user information.
  const ats = (s: string): number => s.split('@').length - 1;
  const hidden = (t: string): number => {
    const shown = displayText(t);
    return maskCount(shown) - maskCount(t) + ats(t) - ats(shown);
  };
  // A chain is a run of parts that follow one another with no white space at their boundaries: a paragraph with the same text
  // reads it as one piece, so the chain is joined without a space when that reading hides user information that the space
  // reading does not, and the boundaries it does not need keep the space (0.2.59, QA of the fixes of 2026-12-10: "l" and
  // "key: value" must not become "lkey: value", and "me" and ":jane@example.com" read as the paragraph "me:jane@example.com").
  const joins = (i: number): boolean => parts[i] !== '' && parts[i + 1] !== '' && !/\s$/u.test(parts[i]!) && !/^\s/u.test(parts[i + 1]!);
  const glued: boolean[] = new Array<boolean>(n - 1).fill(false);
  // The tags of a chain that was joined are left out of the excerpt: the slash of a closing tag would end the address that the
  // joined text hides, and a tag of a footnote is markup noise, not text the page shows.
  const dropped: boolean[] = new Array<boolean>(n).fill(false);
  // The reading of a chain leaves out the parts that are a tag ("<b>", "</b>"): a paragraph has no tag in it, and the slash of
  // a closing tag must not make "Bob</b>:bob@corp.com" read as an address. A tag between two parts joins them only when both
  // of its boundaries are joined.
  const isTag = (p: string): boolean => /^<\/?[A-Za-z][^<>]*>$/u.test(p);
  const readText = (from: number, to: number, all: boolean | null, reading = true): string => {
    let t = '';
    let first = true;
    let g = true;
    for (let j = from; j <= to; j++) {
      if (j > from) g = g && (all === null ? glued[j - 1]! : all);
      if (isTag(parts[j]!) && (reading || dropped[j]!)) continue;
      t += first ? parts[j]! : (g ? '' : ' ') + parts[j]!;
      first = false;
      g = true;
    }
    return t;
  };
  for (let i = 0; i < n - 1; ) {
    if (!joins(i)) {
      i++;
      continue;
    }
    let to = i;
    while (to < n - 1 && joins(to)) to++;
    if (parts.slice(i, to + 1).some((p) => p.includes('@'))) {
      const goal = hidden(readText(i, to, true));
      if (goal > hidden(readText(i, to, false))) {
        for (let k = i; k < to; k++) glued[k] = true;
        // Each boundary the reading does not need goes back to a space, in chains short enough to try them.
        if (to - i <= 64) {
          for (let k = i; k < to; k++) {
            glued[k] = false;
            if (hidden(readText(i, to, null)) < goal) glued[k] = true;
          }
        }
        for (let j = i; j <= to; j++) if (isTag(parts[j]!)) dropped[j] = true;
      }
    }
    i = to;
  }
  return readText(0, n - 1, null, false);
}

// The named character references that stand for an ASCII punctuation mark of an address. A numeric reference is decoded
// whatever its mark. The full table of HTML is not carried: these are the names a written-out address uses.
const PUNCTUATION_REFERENCES: Record<string, string> = {
  colon: ':', sol: '/', bsol: '\\', commat: '@', period: '.', num: '#', quest: '?', equals: '=', amp: '&', lpar: '(', rpar: ')',
  excl: '!', comma: ',', semi: ';', plus: '+', percnt: '%', ast: '*', lowbar: '_', lsqb: '[', rsqb: ']', tab: '\t', newline: '\n',
  quot: '"', apos: "'", lt: '<', gt: '>', dollar: '$', hyphen: '-', dash: '-',
};

/** The text with its numeric character references and the named ones of PUNCTUATION_REFERENCES decoded, for the reading of
 * an address that a Markdown source writes with references (0.2.59, n54 of the review of 2026-12-10). A reference it does
 * not know stays as written. */
export function decodeBasicReferences(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z]{2,10}));/g, (whole, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name !== undefined) return Object.hasOwn(PUNCTUATION_REFERENCES, name) ? PUNCTUATION_REFERENCES[name]! : whole;
    const code = dec !== undefined ? parseInt(dec, 10) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

// URL-like runs inside free text: absolute URLs, www. hosts, and root-relative paths that carry a query
// or fragment. Only the query values and the fragment are rewritten; other text is left untouched.
//
// Up to 0.2.1 this was one regular expression, kept in test/linear.test.ts as the reference. Its time was
// quadratic in the length of a run without whitespace (CodeQL js/polynomial-redos; 80 000 characters took
// seconds), and the text comes from the compared page. Every alternative of that expression ends where the
// run of characters other than whitespace and < > " ' ( ) ends, so a run holds at most one match, and the
// match starts at the leftmost position where any alternative can start. urlStart finds that position
// with a few linear scans of the run, and the test compares the two on random input.
const RUN = /[^\s<>"'()]+/gu;
const TRAIL = '.,;:!?';

// Character tests with the old expression's i and u flags, under which \w and [a-z] also match U+017F and
// U+212A, because they case-fold to s and k.
const isLetter = (c: number) => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x17f || c === 0x212a;
const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
const isWord = (c: number) => isLetter(c) || isDigit(c) || c === 0x5f;
const isSchemeChar = (c: number) => isLetter(c) || isDigit(c) || c === 0x2b || c === 0x2e || c === 0x2d; // [a-z0-9+.-]
const isParamChar = (c: number) => isWord(c) || c === 0x25 || c === 0x2e || c === 0x2d; // [\w%.-]
const isW = (c: number) => c === 0x57 || c === 0x77;

/** Start of the URL-like match in the run t[s, e), or -1 when the run holds none. */
function urlStart(t: string, s: number, e: number): number {
  // [^\s<>"'()]*\?[\w%.-]+=  A query parameter anywhere in the run makes the whole run the match.
  for (let q = s; q < e; q++) {
    if (t.charCodeAt(q) !== 0x3f) continue;
    let k = q + 1;
    while (k < e && isParamChar(t.charCodeAt(k))) k++;
    if (k > q + 1 && k < e && t.charCodeAt(k) === 0x3d) return s;
    q = k - 1;
  }
  let best = -1;
  // [a-z][a-z0-9+.-]*:\/\/[^\s<>"'()]+  The first letter of a scheme run that is followed by :// and at
  // least one more character.
  for (let j = s; j < e; ) {
    if (!isSchemeChar(t.charCodeAt(j))) {
      j++;
      continue;
    }
    let letter = -1;
    let b = j;
    while (b < e && isSchemeChar(t.charCodeAt(b))) {
      if (letter < 0 && isLetter(t.charCodeAt(b))) letter = b;
      b++;
    }
    if (letter >= 0 && b + 3 < e && t.startsWith('://', b)) {
      best = letter;
      break;
    }
    j = b;
  }
  // www\.[^\s<>"'()]+
  for (let p = s; p + 4 < e && (best < 0 || p < best); p++) {
    if (isW(t.charCodeAt(p)) && isW(t.charCodeAt(p + 1)) && isW(t.charCodeAt(p + 2)) && t.charCodeAt(p + 3) === 0x2e) {
      best = p;
      break;
    }
  }
  // (?<![\w.-])(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|(?:[\w-]+\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+))(?::\d+)?(?:[\/\\]|#(?=...=))
  // A bare host name followed by a path (0.2.39): dotted labels that end in a letters-only label of two or more
  // characters or in an xn-- label, a dotted IPv4 address or localhost, then an optional port, then a slash or a
  // backslash, or a fragment with an equals sign somewhere after it. The host is not glued to a word, dot or hyphen
  // before it. A query value or fragment of such an address, example.com/cb#access_token=..., reached a report
  // unmasked; rewriteBareHost hides a query or a fragment of such an address only when it holds an equals sign. A
  // file name, a version number and an abbreviation have no such ending, and a fragment without an equals
  // sign after a host that has no slash, as in README.md#section, is prose.
  const host = bareHostStart(t, s, e);
  if (host >= 0 && (best < 0 || host < best)) best = host;
  // (?<![\w/])\/[^\s<>"'()]*[?#][^\s<>"'()]*  The first '/' that does not follow a word character or '/',
  // when a '?' or '#' comes after it in the run.
  let lastQueryOrHash = -1;
  for (let r = e - 1; r > s; r--) {
    const c = t.charCodeAt(r);
    if (c === 0x3f || c === 0x23) {
      lastQueryOrHash = r;
      break;
    }
  }
  for (let p = s; p < lastQueryOrHash && (best < 0 || p < best); p++) {
    if (t.charCodeAt(p) !== 0x2f) continue;
    const before = p > 0 ? t.charCodeAt(p - 1) : -1;
    if (before === 0x2f || isWord(before)) continue;
    best = p;
    break;
  }
  // [\/\\]{2}[^\s<>"'()\/\\?#]*@  An authority that carries user information (0.2.10): the first pair of
  // slashes or backslashes whose authority, up to the next / \ ? or #, holds an '@'. Without it
  // //user:secret@host/path passed through a report unmasked, because no other alternative reads a run without
  // a scheme, query or fragment, and neither did https:\\user:secret@host, because the scheme alternative wants
  // "://". A failed candidate is scanned only to its own delimiter, so the scans do not overlap.
  const isSep = (c: number) => c === 0x2f || c === 0x5c;
  for (let p = s; p + 2 < e && (best < 0 || p < best); p++) {
    if (!isSep(t.charCodeAt(p)) || !isSep(t.charCodeAt(p + 1))) continue;
    let k = p + 2;
    while (k < e) {
      const c = t.charCodeAt(k);
      if (c === 0x2f || c === 0x5c || c === 0x3f || c === 0x23 || c === 0x40) break;
      k++;
    }
    if (k < e && t.charCodeAt(k) === 0x40) {
      best = p;
      break;
    }
    if (k > p + 2) p = k - 1;
  }
  // (?:https?|ftp|wss?|file):[\/\\]*[^\s<>"'()\/\\?#@]*@  A special scheme whose authority carries user information,
  // behind any number of slashes or backslashes, none included (0.2.12). The URL parser reads an authority after a
  // special scheme whatever the separators, so https:user:secret@host and https:\user:secret@host carry user
  // information just as https://user:secret@host does, and both passed a report unmasked, the first also as a GFM
  // email link (found by an independent review before 0.2.12 was released). A failed candidate found no '@' before
  // its delimiter, so a later candidate can succeed only when its colon sits right before that delimiter and the
  // delimiter is its separator: the search goes on from at most the length of "https:" before the delimiter, and
  // each position is scanned a bounded number of times.
  for (let p = s; p < e && (best < 0 || p < best); p++) {
    const n = specialSchemeLength(t, p, e);
    if (n < 0) continue;
    let k = p + n + 1;
    while (k < e && isSep(t.charCodeAt(k))) k++;
    while (k < e) {
      const c = t.charCodeAt(k);
      if (c === 0x2f || c === 0x5c || c === 0x3f || c === 0x23 || c === 0x40) break;
      k++;
    }
    if (k < e && t.charCodeAt(k) === 0x40) {
      best = p;
      break;
    }
    p = Math.max(p, k - 7);
  }
  return best;
}

/** Start of the first bare host name with a path in the run t[s, e), or -1. A chain of labels is read once from its
 * first character, so the scan is linear: the position of the last equals sign of the run is found once, so a fragment
 * is not rescanned for each chain before it. */
function bareHostStart(t: string, s: number, e: number): number {
  const isLabelChar = (c: number) => isLetter(c) || isDigit(c) || c === 0x2d || c === 0x5f;
  let lastEquals = e - 1;
  while (lastEquals >= s && t.charCodeAt(lastEquals) !== 0x3d) lastEquals--;
  // Whether a query of plain characters without a value stands at k in front of a fragment that holds one, as in
  // example.com?flag#access_token=... (0.3.1). With any other character in it the query can hold an address of its own.
  const valuedPastFlag = (k: number): boolean => {
    let q = k + 1;
    while (q < lastEquals && (isLabelChar(t.charCodeAt(q)) || t.charCodeAt(q) === 0x26 || t.charCodeAt(q) === 0x2e)) q++;
    return q < lastEquals && t.charCodeAt(q) === 0x23;
  };
  let i = s;
  while (i < e) {
    const before = i > 0 ? t.charCodeAt(i - 1) : -1;
    const c = t.charCodeAt(i);
    if (!isLabelChar(c) || (i > s && (isWord(before) || before === 0x2e || before === 0x2d))) {
      i++;
      continue;
    }
    // One chain of labels starting at i.
    let j = i;
    let labels = 0;
    let lastStart = i;
    for (;;) {
      lastStart = j;
      while (j < e && isLabelChar(t.charCodeAt(j))) j++;
      labels++;
      if (j + 1 < e && t.charCodeAt(j) === 0x2e && isLabelChar(t.charCodeAt(j + 1))) j++;
      else break;
    }
    let tld = j - lastStart >= 2;
    for (let k = lastStart; tld && k < j; k++) if (!isLetter(t.charCodeAt(k))) tld = false;
    if (!tld && j - lastStart >= 5) {
      // A punycode label, xn-- and then letters, digits and hyphens.
      const fold = (c: number) => (c >= 0x41 && c <= 0x5a ? c + 0x20 : c);
      tld = fold(t.charCodeAt(lastStart)) === 0x78 && fold(t.charCodeAt(lastStart + 1)) === 0x6e && t.charCodeAt(lastStart + 2) === 0x2d && t.charCodeAt(lastStart + 3) === 0x2d;
      for (let k = lastStart + 4; tld && k < j; k++) if (t.charCodeAt(k) === 0x5f) tld = false;
    }
    let host = labels >= 2 && tld;
    if (!host && labels === 4) {
      // A dotted IPv4 address: four labels of one to three digits.
      host = true;
      for (let k = i, len = 0; host && k <= j; k++) {
        if (k === j || t.charCodeAt(k) === 0x2e) {
          if (len < 1 || len > 3) host = false;
          len = 0;
        } else if (isDigit(t.charCodeAt(k))) len++;
        else host = false;
      }
    }
    if (!host && labels === 1 && j - i === 9) {
      // localhost, in any case.
      host = true;
      for (let k = 0; host && k < 9; k++) {
        const c = t.charCodeAt(i + k);
        const f = c === 0x17f ? 0x73 : c >= 0x41 && c <= 0x5a ? c + 0x20 : c;
        host = f === 'localhost'.charCodeAt(k);
      }
    }
    let k = j;
    if (k < e && t.charCodeAt(k) === 0x3a) {
      k++;
      const digits = k;
      while (k < e && isDigit(t.charCodeAt(k))) k++;
      if (k === digits) k = j;
    }
    if (host && k < e) {
      const c = t.charCodeAt(k);
      if (c === 0x2f || c === 0x5c || (c === 0x23 && lastEquals > k) || (c === 0x3f && valuedPastFlag(k))) return i;
    }
    i = j > i ? j : i + 1;
  }
  return -1;
}

const SPECIAL_SCHEME_NAMES = ['https', 'http', 'ftp', 'wss', 'ws', 'file'];

/** Length of the special scheme name at t[p] when a colon follows it, else -1. Letters compare with the old
 * expression's i and u flags, under which U+017F matches s. */
function specialSchemeLength(t: string, p: number, e: number): number {
  const fold = (c: number) => (c === 0x17f ? 0x73 : c >= 0x41 && c <= 0x5a ? c + 0x20 : c);
  for (const name of SPECIAL_SCHEME_NAMES) {
    if (p + name.length >= e || t.charCodeAt(p + name.length) !== 0x3a) continue;
    let ok = true;
    for (let i = 0; i < name.length && ok; i++) ok = fold(t.charCodeAt(p + i)) === name.charCodeAt(i);
    if (ok) return name.length;
  }
  return -1;
}

// The rest of the token after a URL-like run. A run ends at ( ) " and ', but a URL can carry all four, so once a
// URL has started it goes on to the next whitespace, < or >. Up to 0.2.11 the URL ended at the run, and a query
// value such as ?token=(4711) left the parenthesis and the digits outside the mask, where the report showed them
// as text and as a changed number (found by an outside review 2026-09-26). Text glued to a query value without a
// space, such as the 's of ?x=1's, is part of the value to the URL parser too, and is masked with it.
const TOKEN_TAIL = /[^\s<>]*/uy;

/** End of the URL that starts at p inside the token t[p, t): trailing sentence punctuation, quotes and closing
 * parentheses that have no opening one inside the URL are left outside it. One pass, so the scan stays linear. */
function urlEnd(text: string, p: number, t: number): number {
  let open = 0;
  let close = 0;
  for (let k = p; k < t; k++) {
    const c = text.charCodeAt(k);
    if (c === 0x28) open++;
    else if (c === 0x29) close++;
  }
  let end = t;
  while (end > p) {
    const c = text[end - 1]!;
    if (TRAIL.includes(c) || c === '"' || c === "'") end--;
    else if (c === ')' && close > open) {
      close--;
      end--;
    } else break;
  }
  return end;
}

/** End of the token whose run ends at e: the run end moved forward over TOKEN_TAIL. */
function tokenEnd(text: string, e: number): number {
  TOKEN_TAIL.lastIndex = e;
  const m = TOKEN_TAIL.exec(text);
  return e + (m ? m[0].length : 0);
}

/** Whether the URL-like match at p in the run t[s, e) is a bare host with a path: a match that starts at a host name
 * and not at a scheme, "www.", slashes or a path. */
function isBareHostMatch(t: string, s: number, e: number, p: number): boolean {
  if (bareHostStart(t, s, e) !== p) return false;
  const w = (c: number) => (c === 0x57 || c === 0x77 ? 1 : 0);
  return !(p + 3 < e && w(t.charCodeAt(p)) && w(t.charCodeAt(p + 1)) && w(t.charCodeAt(p + 2)) && t.charCodeAt(p + 3) === 0x2e);
}

/** The rewrite of a bare host with a path, such as example.com/docs/guide#step-3 (0.2.39). Its query and its fragment
 * are hidden only when they carry a value, an equals sign, as in example.com/cb#access_token=... and
 * example.com/cb?t=...: an anchor, a line number and a query without a value are shown as they are, because a page
 * that differs in one of them must show the difference. The path is never hidden. */
function rewriteBareHost(url: string, rewrite: (url: string) => string): string {
  const hashAt = url.indexOf('#');
  const fragment = hashAt < 0 ? '' : url.slice(hashAt);
  const head = hashAt < 0 ? url : url.slice(0, hashAt);
  const q = head.indexOf('?');
  const queryHasValue = q >= 0 && head.indexOf('=', q) >= 0;
  const hideFragment = fragment.includes('=');
  if (!queryHasValue && !hideFragment) return url;
  return (queryHasValue ? rewrite(head) : head) + (hideFragment ? '' : fragment);
}

/** Rewrites the URL-like part of every run in a piece of text and leaves the rest untouched. */
function rewriteUrlRuns(text: string, rewrite: (url: string) => string): string {
  let out = '';
  let done = 0;
  // The end of the token the loop is in: a token that holds many URLs is measured once, not once per URL.
  let tokenStop = -1;
  // The last equals sign of that token.
  let lastEquals = -1;
  // The run where the loop resumes after a split at "(" (F56 below). The token passes of redactText read only whole
  // white-space tokens, so they never saw the address that opens there, and a moved user information such as
  // x:https:\u:secret@host/?a=b kept its password (0.2.50, fuzz of 2026-12-06). That address is read for one first.
  let splitAt = -1;
  const runs = new RegExp(RUN.source, RUN.flags);
  for (let run = runs.exec(text); run !== null; run = runs.exec(text)) {
    const s = run.index;
    const e = s + run[0].length;
    const p = urlStart(text, s, e);
    if (p < 0) continue;
    if (s >= tokenStop) {
      tokenStop = tokenEnd(text, e);
      lastEquals = tokenStop - 1;
      while (lastEquals >= s && text.charCodeAt(lastEquals) !== 0x3d) lastEquals--;
    }
    const t = tokenStop;
    // A URL whose first run holds no query and no fragment ends where the next URL of the token starts (0.2.50, F56 of the
    // outside review of 2026-12-05): "example.com/a(https://site.example/cb#secret)" was one URL that the rule for a bare host
    // read, and the address inside the parenthesis was never read as an address of its own. With a query or a fragment in the
    // first run the rest of the token stays part of its value, as before. The look-ahead reads each later run of the
    // token once, and the loop resumes at the run where it stopped, so the scan stays linear.
    let cut = t;
    let resumeAt = t;
    const hasTail = /[?#]/.test(text.slice(p, e));
    // A bare host shows its anchor and a query without a value, so the address that a quote or a parenthesis sets apart
    // from it is an address of its own, wherever that stands: in ["example.com/a","https://site.example/cb#secret"] the
    // fragment of the second one was shown (0.3.1). When the bare host has a query or an anchor and an equals sign stands
    // anywhere behind it in the token, the second address may be a value of it. The token is then one address, as up to
    // 0.3.0, and all of its query values and its fragment are hidden.
    const bareHost = isBareHostMatch(text, s, e, p);
    let second = false;
    if (!hasTail || bareHost) {
      const look = new RegExp(RUN.source, RUN.flags);
      look.lastIndex = e;
      for (let r = look.exec(text); r !== null && r.index < t; r = look.exec(text)) {
        // Behind a URL with a scheme only an address that opens right after a "(" counts: the rest of a token is otherwise
        // part of the value in front of it.
        const opens = !hasTail && r.index > 0 && text.charCodeAt(r.index - 1) === 0x28;
        if (!opens && (!bareHost || second)) continue;
        const p2 = urlStart(text, r.index, r.index + r[0].length);
        if (p2 >= 0 && !opens) {
          const tailAt = text.slice(p, p2).search(/[?#]/);
          second = tailAt >= 0 && lastEquals > p + tailAt;
          if (second && hasTail) break;
          if (second) continue;
        }
        if (p2 >= 0) {
          cut = p2;
          resumeAt = r.index;
          break;
        }
      }
    }
    const end = urlEnd(text, p, cut);
    const url = text.slice(p, end);
    const moved = s === splitAt ? movedUserinfoMask(url) : null;
    let shown = moved ?? (bareHost && !second ? rewriteBareHost(url, rewrite) : rewrite(url));

    if (moved === null && s === splitAt) {
      // 0.2.49 read the address after the "(" as part of the path in front of it. The URL parser turns a backslash
      // there into a slash, so s:\\name@?a=b came out as s://name@?a=***, which the last pass of redactText masks.
      // That reading is kept when it hides more after that pass, so the split never shows what one URL hid (fuzz of
      // 2026-12-06: http://e/(s:\\name@?a=b and http://e/(DOMAIN\xhttps:\/u:secret@host/a?a=b).
      const asPath = pathReading(url, rewrite);
      if (asPath !== null && maskCount(maskAuthorityUserinfo(asPath, true)) > maskCount(maskAuthorityUserinfo(shown, true))) shown = asPath;
    }
    out += text.slice(done, p) + shown + text.slice(end, cut);
    done = cut;
    splitAt = cut < t ? resumeAt : -1;
    runs.lastIndex = resumeAt;
  }
  return out + text.slice(done);
}


// The prefix under which pathReading reads an address as the path of another URL.
const PATH_READING_PREFIX = 'http://h.invalid/(';

/** The rewrite of url read as the path after a "(" of an http URL, as 0.2.49 read a second address in one token, or
 * null when the rewrite does not keep the prefix as written. */
function pathReading(url: string, rewrite: (url: string) => string): string | null {
  const r = rewrite(PATH_READING_PREFIX + url);
  return r.startsWith(PATH_READING_PREFIX) ? r.slice(PATH_READING_PREFIX.length) : null;
}

/** How many masks (***) a piece of text holds. */
function maskCount(s: string): number {
  let n = 0;
  for (let i = s.indexOf('***'); i >= 0; i = s.indexOf('***', i + 3)) n++;
  return n;
}

// How far insideHiddenUrlPart reads the token around a position. A longer token counts as hidden.
const HIDDEN_SCAN = 4096;

// A userinfo wrapped in parentheses right after "scheme://", such as scheme://(name):secret@host, is not a
// URL-like run under RUN above, because "(" and ")" split runs there: "scheme://", the parenthesized name and
// the rest starting at the colon become three separate runs, and none of them alone looks like a URL with user
// information (found by an outside review 2026-09-28).
//
// Fail-closed (found by an outside review 2026-09-28): up to here the whole shape (scheme, name, secret and the
// closing "@") was one regex whose name and secret each carried a fixed quantifier cap (256 and 1024 characters).
// A name or secret one character longer than its own cap made the regex fail to match at that position at all, so
// the userinfo reached a report completely unmasked instead of masked, the opposite of what a redaction function
// should do when it cannot tell how long something is. nextParenUserinfo below finds the fixed "scheme://(" start
// with a small bounded regex (the scheme name itself is capped at 32 characters, which no real scheme name
// approaches) and then reads the name and the secret by hand with indexOf, inside PAREN_USERINFO_SCAN characters
// of that point: a name or secret near the old 256/1024 limits, or well past them, is found and masked all the
// same, as long as its closing ")" or its "@" sits within that window. When the secret's end cannot be found that
// way either (no "@" and no other stopping character before the window runs out), the match is still made and
// masked through the end of the window, because not knowing where a credential ends is a reason to mask more of
// it, not less. This keeps the scan linear in the length of the text: each "(" is looked at once, and the work
// done for it is bounded by PAREN_USERINFO_SCAN regardless of how long the rest of the text is, the same trade-off
// HIDDEN_SCAN below already makes for the same class of problem.
const PAREN_USERINFO_START = /\b([a-z][a-z0-9+.-]{0,31}):\/\/\(/giu;
const PAREN_USERINFO_SCAN = HIDDEN_SCAN;
// How far past a position a match that STARTS before that position can read. The scheme is at most 32 characters
// and "://(" is 4, so nameStart is at most 35 past that position. The ")" must be followed by ":" inside
// the name window, so secretStart is at most nameStart + PAREN_USERINFO_SCAN, and the secret window ends at most
// PAREN_USERINFO_SCAN after that. 36 + 2 * PAREN_USERINFO_SCAN covers all three with one character to spare.
const PAREN_USERINFO_MATCH_SPAN = 36 + 2 * PAREN_USERINFO_SCAN;

interface ParenUserinfoMatch {
  /** Start of the whole match, at the first character of the scheme name. */
  start: number;
  scheme: string;
  /** Start of the parenthesized name, right after "(". */
  nameStart: number;
  /** Start of the secret, right after "):". */
  secretStart: number;
  /** End of the secret: the "@" when one was found, otherwise the bound where the search gave up. */
  secretEnd: number;
  /** One past the match: an "@" that ends it, or secretEnd itself when there was no "@" to include. */
  end: number;
}

/** Finds the next "scheme://(name):secret@" match at or after `from`. See the fail-closed rationale above. */
function nextParenUserinfo(text: string, from: number): ParenUserinfoMatch | null {
  const re = new RegExp(PAREN_USERINFO_START.source, PAREN_USERINFO_START.flags);
  re.lastIndex = from;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const nameStart = m.index + m[0].length;
    const nameWindowEnd = Math.min(text.length, nameStart + PAREN_USERINFO_SCAN);
    const nameWindow = text.slice(nameStart, nameWindowEnd);
    const close = nameWindow.indexOf(')');
    const stop = nameWindow.search(/[\s(]/);
    if (close < 0 && stop < 0 && nameWindowEnd - nameStart === PAREN_USERINFO_SCAN) {
      // The name is longer than the window and has no ")" and no stopping character in it, so its end cannot be
      // found. A secret may follow it, so this is masked fail-closed too: from the "(" through the next "@", or
      // through the end of the token (the next whitespace, angle bracket or quote, else the end of the text) when
      // there is no "@". The match is consumed, so the scan stays linear (0.2.37).
      const stopRe = /[@\s<>"']/g;
      stopRe.lastIndex = nameWindowEnd;
      const tailMatch = stopRe.exec(text);
      const atTail = tailMatch !== null && tailMatch[0] === '@';
      const secretEnd = tailMatch === null ? text.length : tailMatch.index;
      return { start: m.index, scheme: m[1]!, nameStart, secretStart: nameWindowEnd, secretEnd, end: atTail ? secretEnd + 1 : secretEnd };
    }
    if (close < 0 || (stop >= 0 && stop < close) || text[nameStart + close + 1] !== ':') {
      // No well-formed "):" landmark within the window: this "(" is not the shape we mask, so it is left as it is
      // and the search resumes right after it, not from the start again.
      re.lastIndex = nameStart;
      continue;
    }
    const secretStart = nameStart + close + 2;
    const secretWindowEnd = Math.min(text.length, secretStart + PAREN_USERINFO_SCAN);
    const secretWindow = text.slice(secretStart, secretWindowEnd);
    // Once the "):" landmark is found, this is the dangerous shape, so the secret is always masked from here on,
    // through an "@", another character that could not be part of it, or the scan bound itself (fail-closed).
    const stopChar = secretWindow.search(/[@\s()<>"']/);
    const atStop = stopChar >= 0 && secretWindow[stopChar] === '@';
    const secretEnd = stopChar < 0 ? secretWindowEnd : secretStart + stopChar;
    return { start: m.index, scheme: m[1]!, nameStart, secretStart, secretEnd, end: atStop ? secretEnd + 1 : secretEnd };
  }
  return null;
}

/** Masks every "scheme://(name):secret@" userinfo, leaving the scheme and an unmasked "***@" behind so the rest
 * of the URL (host, path, query, fragment) reaches the ordinary run-based masking below as one unbroken run. */
export function maskParenUserinfo(text: string): string {
  let out = '';
  let pos = 0;
  for (let m = nextParenUserinfo(text, pos); m !== null; m = nextParenUserinfo(text, pos)) {
    // A secret that ends at white space instead of an "@" may go on after it ("https://(user):pass secret@host"): the colon
    // stays, so the rule for an authority that holds white space after its colon reads the rest (0.2.50, F51).
    // A closing parenthesis, a quote or an opening parenthesis ends the secret as white space does, and the secret may go on
    // behind it when a space and an "@" follow in the same authority: https://(user):a) secret@host/p (0.2.59, n60).
    const noAt = m.end === m.secretEnd && m.end < text.length && (/\s/u.test(text.charAt(m.end)) || (')\'"('.includes(text.charAt(m.end)) && spaceThenAt(text, m.end)));
    out += text.slice(pos, m.start) + (noAt ? `${m.scheme}://***:***` : `${m.scheme}://***@`);
    pos = m.end;
  }
  return out + text.slice(pos);
}

/** Whether white space and then an "@" follow position `from` before the first slash, backslash, question mark or number
 * sign, within the scan window of the secret. */
function spaceThenAt(text: string, from: number): boolean {
  const limit = Math.min(text.length, from + PAREN_USERINFO_SCAN);
  let space = false;
  for (let i = from + 1; i < limit; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x2f || c === 0x5c || c === 0x3f || c === 0x23) return false;
    if (isSpaceCode(c)) space = true;
    else if (c === 0x40 && space) return true;
  }
  return false;
}

/** Whether position `at` falls inside the parenthesized name or the secret of a nextParenUserinfo match, the same
 * span maskParenUserinfo hides. Only a match that starts inside the same HIDDEN_SCAN window insideHiddenUrlPart
 * itself uses can count. The regular expression search runs on a prefix of the text that ends
 * PAREN_USERINFO_MATCH_SPAN characters after that window. The prefix keeps every index and is not cut on the
 * left, so the word boundary at the start of a match sees the same character as on the whole text, and every match
 * that starts inside the window sees the same name and secret windows. Up to 0.2.30 the search ran on the whole
 * text and went on to its end when nothing matched, so a file with many bare autolinks took quadratic time. */
export function insideParenUserinfo(text: string, at: number): boolean {
  const from = Math.max(0, at - HIDDEN_SCAN);
  const to = Math.min(text.length, at + HIDDEN_SCAN);
  const haystack = text.slice(0, Math.min(text.length, to + PAREN_USERINFO_MATCH_SPAN));
  let pos = from;
  while (pos < to) {
    const m = nextParenUserinfo(haystack, pos);
    if (!m || m.start >= to) return false;
    const hiddenStart = m.nameStart - 1; // the "("
    if (at >= hiddenStart && at < m.secretEnd) return true;
    pos = m.end;
  }
  return false;
}
/**
 * Whether position at of a source text lies in a part of a URL that maskHref hides: user information, a query
 * value or the fragment. GFM links a bare address it finds inside another URL on its own: the part after the
 * colon of https://user_name:secret@host, which it reads as an email address, or a URL given as a query value.
 * That link's text and target then reached the report unmasked, because on their own they no longer look like
 * part of a URL (found by an outside review 2026-09-26). The URL is found the way rewriteUrlRuns finds it, in the
 * token around the position; a token longer than HIDDEN_SCAN on either side counts as hidden, so the answer errs
 * on the side of masking.
 */
export function insideHiddenUrlPart(text: string, at: number): boolean {
  if (insideParenUserinfo(text, at)) return true;
  const isEdge = (i: number) => {
    const ch = text[i]!;
    return ch === '<' || ch === '>' || /\s/u.test(ch);
  };
  let start = at;
  while (start > 0 && !isEdge(start - 1)) {
    if (at - start >= HIDDEN_SCAN) return true;
    start--;
  }
  let stop = at;
  while (stop < text.length && !isEdge(stop)) {
    if (stop - at >= HIDDEN_SCAN) return true;
    stop++;
  }
  const token = text.slice(start, stop);
  const offset = at - start;
  const runs = new RegExp(RUN.source, RUN.flags);
  for (let run = runs.exec(token); run !== null && run.index < offset; run = runs.exec(token)) {
    const p = urlStart(token, run.index, run.index + run[0].length);
    if (p < 0) continue;
    if (p >= offset) return false;
    const before = token.slice(p, offset);
    if (/[?#]/.test(before)) return true;
    // Still inside the authority: what came before the position is user information. A special scheme has an
    // authority behind any number of separators, none included.
    if (/^(?:(?:https?|ftp|wss?|file):[\/\\]*|(?:[a-z][a-z0-9+.-]*:)?[\/\\]{2})[^\/\\?#]*$/i.test(before)) return true;
    // Not in this URL's authority: a later URL of the same token may be (0.2.50, F56), as rewriteUrlRuns reads it.
  }
  return false;
}

const isSpaceCode = (c: number) => (c < 0x80 ? c === 0x20 || (c >= 0x09 && c <= 0x0d) : /\s/u.test(String.fromCharCode(c)));

/**
 * Masks the user information of every "scheme://authority" in a piece of text, wherever the scheme sits and
 * whatever the user information starts with (0.2.39, found by an outside review 2026-11-14). The run-based masking
 * above reads the text in runs that end at white space and at the characters < > " ' ( ), so a URL whose user name
 * opens with one of them, such as https://"admin":secret@host/ or https://(token)@host/, was cut in two runs, and a
 * URL that follows "=", "," or ":" in the same run, such as redirect_uri=https://u:secret@host/cb?state=1, was read as
 * one run that starts at its first character, where the parser finds no scheme and so no user information. Here the
 * authority is the text after "://" up to the next slash, backslash, question mark, number sign or white space, as
 * the URL parser reads it, and its user information ends at the last "@" in it. The scheme is the run of scheme
 * characters before "://" that holds a letter. The user information becomes ***, so the host, path and query reach
 * the run-based masking as before. One pass: an authority ends at a slash, so no two of them overlap.
 *
 * With whiteSpaceInside, a tab, a line feed or a carriage return inside the authority does not end it, as the URL
 * parser removes them, and nor does any other white space when the text up to the last "@" holds a colon that is not
 * followed by white space ("https://example.com: see me@x.org" is prose), so
 * https://us er:secret@host/ and https://user:pa ss@host/ are masked whole. Without a colon the white space ends the
 * authority, so "visit https://example.com for me@x.org" is prose. The authority does not go on past white
 * space either when the text between its last colon and that white space is a port, one to five digits, or the end
 * of a bracketed host, so "Use https://api.example.com:8443 or write to ops@example.org" keeps the address; a
 * password of digits only that is followed by white space is therefore not masked. The report text uses it, and from
 * 0.2.43 so do the numbers a number finding shows (hideUrlSecrets).
 */
export function maskAuthorityUserinfo(text: string, whiteSpaceInside = false): string {
  const spans = findUserinfoSpans(text, whiteSpaceInside);
  if (spans.length === 0) return text;
  let out = '';
  let pos = 0;
  for (const s of spans) {
    out += text.slice(pos, s.from) + '***@';
    pos = s.at + 1;
  }
  return out + text.slice(pos);
}

/** One user information found by findUserinfoSpans: start is the first character of the scheme, from the first
 * character after "://" and at the "@" that ends the user information. inName marks one that findBareUserinfoSpans found
 * after a question mark behind a character outside ASCII (0.2.77). */
export interface UserinfoSpan {
  start: number;
  from: number;
  at: number;
  inName?: true;
}

/** One to five ASCII digits in text[from, to): a port. */
function isPortText(text: string, from: number, to: number): boolean {
  if (to - from < 1 || to - from > 5) return false;
  for (let k = from; k < to; k++) if (!isDigit(text.charCodeAt(k))) return false;
  return true;
}

/** The user information of every "scheme://authority" of a text, in order and without overlap. The rules are the
 * ones maskAuthorityUserinfo describes. */
export function findUserinfoSpans(text: string, whiteSpaceInside = false): UserinfoSpan[] {
  const spans: UserinfoSpan[] = [];
  let pos = 0;
  let from = 0;
  // The next "://", searched again only when the text up to it is behind: -2 is not searched yet, -1 is none left.
  let colonAt = -2;
  for (;;) {
    if (colonAt === -2 || (colonAt >= 0 && colonAt < from)) colonAt = text.indexOf('://', from);
    // With whiteSpaceInside, the authority of a network-path reference, "//name:secret@host/p" with no scheme, counts
    // too (0.2.43): a report shows the same text a link target would, and movedUserinfoMask reads that target.
    const bare = whiteSpaceInside ? indexOfBareSlashes(text, from, colonAt < 0 ? text.length : colonAt) : -1;
    let start: number;
    let authFrom: number;
    let hasLetter = false;
    if (bare >= 0) {
      start = bare;
      authFrom = bare + 2;
      hasLetter = true;
    } else {
      if (colonAt < 0) break;
      authFrom = colonAt + 3;
      start = colonAt;
      for (let k = colonAt; k > pos && isSchemeChar(text.charCodeAt(k - 1)); k--) {
        start = k - 1;
        if (isLetter(text.charCodeAt(k - 1))) hasLetter = true;
      }
    }
    from = authFrom;
    if (!hasLetter) continue;
    let at = -1;
    let lastAt = -1;
    let firstSpace = -1;
    let firstColon = -1;
    let lastColon = -1;
    let seenSpace = false;
    let bracketOpen = false;
    for (let e = from; e < text.length; e++) {
      const c = text.charCodeAt(e);
      if (c === 0x2f || c === 0x5c || c === 0x3f || c === 0x23) break;
      if (c === 0x5b) bracketOpen = true;
      if (whiteSpaceInside && !seenSpace && isSpaceCode(c)) {
        seenSpace = true;
        // A port or the end of a bracketed host before the first white space: what follows is text, not user information.
        // A "]" ends a host only when a "[" opened one (0.2.50, F47): "https://user:pass] secret@host" has no bracketed host.
        if ((lastColon >= 0 && isPortText(text, lastColon + 1, e)) || (bracketOpen && text.charCodeAt(e - 1) === 0x5d)) break;
      }
      if (isSpaceCode(c) && !(whiteSpaceInside && (c === 0x09 || c === 0x0a || c === 0x0d))) {
        if (!whiteSpaceInside) break;
        if (firstSpace < 0) firstSpace = e;
        continue;
      }
      if (c === 0x3a) {
        lastColon = e;
        // A tab after the colon is removed by the URL parser, so it does not make the colon a label of prose as a plain
        // space does (0.2.43, QA-2 D5). A line break stays prose here: "host:" at the end of a line is a label.
        const next = text.charCodeAt(e + 1);
        if (firstColon < 0 && (!isSpaceCode(next) || next === 0x09)) firstColon = e;
      }
      if (c === 0x40) {
        lastAt = e;
        if (firstSpace < 0) at = e;
      }
    }
    if (lastAt > firstSpace && firstSpace >= 0 && firstColon >= 0 && firstColon < lastAt) at = lastAt;
    if (at < 0) continue;
    // A network-path reference without a scheme counts only with a colon in front of its "@", a password, as in
    // //name:secret@host/p; "//name@host/p" holds no secret the report text needs to hide.
    if (bare >= 0 && !(firstColon >= 0 && firstColon < at)) continue;
    spans.push({ start, from: authFrom, at });
    pos = at + 1;
    from = pos;
  }
  return spans;
}

/** The first "//" in text[from, limit) that starts a network-path reference: the start of the text, or a character
 * that is not a scheme character, a colon, a slash or a backslash in front of it. "a.example//b", "x://y" and "/a//b"
 * hold none. */
function indexOfBareSlashes(text: string, from: number, limit: number): number {
  let i = from;
  while (i < limit) {
    i = text.indexOf('//', i);
    if (i < 0 || i >= limit) return -1;
    const prev = i === 0 ? -1 : text.charCodeAt(i - 1);
    if (prev === -1 || !(isSchemeChar(prev) || prev === 0x3a || prev === 0x2f || prev === 0x5c)) return i;
    i++;
  }
  return -1;
}

/** The text as a report shows it, for a raw text whose white space the credential masking needs: undefined when
 * dropAuthorityControls changes nothing, else the normalized text without the white space inside user information.
 * It is for display only. The comparison keys come from strictNormalize alone, as in 0.2.38, because removing the
 * white space there made two texts that differ only in the kind of white space compare unequal, and the reverse. */
export function shownNormalize(raw: string): string | undefined {
  // The same first step as displayText: a tab and then a plain space after the colon ("https://user:<tab> pw@host/p") read as
  // user information on the raw text, and the collapse of the white space would turn the pair into the space of prose.
  const dropped = dropColonTabs(dropAuthorityControls(maskTabbedUserinfo(raw)));
  return dropped === raw ? undefined : strictNormalize(dropped);
}

/** The user information that a tab right after a colon opens, read on the raw text with the white space inside it, so that a
 * plain space behind the tab does not turn it into prose ("https://user:<tab> pw@host/p"). A text without a colon and a tab
 * is returned as it is, so no other white space is read as user information here. Display only. */
function maskTabbedUserinfo(raw: string): string {
  return raw.includes('@') && COLON_TAB.test(raw) ? maskAuthorityUserinfo(raw, true) : raw;
}

const COLON_TAB = new RegExp(':(?:' + CONTROL_CHARS.source + ')*\\t', 'u');
const COLON_TAB_ALL = new RegExp(COLON_TAB.source, 'gu');
// The token of maskMovedUserinfoTokens on a text that still holds its control characters: a tab after a colon and
// such characters does not end it.
const COLON_TAB_TOKEN = new RegExp('(?:[^\\s<>"]|(?<=:(?:' + CONTROL_CHARS.source + ')*)\\t)+', 'gu');

/**
 * Removes the tab after a colon from a token that the report masking reads as hiding user information (0.2.50, F54 of the
 * outside review of 2026-12-05). The URL parser drops that tab, so ":\tsecret@host.example/p" and "user:\tsecret@host.example/p"
 * hide a secret, but the collapse of white space turned the tab into the plain space of prose before the masking read the
 * block text, and the excerpt showed the secret. Only a token that movedUserinfoMask reads as credential-shaped or that
 * findBareUserinfoSpans finds is changed, so "Note:\tjane@example.com" is shown as it was. Behind a label outside ASCII (0.2.77)
 * only the tabs of its own password go, and only when movedUserinfoMask does not hide the word behind the tab whole: in
 * ?kä:<tab>one?ä:two@host.example/p the masking hides that word, and without the tab it would show "one". Display only.
 */
function dropColonTabs(text: string): string {
  if (!text.includes('@') || !COLON_TAB.test(text)) return text;
  return text.replace(COLON_TAB_TOKEN, (token) => {
    if (!token.includes('@') || !COLON_TAB.test(token)) return token;
    const plain = stripControlChars(token);
    const hiddenWhole = (word: string) => {
      const [lead, end] = tokenCore(word);
      const core = word.slice(lead, end);
      return movedUserinfoMask(core) !== null && credentialShaped(core);
    };
    const wordAt = (i: number) => {
      const word = /[^\s<>"]*/y;
      word.lastIndex = i;
      return word.exec(plain)![0];
    };
    if (hiddenWhole(plain) || findBareUserinfoSpans(plain, false, false).length > 0) return token.replace(COLON_TAB_ALL, ':');
    const named = findBareUserinfoSpans(plain).filter((s) => s.inName === true);
    if (named.length === 0) return token;
    let colon = -1;
    let n = 0;
    let kept = false;
    return token.replace(COLON_TAB_ALL, (written) => {
      // The control characters between the colon and the tab are gone in `plain`, so the matches of both follow the same order.
      colon = plain.indexOf(':\t', colon + 1);
      while (n < named.length && named[n]!.at < colon) n++;
      const inside = n < named.length && named[n]!.from <= colon + 1;
      // A tab that stays ends the word, and the question mark is then no longer in the word of the next one.
      kept ||= !inside || hiddenWhole(wordAt(colon + 2));
      return kept ? written : ':';
    });
  });
}

/** shownNormalize as an object to spread into a block or a link: {} or { shown }. */
export function shownField(raw: string): { shown?: string } {
  const s = shownNormalize(raw);
  return s === undefined ? {} : { shown: s };
}

// U+2028 and U+2029 count with them (0.2.50, F44 of the outside review of 2026-12-05): they ended the authority here, and
// the report masking removes them, so the tab in front of one became the plain space of prose.
const CONTROL_WHITE_SPACE = /[\t\n\v\f\r\u2028\u2029]/;

/**
 * Removes a tab, a vertical tab, a form feed, a line feed, a carriage return, U+2028 or U+2029 from the user information of a
 * "scheme://authority" when it is a credential, in a text that is only displayed, before the white space is
 * collapsed into a plain space. It is never part of a comparison key. The URL
 * parser drops a tab, a line feed and a carriage return from an address, and none of the seven can stand in a user
 * name or a password a reader sees, but a plain space after the colon of "https://user: secret@host" makes the
 * masking read prose, so the password reached the report. Only an authority that ends at the first white space other
 * than these seven is read, and only one that holds a colon in front of the last "@", which is not followed by a plain
 * space and does not end a port: "https://example.com:8443" and a line break and then an address is text. Without
 * a colon only a tab, a vertical tab and a form feed count, because a line break between an address and an e-mail
 * address is ordinary text. When a colon is followed by a tab, or by a line break and an indented line, a plain space
 * after it does not end the authority either (0.2.59, n16 and n58 of the review of 2026-12-10): "https://user:<tab>pass
 * word@host/p" holds a password with a space, as "https://user:pass word@host/p" does for the masking that follows.
 */
export function dropAuthorityControls(text: string): string {
  return dropAuthorityControlsAs(text, () => '');
}

/** dropAuthorityControls with each removed piece of white space replaced by tabs of the same length, so that every position
 * of the text stays and a reader of positions, such as the link test of the Markdown reading, sees the authority as the
 * display does (0.2.59, n54). A tab does not end an authority for findUserinfoSpans. */
export function keepAuthorityControls(text: string): string {
  return dropAuthorityControlsAs(text, (removed) => '\t'.repeat(removed.length));
}

/** How firmly an authority that starts at `from` shows that a plain space belongs to its user information: 2 when a colon in it,
 * before the first slash, backslash, question mark or number sign, is followed by a tab, a vertical tab or a form feed; 1 when a
 * colon is followed by a line break, with or without an indented line, which "https://example.com:" at the end of a line and an
 * indented sentence also are (0.2.59, QA of the fixes of 2026-12-10); else 0. */
function colonControlLevel(text: string, from: number): number {
  let level = 0;
  for (let j = from; j < text.length; j++) {
    const c = text.charCodeAt(j);
    if (c === 0x2f || c === 0x5c || c === 0x3f || c === 0x23) break;
    if (c !== 0x3a) continue;
    const n = text.charCodeAt(j + 1);
    if (n === 0x09 || n === 0x0b || n === 0x0c) return 2;
    if (isLineBreakCode(n)) level = 1;
  }
  return level;
}

function dropAuthorityControlsAs(text: string, fill: (removed: string) => string): string {
  if (!CONTROL_WHITE_SPACE.test(text) || !text.includes('//')) return text;
  let out = '';
  let pos = 0;
  let from = 0;
  // The next "://", searched again only when the text up to it is behind, as in findUserinfoSpans: a run of ";//" made
  // each step search the rest of the text (0.3.1).
  let colon = -2;
  for (;;) {
    if (colon === -2 || (colon >= 0 && colon < from)) colon = text.indexOf('://', from);
    // A network-path reference, "//name:secret@host/p", is read too (0.2.43, QA-2 D5): the tab after its colon is part of
    // the user information, and the page text has turned it into a space by the time the masking reads it.
    const bare = indexOfBareSlashes(text, from, colon < 0 ? text.length : colon);
    if (colon < 0 && bare < 0) break;
    let hasLetter = false;
    if (bare >= 0) {
      from = bare + 2;
      hasLetter = true;
    } else {
      from = colon + 3;
      for (let k = colon; k > pos && isSchemeChar(text.charCodeAt(k - 1)); k--) {
        if (isLetter(text.charCodeAt(k - 1))) hasLetter = true;
      }
    }
    if (!hasLetter) continue;
    let lastAt = -1;
    // The indentation after a line break belongs to the break (0.2.50, F5 of the outside review of 2026-12-05): a front
    // matter value continued on an indented line, "url: https://user:" and then "  secret@host/p", showed the password.
    let afterBreak = false;
    // A plain space ends the authority, unless a colon in it is followed by a tab or an indented line (0.2.59): the
    // password of "https://user:<tab>pass word@host/p" holds the space. Looked up once, at the first plain space. A colon
    // that a line break alone follows counts only when the authority goes on to a slash, a question mark or a number sign
    // behind the last "@": "https://example.com:" and a line break and then a sentence with an address is prose.
    let colonLevel = 0;
    let lookedAhead = false;
    let lastAtBeforeSpace = -1;
    let crossed = false;
    let delimited = false;
    for (let e = from; e < text.length; e++) {
      const c = text.charCodeAt(e);
      if (c === 0x2f || c === 0x5c || c === 0x3f || c === 0x23) {
        delimited = true;
        break;
      }
      if (isLineBreakCode(c)) afterBreak = true;
      else if (afterBreak && c === 0x20) continue;
      else afterBreak = false;
      if (isSpaceCode(c) && !isControlWhiteSpace(c)) {
        if (!lookedAhead) {
          lookedAhead = true;
          colonLevel = colonControlLevel(text, from);
          lastAtBeforeSpace = lastAt;
        }
        if (colonLevel === 0) break;
        crossed = true;
        continue;
      }
      // Past a plain space an at sign counts only as part of an address: "see me @ 5pm" is prose.
      if (c === 0x40 && (!crossed || (!isSpaceCode(text.charCodeAt(e - 1)) && e + 1 < text.length && !isSpaceCode(text.charCodeAt(e + 1))))) lastAt = e;
    }
    if (colonLevel === 1 && !delimited) lastAt = lastAtBeforeSpace;
    if (lastAt < 0) continue;
    let firstControl = -1;
    let lastColon = -1;
    let lineBreak = false;
    let colonRule = false;
    for (let e = from; e < lastAt; e++) {
      const c = text.charCodeAt(e);
      if (isControlWhiteSpace(c)) {
        if (firstControl < 0) firstControl = e;
        if (isLineBreakCode(c)) lineBreak = true;
      } else if (c === 0x3a) {
        if (firstControl < 0) lastColon = e;
        const next = text.charCodeAt(e + 1);
        if (!isSpaceCode(next) || isControlWhiteSpace(next)) colonRule = true;
      }
    }
    if (firstControl < 0) continue;
    // Without a scheme the reference counts only with a colon in front of the "@": "//name@host" holds no secret.
    if (bare >= 0 && !colonRule) continue;
    if (lastColon >= 0 && isPortText(text, lastColon + 1, firstControl)) continue;
    if (firstControl > from && text.charCodeAt(firstControl - 1) === 0x5d && text.slice(from, firstControl).includes('[')) continue;
    if (!colonRule && lineBreak) continue;
    out += text.slice(pos, from) + text.slice(from, lastAt).replace(/[\n\r\u2028\u2029][ \t]*|[\t\v\f]/g, fill);
    pos = lastAt;
    from = lastAt + 1;
  }
  return pos === 0 ? text : out + text.slice(pos);
}

const isControlWhiteSpace = (c: number) => c === 0x09 || c === 0x0a || c === 0x0b || c === 0x0c || c === 0x0d || c === 0x2028 || c === 0x2029;
const isLineBreakCode = (c: number) => c === 0x0a || c === 0x0d || c === 0x2028 || c === 0x2029;

/** The user information of a source text, computed once for the positions of its links. The characters that
 * stripControlChars removes are read as a tab, which keeps every position and does not end an authority. */
export function userinfoSpansOf(text: string): UserinfoSpan[] {
  return findUserinfoSpans(text.replace(CONTROL_CHARS, (m) => '\t'.repeat(m.length)), true);
}

/** Whether position at lies in a user information of spans, scheme included, the "@" included. */
export function insideUserinfoSpan(spans: UserinfoSpan[], at: number): boolean {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = spans[mid]!;
    if (at < s.start) hi = mid - 1;
    else if (at > s.at) lo = mid + 1;
    else return true;
  }
  return false;
}

// Schemes whose address part is an e-mail address or a user at a host by design. "mailto:jane@example.com/x" and the
// like are shown as written, so the masking of a name and a secret before an "@" does not reach them.
const ADDRESS_SCHEMES = new Set(['mailto', 'xmpp', 'sip', 'sips', 'acct', 'im']);

/** Whether t[from, to) is a host name followed by an optional port, by the rule bareHostStart uses: dotted labels that
 * end in a letters-only label of two or more characters or in an xn-- label, a dotted IPv4 address or localhost. A
 * trailing dot, an empty label and a name with no dot other than localhost are not hosts. */
function isBareHostText(t: string, from: number, to: number): boolean {
  let end = to;
  let k = to;
  while (k > from && isDigit(t.charCodeAt(k - 1))) k--;
  if (k < to && k > from + 1 && t.charCodeAt(k - 1) === 0x3a) end = k - 1;
  if (end <= from) return false;
  let labels = 1;
  let lastStart = from;
  for (let i = from; i < end; i++) {
    const c = t.charCodeAt(i);
    if (c === 0x2e) {
      if (i === lastStart || i + 1 >= end) return false;
      labels++;
      lastStart = i + 1;
    } else if (!(isLetter(c) || isDigit(c) || c === 0x2d || c === 0x5f)) return false;
  }
  const name = t.slice(from, end);
  if (labels === 1) return name.replace(/\u017f/g, 's').toLowerCase() === 'localhost';
  const last = t.slice(lastStart, end);
  if (last.length >= 2 && /^[A-Za-z\u017f\u212a]+$/u.test(last)) return true;
  if (last.length >= 5 && /^xn--[^_]*$/i.test(last)) return true;
  return labels === 4 && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(name);
}

/**
 * The credential-shaped "label:name@host" of a text that has no scheme separator, as in user:secret@host.example/p
 * (0.2.40, found by an independent check of 0.2.39). The URL parser reads "user:" as a scheme and the rest as an opaque
 * path, so maskHref found no user information, and GFM read "secret@host.example" as an e-mail address, so the
 * secret reached a report as an excerpt and as the text and the target of a link. A span is found in a run (RUN) when
 * a label, the letters, digits and the characters + . - that start with a letter and follow no scheme character,
 * is followed by a colon and then by text that holds an "@" before the first slash, backslash, question mark or number
 * sign, and that delimiter, which must be there, makes the address a URL-like one: a slash or a backslash, a query that
 * starts with a name and an equals sign, or a number sign with an equals sign later in the run. The text after the
 * last "@" up to the delimiter must be a host name (isBareHostText). The user information is the text between the
 * colon and that "@", and it must not be empty.
 *
 * Not a span, so shown as written: a special scheme (https:user@host/ is masked by the other rules), a scheme of
 * ADDRESS_SCHEMES, a label that follows a slash (the authority rules read //name:secret@host/), an address that
 * no delimiter follows, as in "Contact:jane@example.com", and a question mark or a number sign that is not followed by
 * a value, as in "Did you mean To:jane@example.com?". After a question mark of the run, or of the target, a character outside
 * ASCII right in front of the colon counts as a label too, typed or percent-encoded (0.2.77): ?kÄ:secret@host.example/p was
 * shown, and ?k%C3%A4: was read only because the A of its last byte is a letter. outsideAscii false leaves those labels out,
 * for the rules that must decide as they did before. "label:jane@example.com" with no space is therefore shown
 * unless a path, a query value or a fragment value follows, because text alone cannot tell a label from a user name.
 * A failed candidate is scanned to its own delimiter and a found one to its "@", so the scan stays linear. The result
 * is a display aid and is never part of a comparison key.
 */
const BARE_RUN = /[^\s<>]+/gu;
// A link target is read as a whole (docs/masking.md), so in a target only white space ends a run: user:>secret@host.example/p
// was cut at the > and shown as written (0.2.71, Strix deep run 2026-12-21). Report text keeps BARE_RUN, whose word ends at
// < and > as docs/masking.md says.
const TARGET_RUN = /[^\s]+/gu;

/** The length of a character outside ASCII that stands at position i right in front of a colon: 1 as typed, 3 for its last
 * percent-encoded byte, and 0 when there is none. */
function outsideAsciiBeforeColon(t: string, i: number): number {
  const c = t.charCodeAt(i);
  if (c > 0x7f) return t.charCodeAt(i + 1) === 0x3a ? 1 : 0;
  return c === 0x25 && t.charCodeAt(i + 3) === 0x3a && /^[89a-f][0-9a-f]$/i.test(t.slice(i + 1, i + 3)) ? 3 : 0;
}

export function findBareUserinfoSpans(source: string, wholeTarget = false, outsideAscii = true): UserinfoSpan[] {
  const spans: UserinfoSpan[] = [];
  // A tab right after the colon belongs to the user information, as it does after "://" (the other white space ends
  // the run). The tab is read as a letter, which keeps every position, so the spans index the source text.
  const text = source.includes(':\t') ? source.replace(/:\t/g, ':a') : source;
  const questionIn = (t: string, from: number) => (t.includes('?') ? from + t.indexOf('?') : Infinity);
  const targetQuestion = wholeTarget ? questionIn(text, 0) : Infinity;
  // Tokens end at white space and at < and > only (0.2.50, F46 of the outside review of 2026-12-05): a quote or a parenthesis
  // inside the user information, as in user:Super'secret@host.example/p, is part of the password and not the end of the
  // run. The shared RUN, which ends at the quotes and the parentheses, stays as it is for urlStart.
  const pattern = wholeTarget ? TARGET_RUN : BARE_RUN;
  const runs = new RegExp(pattern.source, pattern.flags);
  for (let run = runs.exec(text); run !== null; run = runs.exec(text)) {
    const s = run.index;
    const e = s + run[0].length;
    if (!run[0].includes('@')) continue;
    let lastEquals = e - 1;
    while (lastEquals >= s && text.charCodeAt(lastEquals) !== 0x3d) lastEquals--;
    const question = !outsideAscii ? Infinity : wholeTarget ? targetQuestion : questionIn(run[0], s);
    let i = s;
    while (i < e) {
      const outside = i > question ? outsideAsciiBeforeColon(text, i) : 0;
      if (outside === 0 && (!isLetter(text.charCodeAt(i)) || (i > s && isSchemeChar(text.charCodeAt(i - 1))))) {
        i++;
        continue;
      }
      let b = i + outside;
      while (outside === 0 && b < e && isSchemeChar(text.charCodeAt(b))) b++;
      if (b + 1 >= e || text.charCodeAt(b) !== 0x3a) {
        i = b;
        continue;
      }
      let k = b + 1;
      let lastAt = -1;
      while (k < e) {
        const c = text.charCodeAt(k);
        if (c === 0x2f || c === 0x5c || c === 0x3f || c === 0x23) break;
        if (c === 0x40) lastAt = k;
        k++;
      }
      let ok = k < e && lastAt > b + 1 && isBareHostText(text, lastAt + 1, k);
      if (ok) {
        const d = text.charCodeAt(k);
        if (d === 0x3f) ok = queryHoldsValue(text, k + 1, e);
        else if (d === 0x23) ok = lastEquals > k;
      }
      if (ok) {
        // Behind a character outside ASCII a slash in front of it changes nothing: up to 0.2.76 ?/%C3%A4: was masked.
        const prev = i > s && outside === 0 ? text.charCodeAt(i - 1) : -1;
        ok = prev !== 0x2f && prev !== 0x5c && specialSchemeLength(text, i, e) !== b - i && !ADDRESS_SCHEMES.has(text.slice(i, b).toLowerCase());
      }
      if (ok) {
        spans.push(outside === 0 ? { start: i, from: b + 1, at: lastAt } : { start: i, from: b + 1, at: lastAt, inName: true });
        i = lastAt + 1;
      } else i = k;
    }
  }
  return spans;
}

/** Whether the query of a run, text[from, e) up to its number sign, holds an equals sign: "a query that holds a value" of
 * docs/masking.md, whatever its name is made of (0.2.59, n61 of the review of 2026-12-10: ?a+b=1, ?=1, ?flag&a=1). A name
 * that a space cuts, as in "?a b=1", counts when the next word holds the equals sign. */
function queryHoldsValue(text: string, from: number, e: number): boolean {
  // The scan stops at the next question mark or number sign, where another candidate of the run starts, so it stays linear.
  for (let j = from; j < e; j++) {
    const c = text.charCodeAt(j);
    if (c === 0x3d) return true;
    if (c === 0x3f || c === 0x23) return false;
  }
  if (e <= from || text.charCodeAt(e) !== 0x20) return false;
  for (let j = e + 1; j < text.length; j++) {
    const c = text.charCodeAt(j);
    if (c === 0x3d) return true;
    if (isSpaceCode(c)) return false;
  }
  return false;
}

/** maskBareUserinfo for a link target, which the URL parser reads without its tabs, line feeds and carriage returns: a
 * "user:pass<tab>secret@host.example#a=b" has no run that the scan of the written text can read (0.2.59, n55). The text
 * without them is read when the written text shows nothing to mask, and what it hides is shown without them. A label outside
 * ASCII in a query (0.2.77) does not count there, because another password may still stand behind a tab. */
export function maskBareTarget(target: string): string {
  const direct = maskBareUserinfo(target, true);
  const ascii = (t: string) => maskBareUserinfo(t, true, false) !== t;
  if (!/[\t\n\r]/.test(target) || ascii(target)) return direct;
  const stripped = target.replace(/[\t\n\r]/g, '');
  if (direct !== target && !ascii(stripped)) return direct;
  const viaStripped = maskBareUserinfo(stripped, true);
  return viaStripped !== stripped ? viaStripped : direct;
}

/** Masks the user information of every "label:name@host/path" that findBareUserinfoSpans finds, and leaves the label,
 * the host and the rest as they are: user:secret@host.example/p?x=1 reads user:***@host.example/p?x=1. Behind a name of a
 * query that ends in a character outside ASCII, a password that holds an equals sign keeps one, so what follows it stays a
 * query value and is hidden as it was up to 0.2.76. Display only. */
export function maskBareUserinfo(text: string, wholeTarget = false, outsideAscii = true): string {
  if (!text.includes('@')) return text;
  const spans = findBareUserinfoSpans(text, wholeTarget, outsideAscii);
  if (spans.length === 0) return text;
  let out = '';
  let pos = 0;
  for (const s of spans) {
    out += text.slice(pos, s.from) + (s.inName === true && text.slice(s.from, s.at).includes('=') ? '***=@' : '***@');
    pos = s.at + 1;
  }
  return out + text.slice(pos);
}

/** The text without the characters stripControlChars removes, with for each position of it the position in the source
 * text (and one more entry, the length of the source), or null when the text holds none. A report shows the text
 * without them, so the spans of a link must be read on that text: a control character read as a letter, as
 * up to 0.2.49, broke a host name or a port (0.2.50, F43 and F54 of the outside review of 2026-12-05). */
function withoutControlChars(text: string): { plain: string; map: number[] } | null {
  const re = new RegExp(CONTROL_CHARS.source, CONTROL_CHARS.flags);
  let m = re.exec(text);
  if (m === null) return null;
  const map: number[] = [];
  let plain = '';
  let pos = 0;
  for (; m !== null; m = re.exec(text)) {
    for (let i = pos; i < m.index; i++) map.push(i);
    plain += text.slice(pos, m.index);
    pos = m.index + m[0].length;
  }
  for (let i = pos; i < text.length; i++) map.push(i);
  plain += text.slice(pos);
  map.push(text.length);
  return { plain, map };
}

/** The spans of findBareUserinfoSpans for a source text, read on the text without the characters that
 * stripControlChars removes, with every position given in the source text. */
export function bareUserinfoSpansOf(text: string): UserinfoSpan[] {
  const w = withoutControlChars(text);
  if (w === null) return findBareUserinfoSpans(text);
  // The start also takes in the control characters in front of the label, as they stood in the source text.
  return findBareUserinfoSpans(w.plain).map((s) => ({ start: s.start === 0 ? 0 : w.map[s.start - 1]! + 1, from: w.map[s.from]!, at: w.map[s.at]! }));
}

/** Masks user information, query values and fragments of every URL-like run in a piece of report text.
 * maskParenUserinfo and maskAuthorityUserinfo run first, for the shapes the runs of RUN cannot see as one URL, and
 * maskBareUserinfo for the name:secret@host shape without a scheme separator. stripControlChars runs last so a raw
 * ANSI escape from a compared page or an argument cannot reach a plain --format text report (0.2.16, found by an
 * outside review 2026-09-28). */
export function redactText(text: string): string {
  // The control characters go first as well as last: a vertical tab, a form feed, U+2028 or U+0085 inside the user
  // information would otherwise end the authority for the masking and be removed afterwards, which left a credential
  // that read as a whole URL.
  // maskMovedUserinfoTokens runs before the run-based masking, which rewrites an address and so would reformat
  // https://CORP\erik:secret@host/x into https://corp/erik:secret@host/x before any rule could read what was written.
  // maskAuthorityUserinfo runs once more after the run-based masking (0.2.50, fuzz of 2026-12-06). The URL parser
  // turns a backslash into a slash, so a run such as http://e/(s:\\name@?a=b comes out as http://e/(s://name@?a=***,
  // a user information behind "//" that the first pass could not see. Up to 0.2.49 the report masked findings a
  // second time and that pass hid it; findings are masked once now (report.ts, redactFindings).
  return stripControlChars(maskAuthorityUserinfo(rewriteUrlRuns(maskBareUserinfo(maskAuthorityUserinfo(maskMovedUserinfoTokens(maskParenUserinfo(stripControlChars(text))), true)), maskHref), true));
}

/**
 * Every token of a report text that movedUserinfoMask reads as hiding user information is shown as that function shows
 * a link target (0.2.43, PF1 and K2-F5 of the second outside masking run): a token is the text between white space,
 * angle brackets and double quotes, without the opening brackets and quotes and the closing brackets, quotes and
 * punctuation around it. Before, only link targets had these rules, so the same address that a link finding showed
 * as https://*** stood whole in an excerpt, a message or the text of a link. A password that holds white space cannot
 * be read from one token: it is masked here only in the forms with "://" or a leading "//", which the user
 * information rules of maskAuthorityUserinfo find. A token that overlaps a user information that those rules or
 * maskBareUserinfo find in the whole text, such as postgres://user:secret@host/db, https://"admin":secret@host/ or
 * user:secret@host.example/p, is left to them, so the documented shapes keep their output. Display only.
 */
export function maskMovedUserinfoTokens(text: string): string {
  if (!text.includes('@')) return text;
  let own: UserinfoSpan[] | null = null;
  let bare: UserinfoSpan[] | null = null;
  // A tab right after a colon does not end the token, as it does not end the user information (findBareUserinfoSpans).
  // The token ends at any white space, Unicode spaces included, as docs/masking.md says of report text. Letting only ASCII
  // white space end it was measured in 0.2.67 (K1) and refused: a word joined to its neighbours by U+00A0 then reached the
  // masking as one token, and "Ota yhteytta:" + U+00A0 + "info@example.fi" became "Ota ***".
  return text.replace(/(?:[^\s<>"]|(?<=:)\t)+/gu, (token, offset: number) => {
    if (!token.includes('@')) return token;
    const [lead, end] = tokenCore(token);
    const core = token.slice(lead, end);
    const shown = movedUserinfoMask(core);
    if (shown === null || !(credentialShaped(core) || bareBehindInvisible(core) !== null)) return token;
    own ??= findUserinfoSpans(text, true);
    // Read without the labels outside ASCII of 0.2.77: this rule hides the whole token, which is more than they hide.
    bare ??= findBareUserinfoSpans(text, false, false);
    // Left to those rules only when one of them ends at the last "@" of the token, so that it masks as far as this one
    // would; https://erik@corp:secret#x@host/ has a span that ends at its first "@" and is masked here.
    const lastAt = offset + token.lastIndexOf('@');
    if (spanEndsAt(own, lastAt, offset + lead, core) || spanEndsAt(bare, lastAt, offset + lead, core)) return token;
    // The word in front of the colon keeps the case it was written in: only the link-target reading lower-cases it.
    const word = /^[a-z][a-z0-9+.-]*/i.exec(core);
    const shownCased = word !== null && shown.startsWith(word[0].toLowerCase() + ':') ? word[0] + shown.slice(word[0].length) : shown;
    return token.slice(0, lead) + shownCased + token.slice(end);
  });
}

/** Whether the text before the last "@" of a token, after a scheme word, holds a colon or a backslash, a question mark
 * or a number sign: running text shows "https:example.com/@user/post" and "see:the@docs" as they are, where a link
 * target of the same shape is masked, because a target is never prose. */
function credentialShaped(core: string): boolean {
  const word = /^[a-z][a-z0-9+.-]*:/i.exec(core);
  const from = word === null ? 0 : word[0].length;
  const between = core.slice(from, core.lastIndexOf('@'));
  return between.includes(':') || (core.length > 1 && /[#?\\]/.test(between));
}

/** Whether one of the sorted, disjoint spans ends at the "@" at position at and also covers what stands in front of its
 * start (0.2.50, F50 of the outside review of 2026-12-05). A span that starts after the first character of the token
 * core, such as the "a:b@host.example/p" that a bare user information finds in "https://user:secret?a:b@host.example/p",
 * masks less than the token reading does, so it licenses skipping that reading only when the text in front of it, from
 * coreStart on, holds no colon, "?", "#" or backslash that could hide a secret ("redirect_uri=" in front of a URL does not). */
function spanEndsAt(spans: UserinfoSpan[], at: number, coreStart: number, core: string): boolean {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid]!.at < at) lo = mid + 1;
    else hi = mid;
  }
  const span = spans[lo];
  if (span === undefined || span.at !== at) return false;
  return span.start <= coreStart || !/[:?#\\]/.test(core.slice(0, span.start - coreStart));
}

/** The part of a token that maskMovedUserinfoTokens reads: [first, end) without the opening brackets and quotes and
 * the closing brackets, quotes and punctuation. */
function tokenCore(token: string): [number, number] {
  let lead = 0;
  while (lead < token.length && "'([{".includes(token[lead]!)) lead++;
  let end = token.length;
  while (end > lead && ")']}.,;!".includes(token[end - 1]!)) end--;
  return [lead, end];
}

/** The tokens of a source text that maskMovedUserinfoTokens would replace, as spans whose `from` is the first character
 * and `at` the last one, for the position test of insideUserinfoSpan: a link that a Markdown parser reads out of such
 * a token, such as the e-mail address in ":secret@host.example/x", is shown masked. The characters that
 * stripControlChars removes are left out, as the report shows the text, and every position is given in the source text. */
export function movedUserinfoSpansOf(text: string): UserinfoSpan[] {
  const spans: UserinfoSpan[] = [];
  if (!text.includes('@')) return spans;
  const w = withoutControlChars(text);
  const plain = w === null ? text : w.plain;
  const at = (i: number) => (w === null ? i : w.map[i]!);
  // A token starts where the control characters in front of it start, as they stood in the source text.
  const first = (i: number) => (w === null || i === 0 ? i : w.map[i - 1]! + 1);
  // The same token as maskMovedUserinfoTokens reads: a tab right after a colon does not end it (0.2.47).
  const tokens = /(?:[^\s<>"]|(?<=:)\t)+/gu;
  for (let t = tokens.exec(plain); t !== null; t = tokens.exec(plain)) {
    const token = t[0];
    if (!token.includes('@')) continue;
    const [lead, end] = tokenCore(token);
    if (movedUserinfoMask(token.slice(lead, end)) === null) continue;
    spans.push({ start: first(t.index + lead), from: first(t.index + lead), at: at(t.index + end - 1) });
  }
  return spans;
}

/**
 * The text with the parts that maskHref hides taken out of every URL-like run: user information, query values
 * and the fragment. Nothing else moves, and nothing is normalized, so every other number stays as it was.
 */
export function hideUrlSecrets(text: string): string {
  // maskParenUserinfo runs first, the same order redactText uses, so a numeric password in the
  // parenthesized-userinfo shape cannot reach extractNumbers as plain text (P-N1, found by an outside
  // review 2026-09-28): up to here only redactText applied it, so visibleNumbers below still read a
  // number straight out of an unmasked "(name):secret@" that the general run-based scan cannot see as
  // one run (see the comment on PAREN_USERINFO_START above).
  // The forms that redactText masks with the reading of a link target, and the scheme-less name:secret@host, are taken
  // out too (0.2.43, QA-2 D1): a password of digits only inside them would otherwise be read as a number and reach
  // NUMBER_CHANGED. White space inside the user information stays out of this reading, as above.
  // The control characters go first, as in redactText (0.2.50, F19 of the outside review of 2026-12-05): U+2028, U+2029
  // or a vertical tab in front of a numeric password or query value ended the URL run, and the number reached the
  // message of NUMBER_CHANGED. The result is display only, so removing them moves no comparison.
  // maskAuthorityUserinfo runs once more after the rewrite, as in redactText: the rewrite brings a user information behind
  // "//" that the first pass could not see, as in http://e/(s:\\name@?a=b (0.2.59, n56 of the review of 2026-12-10).
  return maskAuthorityUserinfoReadingBackslash(rewriteUrlRuns(maskBareUserinfo(maskAuthorityUserinfo(maskMovedUserinfoTokens(maskParenUserinfo(stripControlChars(text))), true)), withoutUrlSecrets));
}

/** maskAuthorityUserinfo on a text whose backslashes are read as slashes, as the URL parser reads them, with the text itself left
 * as written: the numbers of a report text come from it, and a backslash is no separator inside a number. */
function maskAuthorityUserinfoReadingBackslash(text: string): string {
  if (!text.includes('\\')) return maskAuthorityUserinfo(text, true);
  const spans = findUserinfoSpans(text.replace(/\\/g, '/'), true);
  let out = '';
  let pos = 0;
  for (const s of spans) {
    out += text.slice(pos, s.from) + '***@';
    pos = s.at + 1;
  }
  return out + text.slice(pos);
}

/**
 * The numeric tokens a report may show. extractNumbers reads the whole text, so a numeric query value, such as
 * an access token in a link printed on the page, is among them, and the recursive report redactor does not
 * recognise a bare number as part of a URL. A value is reported only when it survives the URL masking (found
 * by an outside review 2026-09-22).
 */
export function visibleNumbers(text: string): string[] {
  return extractNumbers(hideUrlSecrets(text));
}

/** An href with only the characters the URL standard strips from its ends removed: the C0 controls and the space
 * (U+0000 to U+0020). JavaScript's trim() also removes the no-break space, the ideographic space and the other
 * Unicode spaces, which the URL parser keeps as part of the address, so a target that differs by one of them
 * compared equal (MP-16). */
export function trimHref(href: string): string {
  let start = 0;
  let end = href.length;
  while (start < end && href.charCodeAt(start) <= 0x20) start++;
  while (end > start && href.charCodeAt(end - 1) <= 0x20) end--;
  return href.slice(start, end);
}

/** The longest link target the comparison accepts, in characters of the href as the page or the Markdown wrote it.
 * Up to 0.2.38 the length had no bound, and the time of the comparison grew with the length times the number of
 * links, blocks or references that handle it again (minutes for a few thousand links against a 100 000 character
 * target). 8192 is the longest request line the Apache default accepts and is far above any link a page needs;
 * a data: URI longer than this is not a link a reader follows. */
export const MAX_LINK_TARGET_CHARS = 8192;

/** A link target is longer than MAX_LINK_TARGET_CHARS. It names the length and never repeats the target. */
export class LinkTargetError extends Error {
  constructor(readonly length: number) {
    super(`A link target is ${length} characters long, more than the limit of ${MAX_LINK_TARGET_CHARS}. The comparison was not run.`);
    this.name = 'LinkTargetError';
  }
}

/** Upper bound on the link target characters of one document, every link counted. The comparison keeps the targets of
 * each block together, so a short Markdown that references one long target thousands of times, over many blocks, ran
 * the command line out of memory and stopped it with no report (0.2.50, F7 and F12 of the outside review of
 * 2026-12-05: 152 563 bytes of Markdown, one target referenced 2 000 times in each of 16 paragraphs, ended the process
 * with a heap out-of-memory error, exit code 134). 64 Mi characters are 128 MiB as UTF-16. Each link counts with its
 * text and the longer of its written and its resolved target, while the document is read (html.ts, countLink). */
export const MAX_LINK_TARGET_TOTAL = 64 * 1024 * 1024;

/** The links of one document are longer together than MAX_LINK_TARGET_TOTAL. run.ts names the side. */
export class LinkTotalError extends Error {
  constructor() {
    super(`The link targets and link texts are longer than ${MAX_LINK_TARGET_TOTAL} characters together.`);
    this.name = 'LinkTotalError';
  }
}

/** Resolves a possibly relative href against a base. Returns null when it cannot be resolved. Throws a
 * LinkTargetError for a target longer than MAX_LINK_TARGET_CHARS. */
export function resolveHref(rawHref: string, base: string | null): string | null {
  if (rawHref.length > MAX_LINK_TARGET_CHARS) throw new LinkTargetError(rawHref.length);
  const href = trimHref(rawHref);
  if (base) {
    try {
      // An empty target is the address of the base, as a browser follows it (0.3.1).
      return new URL(href, base).href;
    } catch {
      return null;
    }
  }
  // "https:/x" and "https:x" are absolute only against a base of another scheme (0.3.1).
  if (href === '' || schemeRelative(urlParserInput(href)) !== null) return null;
  try {
    return new URL(href).href; // absolute already
  } catch {
    return null;
  }
}

/** Masks query values, drops the fragment and removes user information for display in reports and logs.
 * Never returns the raw query or the credentials of an unparseable input either. Since 0.2.50 (F52 of the outside review
 * of 2026-12-05) it also reads the shapes that maskHref cannot see, as a report does for a link target: the name:secret@host
 * form of maskBareUserinfo, and the written forms of movedUserinfoMask, such as https://user:secret#x@host/p,
 * https://CORP\erik:secret@host/p and file:///user:secret@host/p, which are shown as that function shows them. An address
 * that maskHref has already masked by hand, with a visible ***@, keeps that output. */
export function maskUrl(url: string): string {
  const plain = maskBareUserinfo(maskHref(maskBareTarget(url)));
  const moved = movedUserinfoMask(url);
  if (moved === null) return plain;
  // A "***@" in the result keeps the result, as before, unless the written authority holds a backslash, a question mark or a
  // number sign in front of its last "@" (0.2.59, n59 of the review of 2026-12-10): the "***@" may be one that the first pass
  // made out of a later "@", as in https://user:secret?a:b@host/p, or one that stood in the text, as in
  // https://CORP\erik:secret@host/***@, and the password stood in front of it.
  // The "***@" must stand in the authority of the result (0.2.67, K3): a "***@" that the target itself holds, as in
  // my_app://user:secret@host.example/***@, is text and tells nothing about what was masked.
  if (plain.includes('***@') && !delimiterBeforeLastAt(url) && maskInAuthority(plain)) return plain;
  return moved;
}

/** The masked form of a text whose bare user information (user:secret@host.example/p) only shows once the listed invisible
 * characters are taken out, or null when taking them out reveals nothing the written text does not show already (0.2.67,
 * K2). The host of such a text holds a character that maskBareUserinfo does not read as part of a host name, so the written
 * text was shown whole, although a reader sees "user:secret@host.example". The result is the full masked form of the text
 * without the invisible characters, so a query value and a fragment are masked as for the same text written without them
 * (0.2.69, M2). Both texts are read without the labels outside ASCII that 0.2.77 added, so this function returns null in the
 * same cases as before. No recursion: the text handed to maskUrl holds none of the listed characters, so this function returns
 * null for it at once. */
function bareBehindInvisible(text: string): string | null {
  const listed = text.replace(INVISIBLE_LISTED, '');
  if (listed === text) return null;
  // Asked of the masked text and not of the spans: a "***@" that an earlier pass wrote is a span with nothing left to mask.
  const masks = (t: string) => maskBareUserinfo(t, false, false) !== t;
  return masks(listed) && !masks(text) ? maskUrl(listed) : null;
}

/** Whether the URL parser finds a user name or a password in a target, read against an https base when it has no scheme. */
function parsedUserinfo(text: string): boolean {
  try {
    const u = new URL(text, 'https://base.invalid/');
    return u.username !== '' || u.password !== '';
  } catch {
    return false;
  }
}

/** Whether the authority of a result, the text after an optional scheme and up to the first slash, backslash, question
 * mark or number sign, holds the "***@" that a mask writes. */
function maskInAuthority(plain: string): boolean {
  const start = /^(?:[a-z][a-z0-9+.-]*:)?[\/\\]{0,2}/i.exec(plain)!;
  const rest = plain.slice(start[0].length);
  const end = rest.search(/[\/\\?#]/);
  return (end < 0 ? rest : rest.slice(0, end)).includes('***@');
}

/** Whether the authority that follows "scheme://" in a written address holds a backslash, a question mark or a number sign in
 * front of its last "@" and in front of its first slash. False for every other shape, which keeps maskUrl's result. */
function delimiterBeforeLastAt(written: string): boolean {
  const h = urlParserInput(written).replace(EDGE_INVISIBLE, '');
  const m = /^(?:[^\/\\?#@:]+:)?[\/\\]{2,}/.exec(h);
  if (m === null) return false;
  const tail = h.slice(m[0].length);
  const lastAt = tail.lastIndexOf('@');
  if (lastAt <= 0) return false;
  const slash = tail.indexOf('/');
  const end = slash >= 0 && slash < lastAt ? slash : lastAt;
  return /[\\?#]/.test(tail.slice(0, end));
}

/** Whether every text that one masked form shows stands in another one, in the same order. The escapes of the URL parser are
 * read back first, so that a space, %20 and the + of a query are the same text, and a backslash is the slash it becomes. */
function showsOnlyWhat(form: string, other: string): boolean {
  const plain = (text: string): string => text.replace(/\+/g, ' ').replace(/\\/g, '/').replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
  const within = plain(other);
  let from = 0;
  for (const piece of plain(form).split('***')) {
    const at = within.indexOf(piece, from);
    if (at < 0) return false;
    from = at + piece.length;
  }
  return true;
}

/**
 * A value that a person typed or passed in, as an error, a report or a form may repeat it (0.2.67, K6): the one masking
 * function of the command line and of the hosted check, which had two copies of its rules. The kind says what the value is.
 *
 * - "address", the default, is a URL or a base: the reading a link target gets comes first (0.2.43, PF2 and PF4 of the
 *   second outside masking run), then maskUrl for what the URL parser reads with a host. When the value holds an "@" and
 *   the parser finds no host (user:secret@example.com parses as an opaque URL, and some shapes do not parse at all), or
 *   it holds white space (0.2.50, F13: "https://example.com/p user:secret@other.example/q" parses, the space becomes %20
 *   in the path), everything up to the last "@" is shown as ***, whatever slashes, question marks or number signs come
 *   before it. What follows the last "@" has its query values masked and its fragment dropped. When the last "@" itself
 *   stands in a query value or in the fragment, the whole value is shown as *** (0.2.75): the text after that "@" is a part
 *   of what maskUrl hides. White space counts wherever it stands: a query value may end at a "&" of the password.
 *   This typed form and the masked parsed address can each hide text that the other one shows: the parsed one shows the
 *   password after a space, and up to 0.2.76 the typed one showed a password in a query name behind some user names that end
 *   in a character outside ASCII. So since 0.2.75 the form that shows only what the other shows too is taken, and "***" when
 *   neither does.
 * - "selector" is a CSS selector, which is no address and is shown as written when it holds no "@". One that holds an "@"
 *   is read as an address: the reading a link target gets, or everything up to the last "@" as ***, whatever the parser
 *   would read, so a selector that is a pasted URL with a password in its path never reaches a report (0.2.43; R1/n15).
 *
 * Line feeds and carriage returns are not changed here: a caller that prints on one line writes them as \n and \r itself.
 */
export function maskEnteredValue(value: string, kind: 'address' | 'selector' = 'address'): string {
  if (kind === 'selector') return value.includes('@') ? movedUserinfoMask(value) ?? `***@${value.slice(value.lastIndexOf('@') + 1)}` : value;
  // The reading a link target gets comes first (0.2.43, PF2 and PF4 of the second outside masking run): maskUrl alone
  // showed ftp://corp.example\erik:secret@example.com/ as ftp://corp.example/erik:secret@example.com/.
  const moved = movedUserinfoMask(value);
  if (moved !== null) return moved;
  const plain = trimHref(value).replace(/[\t\n\r]/g, '');
  const at = plain.lastIndexOf('@');
  if (at < 0) return maskUrl(value);
  let parsed: URL | null = null;
  try {
    parsed = new URL(plain);
  } catch {
    parsed = null;
  }
  if (parsed === null || parsed.host === '') return afterLastAt(plain, at);
  // A value that holds white space and an '@' takes the '***@' reading even when it parses with a host (0.2.50, F13 of
  // the outside review of 2026-12-05): "https://example.com/p user:secret@other.example/q" parses, the space becomes
  // %20 in the path, and maskUrl showed the password of the second address. A tab and a line break count too (0.2.75):
  // the parser drops them, so the test reads the value as it was typed and not `plain`. At its ends the parser drops a
  // space as well, and there they hide nothing: "https://example.com/@user" with a line break after it is that address.
  const typedForm = /\s/.test(trimHref(value)) ? afterLastAt(plain, at) : maskUrl(value);
  const parsedForm = maskUrl(parsed.href);
  if (showsOnlyWhat(parsedForm, typedForm)) return parsedForm;
  return showsOnlyWhat(typedForm, parsedForm) ? typedForm : '***';
}

/** A typed value as "***@" and the text after its last "@", which stands at `at`, or as "***" when that "@" stands in a query
 * value or in the fragment. */
function afterLastAt(plain: string, at: number): string {
  const head = plain.slice(0, at);
  const query = head.search(/[?#]/);
  if (query >= 0 && (head.includes('#') || head.slice(Math.max(query, head.lastIndexOf('&'))).includes('='))) return '***';
  // In a query the name that holds the "@" ends at the next "=" or "&", and what follows it is a value or another pair.
  const rest = plain.slice(at + 1);
  const stop = rest.search(query < 0 ? /[?#]/ : /[?#&=]/);
  const tail = stop < 0 ? rest : rest.slice(0, stop) + (rest[stop] === '?' ? '?***' : '');
  return '***@' + tail;
}

/**
 * What a report shows in place of an address that was typed on the command line, or null when that is the masked parsed
 * address (0.2.75), as for every address without an "@". Links resolved against an address that is not named by its parsed
 * form are shown as written. `href` is the parsed address.
 */
export function shownForEntry(typed: string, href: string): string | null {
  if (!typed.includes('@')) return null;
  const moved = movedUserinfoMask(typed);
  if (moved !== null) return moved;
  const shown = maskEnteredValue(typed);
  return shown === maskUrl(href) ? null : shown;
}

/** Masks query values, drops the fragment and removes user information of an absolute or relative href for
 * display. The user name goes with the password, because either one can be the secret. Up to 0.2.9 both
 * stayed in the output, and so in the error of a refused URL (found by an outside review 2026-09-22). It reads only what the
 * URL parser reads as user information: the shapes of movedUserinfoMask and the name:secret@host form are left to maskUrl,
 * and to the callers that read them first. */
export function maskHref(href: string): string {
  try {
    const u = new URL(href);
    u.username = '';
    u.password = '';
    const query = maskQueryNames(u.search, u.hash);
    if (query !== u.search) u.search = query;
    // One pass: a Set keeps the first-seen key order and merges duplicates, and the
    // masked query is built once with append. Calling searchParams.set for each key re-serializes the whole query
    // every time, which is quadratic in the number of keys (20 000 keys took tens of seconds). An empty
    // query is left as it is, so "?" stays "?".
    const maskedQuery = new URLSearchParams();
    for (const key of new Set<string>(u.searchParams.keys())) maskedQuery.append(key, '***');
    if (maskedQuery.toString() !== '') u.search = maskedQuery.toString();
    u.hash = '';
    return u.href;
  } catch {
    // Relative, protocol-relative or unparseable: mask by hand.
    const plain = withoutUserinfo(href);
    const hashAt = plain.indexOf('#');
    let h = hashAt >= 0 ? plain.slice(0, hashAt) : plain;
    const q = h.indexOf('?');
    if (q >= 0) {
      const params = h.slice(q + 1).split('&').map((kv) => (kv === '' ? kv : `${kv.split('=')[0]}=***`));
      h = `${h.slice(0, q)}?${params.join('&')}`;
    }
    return h;
  }
}

/** The query of a parsed address with every "name:secret@host.example/path" in it masked, when the query or the fragment holds
 * a character outside ASCII right in front of a colon (0.2.77). maskBareUserinfo reads the address as it was written, where a
 * space in the password ends the run. Here the space is percent-encoded and the password is read in full. The fragment is read
 * too, because it can end the host. A password that holds an equals sign keeps one, behind every name here. Without such a
 * character in front of a colon the query stays as it is. */
function maskQueryNames(search: string, hash: string): string {
  const read = search + hash;
  if (!/%[89a-f][0-9a-f]:/i.test(read)) return search;
  let out = '';
  let pos = 0;
  for (const s of findBareUserinfoSpans(read, true)) {
    if (s.at >= search.length) break;
    out += `${search.slice(pos, s.from)}***${search.slice(s.from, s.at).includes('=') ? '=' : ''}@`;
    pos = s.at + 1;
  }
  return out + search.slice(pos);
}

const SPECIAL_SCHEMES = new Set(['ftp', 'file', 'http', 'https', 'ws', 'wss']);

/** Leading characters a reader does not see but the URL parser keeps: the Unicode white space, U+0085, U+180E,
 * U+200B and U+FFFD, which the Markdown parser writes for a NUL, and since 0.2.47 every format character (category Cf,
 * such as U+2060, U+200C, U+200D, U+200E and U+00AD) and every default-ignorable code point. Since 0.2.66 (U3 of the outside
 * audit of 2026-12-15) it also holds U+2800 (braille blank), U+FFFC (object replacement character) and every noncharacter
 * code point, which are not format characters but are invisible in the same way. */
const EDGE_INVISIBLE = new RegExp('^[\\s\\x7f-\\x9f' + String.fromCharCode(0x85, 0x180e, 0x200b, 0xfffd, 0x2800, 0xfffc) + '\\p{Cf}\\p{Default_Ignorable_Code_Point}\\p{Noncharacter_Code_Point}]+', 'u');

/** Every character that is not a printable ASCII character (U+0021 to U+007E), anywhere in a target (0.2.67, K1). The
 * shape of a target is decided without them: a reader does not see an invisible character, and a space, a combining mark
 * or U+FFFD between two slashes hides the authority from the URL parser just as U+200B does, so `/` + U+2003 + `/user:secret@host/x`
 * reads as an authority although the parser reads a path. A list of such characters was extended one class at a time
 * (0.2.47, 0.2.66) and each outside review found the next class; the rule is the complement of the characters a path
 * is written with instead of a list. The target is then read as written, so what is shown is decided as before. */
const INVISIBLE_ANYWHERE = /[^\x21-\x7e]/gu;
const INVISIBLE_PROBE = /[^\x21-\x7e]/u;
/** The characters that docs/masking.md names as invisible: control and format characters, default-ignorable code points,
 * line and paragraph separators, noncharacters, U+FFFC and U+2800. Only these are taken out of a host to read what is
 * left (0.2.67, K2): a host that holds a letter outside ASCII is shown as written, and so is one that holds a combining
 * mark or U+FFFD, which are text. */
const INVISIBLE_LISTED = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\p{Noncharacter_Code_Point}\uFFFC\u2800]/gu;
/** A written authority start: an optional scheme word, then two slashes or backslashes. */
const AUTHORITY_START = /^(?:([a-z][a-z0-9+.-]*):)?[\/\\]{2}/i;

/**
 * What a report shows in place of a link target whose user information the URL parser and a person may read at
 * different places, or null when maskHref and maskBareUserinfo show the target safely. It is decided from the written
 * target alone, whatever the base, so one link reads the same in every finding, the way turva-llms-txt-validator
 * shows an ambiguous address: only the scheme and "//***", or "***" when the text before the colon may itself be the
 * user name. Found by an outside fuzz run of 0.2.40 on 2026-11-22 (P3-1) and by four independent checks of 0.2.41
 * before release. Only a target that holds an "@" counts, and these shapes are masked:
 *
 * - a special scheme with fewer than two slashes or backslashes after its colon, as in `https:/user:secret@host/x`.
 *   Against a base of the same scheme the parser reads a relative path, so `https://example.com/user:secret@host/x`
 *   was shown.
 * - an authority, after two slashes (or backslashes, for a special scheme or no scheme), with a backslash, "?" or "#"
 *   before the last "@" and before the first "/", as in `https://CORP\erik:secret@host/x` or
 *   `https://user:x?secret@host/x`. The parser ends the host there, so the secret was shown in a path or as a query
 *   name. `https://example.com?e=a@b.com` reads the same way and is masked too.
 * - an authority that the parser refuses, as with the port `pa` in `https://user:pa/ss?secret@host`.
 * - a `file:` URL. Its host is empty, so `file:///user:secret@host` kept the user information in its path.
 * - a non-special scheme with no "//", or with an empty authority as in `gopher:///user:secret@host`, whose text
 *   before the last "@" holds a colon, as in `gopher:user:secret@host`, which the parser reads as an opaque path. Not
 *   for an address scheme such as mailto, and not for `user:secret@host.example/p`, whose user name is the scheme
 *   word and which maskBareUserinfo masks.
 * - a scheme word that the parser refuses, as in `user_name:secret@host`, `my_app:user:secret@host` or
 *   `ht tps:/user:secret@host`, which resolves as a relative path.
 * - any target with an "@" after a leading Unicode space or U+FFFD, which the parser keeps, so it reads the whole
 *   target as a relative path. Only *** is shown then.
 * - a relative target with a "?" or "#" before its last "@" and a colon between them, as in `u?x:secret@host`,
 *   which put the secret into a query name. Only *** is shown.
 * - a relative target with no "/" before its last "@" and a colon before that "@", when no scheme word stands before
 *   the colon: a Windows domain user as in `CORP\erik:secret@host/p`, an empty user name as in `:secret@host/p` and an
 *   "@" in the user name as in `erik@:secret@host/p`. The parser resolves each of them as a path, and maskBareUserinfo
 *   needs a label. Only *** is shown (independent rerun of 0.2.41, 2026-11-22).
 *
 * Not masked, and named in docs/masking.md: a password that starts with "/" or with digits and "/", as in
 * `https://user:/secret@host`, which the parser reads as a host, a port and a path and which text alone cannot tell
 * from a path that holds an "@", such as `https://localhost:8080/team@example.com`; and a relative path such as
 * `/user:secret@host`, which both readers take as a path.
 */
export function movedUserinfoMask(written: string): string | null {
  const own = urlParserInput(written);
  const h = own.replace(EDGE_INVISIBLE, '');
  if (!h.includes('@')) return null;
  // A leading invisible character makes the parser read the whole target as a relative path, whatever follows it, so
  // nothing of it is shown (fifth independent check: U+2003 before user:secret@host/p or https:///user:secret@host).
  if (h !== own) return '***';
  // An invisible character inside the target (0.2.66, U3): a reader sees the text without it, the URL parser keeps it.
  // The text without them is read by these rules first. A target that only reads as an authority once they are gone, as
  // in "/" + U+200B + "/user:secret@host/x", shows "//***" (or its scheme and "//***"), because the parser reads a path.
  if (INVISIBLE_PROBE.test(h)) {
    const clean = h.replace(INVISIBLE_ANYWHERE, '');
    if (clean !== h) {
      const cleanMask = movedUserinfoMask(clean);
      if (cleanMask !== null) return cleanMask;
      const seen = AUTHORITY_START.exec(clean);
      if (seen !== null && !AUTHORITY_START.test(h)) return seen[1] === undefined ? '//***' : `${seen[1].toLowerCase()}://***`;
      // Fifth check round of 0.2.67: a gap after two slashes, as in "//" + U+2800 + "/user:secret@host/x". Both forms
      // start like an authority, but the URL parser reads the gap as the host and the rest as a path, while the text
      // without the gap ("///user:secret@host/x") carries user information. The parser and a reader disagree, so only
      // the scheme and "//***" are shown.
      if (seen !== null && parsedUserinfo(clean) && !parsedUserinfo(h)) {
        return seen[1] === undefined ? '//***' : `${seen[1].toLowerCase()}://***`;
      }
    }
    // A user information that only shows once the listed invisible characters are gone, as in "user:secret@host" + U+200B
    // + ".example/p" (0.2.67, K2): the text without them holds a bare user information that the written text, whose
    // host is no host to maskBareUserinfo, does not show. The masked form of the text without them is shown.
    const behind = bareBehindInvisible(h);
    if (behind !== null) return behind;
  }
  // The scheme word runs to the first colon unless a slash, backslash, ?, # or @ comes first, so "ht tps:" is a word
  // the parser refuses, not a relative path (fifth check).
  const word = /^([^\/\\?#@:]+):/.exec(h);
  if (word !== null && !/^[a-z][a-z0-9+.-]*$/i.test(word[1]!)) return '***';
  const name = word === null ? '' : word[1]!.toLowerCase();
  // An address scheme is read as an address, shown as written, unless two slashes or backslashes follow its colon
  // (0.2.67, K4): mailto:///user:secret@host and sip://user:pa?secret@host are authorities, and are read as one.
  if (ADDRESS_SCHEMES.has(name) && !/^[\/\\]{2}/.test(h.slice(word![0].length))) return null;
  const special = word === null || SPECIAL_SCHEMES.has(name);
  const rest = word === null ? h : h.slice(word[0].length);
  const shown = word === null ? '//***' : `${name}://***`;
  const isSlash = (c: number) => c === 0x2f || (special && c === 0x5c);
  if (!(rest.length >= 2 && isSlash(rest.charCodeAt(0)) && isSlash(rest.charCodeAt(1)))) {
    if (word === null) {
      // A relative target with a ? or # before its last @ and a colon between them, as in u?x:secret@host, put the
      // secret into a query name against a base (fifth check), so nothing of it is shown.
      const lastAt = h.lastIndexOf('@');
      const cut = h.search(/[?#]/);
      if (cut >= 0 && h.slice(cut, lastAt).includes(':')) return '***';
      // A colon before the last @ and no slash before it, with no scheme word in front of the colon: CORP\erik:secret@,
      // :secret@ and erik@:secret@ resolved as a path and were shown whole (n3 to n5 of the rerun of 0.2.41).
      const before = h.slice(0, lastAt);
      return before.includes(':') && !before.includes('/') ? '***' : null;
    }
    if (special) return shown;
    const before = rest.slice(0, rest.lastIndexOf('@'));
    if (before.includes(':')) return `${name}:***`;
    // user:secret#x@host.example/p, user:ab?secret@host/p, user:secret x@host/p and user:secret\x@host/p: the secret
    // stands in front of a delimiter that ends the span maskBareUserinfo reads, so only the scheme word is shown, as
    // for a colon in the user information (0.2.43, PL1 and PF3 of the second outside masking run). A one-letter
    // word is a drive letter, as in C:\dir\file@2x.png, and stays.
    if (name.length > 1 && /[\s#?\\]/.test(before)) return `${name}:***`;
    return null;
  }
  if (name === 'file') return shown;
  // A non-special scheme with an empty authority, as in gopher:///user:secret@host, keeps the rest in its path.
  if (!special && rest.charCodeAt(2) === 0x2f) return `${name}:***`;
  let k = 2;
  while (k < rest.length && isSlash(rest.charCodeAt(k))) k++;
  const tail = rest.slice(k);
  const lastAt = tail.lastIndexOf('@');
  if (lastAt <= 0) return null;
  const slash = tail.indexOf('/');
  const end = slash >= 0 && slash < lastAt ? slash : lastAt;
  if (/[\\?#]/.test(tail.slice(0, end))) return shown;
  try {
    new URL(word === null ? `https:${h}` : h);
  } catch {
    return shown;
  }
  return null;
}

/**
 * Marks the links of the blocks whose written target is relative, when the base they were resolved against hides user
 * information: either baseMasked says so (a base that a redirect with such a Location produced) or movedUserinfoMask
 * reads the base itself as one of its shapes, as in `https://CORP\erik:secret@host/dir/`. The parser reads that base
 * as host "corp" and the user information as its path, so every relative link resolved against it carried the secret,
 * and a report showed it (n6 of the rerun of 0.2.41, 2026-11-22). A marked link is shown as it was written, not as it
 * was resolved. Display only: the comparison keeps the resolved target.
 *
 * Since 0.2.75, with `page`, the address of the page and the form a report shows it in, a link such as #x that leads to the
 * page itself carries that form: as it is written it names no address, and its side of a finding was empty.
 */
export function markBaseMaskedLinks(
  blocks: ReadonlyArray<{ links: Array<{ rawHref: string; resolved: string | null; baseMasked?: boolean; pageShown?: string }> }>,
  bases: ReadonlyArray<string | null | undefined>,
  baseMasked: boolean,
  page?: { base: string | null | undefined; shown: string | undefined },
): void {
  if (!baseMasked && !bases.some((b) => typeof b === 'string' && movedUserinfoMask(b) !== null)) return;
  const withoutFragment = (address: string): string => address.split('#', 1)[0]!;
  // The base is an address of its own, so it is parsed alone and not as a target.
  const own = page?.base && URL.canParse(page.base) ? new URL(page.base).href : null;
  for (const block of blocks) {
    for (const link of block.links) {
      if (own !== null && link.resolved !== null && withoutFragment(link.resolved) === withoutFragment(own)) link.pageShown = page!.shown;
      let absolute = false;
      try {
        absolute = isAbsoluteWhateverTheBase(link.rawHref);
      } catch {
        absolute = false;
      }
      if (!absolute) link.baseMasked = true;
    }
  }
}

// Bases of every special scheme, to see whether a target depends on its base at all.
// The file base has a host of its own, so that a file base whose host is real does not count as the base of an absolute
// target such as file:/sub, which resolves to the host of the base (0.2.50, F49 of the outside review of 2026-12-05).
const PROBE_BASES = ['http://base.invalid/dir/', 'https://base.invalid/dir/', 'ws://base.invalid/dir/', 'wss://base.invalid/dir/', 'ftp://base.invalid/dir/', 'file://base.invalid/dir/'];

/**
 * Whether a target resolves to the same address against every base. "https:subpage" parses on its own as
 * https://subpage/, but against an https base it is a relative reference (the URL standard keeps the base when the
 * scheme is the base's special scheme and no slashes follow), so a base that hides user information put its password
 * into the resolved address and the report showed it (K1 of 0.2.45, R2.1 of the 2026-12-01 review). Up to 0.2.44 a
 * target that parsed alone counted as absolute.
 */
function isAbsoluteWhateverTheBase(rawHref: string): boolean {
  const alone = resolveHref(rawHref, null);
  if (alone === null) return false;
  return PROBE_BASES.every((b) => resolveHref(rawHref, b) === alone);
}

/**
 * The href without its user information. The authority is found where the URL parser looks for it: after
 * "scheme:" and any slashes or backslashes for a special scheme, after "//" for any other scheme, and after two
 * slashes or backslashes when there is no scheme, because a relative reference in a web page resolves against
 * an http or https base. When the parser reads the address, the user information ends at the last '@' before
 * the authority ends, so an '@' in a path stays. When the parser refuses the address, nothing tells which '@'
 * ends the user information, so everything up to the last '@' before the query or the fragment is shown as ***.
 * The mask is visible on purpose. Three review rounds on 2026-09-22 measured every rule that guessed: stopping
 * at the first slash returned a password that holds a slash, reading to the last '@' made a host vanish without
 * a trace, and telling user:password from host:port by the digits did both. The
 * string is first read the way the parser reads it (urlParserInput), so a tab or newline cannot hide a
 * delimiter.
 */
function withoutUserinfo(href: string): string {
  const h = urlParserInput(href);
  const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(h);
  const special = scheme === null || SPECIAL_SCHEMES.has(scheme[0].slice(0, -1).toLowerCase());
  const isSlash = (c: number) => c === 0x2f || (special && c === 0x5c);
  const from = scheme ? scheme[0].length : 0;
  let j = from;
  while (j < h.length && isSlash(h.charCodeAt(j))) j++;
  const hasAuthority = scheme === null ? j - from >= 2 : special || h.startsWith('//', from);
  if (!hasAuthority) return href;
  if (scheme !== null && !special) j = from + 2;
  let parsed: URL | null = null;
  try {
    parsed = new URL(h, scheme === null ? 'https://base.invalid/' : undefined);
  } catch {
    parsed = null;
  }
  let at = -1;
  for (let k = j; k < h.length; k++) {
    const c = h.charCodeAt(k);
    if (c === 0x3f || c === 0x23 || (parsed !== null && isSlash(c))) break;
    if (c === 0x40) at = k;
  }
  if (at < 0) return href;
  return h.slice(0, j) + (parsed === null ? '***@' : '') + h.slice(at + 1);
}

/** The URL-like string with what maskHref hides taken out: user information, query values and the fragment.
 * Query names stay, as they do in maskHref. */
function withoutUrlSecrets(url: string): string {
  let h = withoutUserinfo(url);
  const hashAt = h.indexOf('#');
  if (hashAt >= 0) h = h.slice(0, hashAt);
  const q = h.indexOf('?');
  if (q < 0) return h;
  const params = h.slice(q + 1).split('&').map((kv) => {
    const eq = kv.indexOf('=');
    return eq < 0 ? kv : kv.slice(0, eq + 1);
  });
  return `${h.slice(0, q)}?${params.join('&')}`;
}

/** Describes how two hrefs differ without revealing masked parts. */
export function hrefDifference(a: string, b: string): string {
  const parse = (h: string) => {
    try {
      const u = new URL(h, 'http://relative.invalid/');
      return { path: `${u.origin}${u.pathname}`, query: u.search, hash: u.hash };
    } catch {
      return { path: h, query: '', hash: '' };
    }
  };
  const x = parse(a);
  const y = parse(b);
  const parts: string[] = [];
  if (x.path !== y.path) parts.push('path or host');
  if (x.query !== y.query) parts.push('query');
  if (x.hash !== y.hash) parts.push('fragment');
  return parts.length ? parts.join(', ') : 'nothing visible';
}

export type HrefRelation = 'same' | 'different' | 'uncertain';

/**
 * Whether a relative reference can be ruled out as pointing to a resolved URL under every possible base (0.2.51, F16 of
 * the outside review of 2026-12-05). The comparison asks it when one link was resolved only through the page's own
 * <base href> and the other has no base: /a and /b differ under every base, so a <base href> on the page must not turn
 * that provable difference into a warning. It answers true only when it is sure, and false whenever some base could make
 * the reference equal to the URL, so false is the safe answer:
 * - an http or https URL is compared by its parts below; a URL of any other scheme (mailto:, tel:, javascript:, ftp:)
 *   that is written absolute on its side is ruled out for every relative reference, because the base of a page is an
 *   http or https address and a relative reference keeps the scheme of its base (0.2.62, X-09cebc5bd0). A URL that the
 *   page's own <base href> gave another scheme (viaBase) is compared by its parts like an http one, so the same relative
 *   form written on both sides stays unproven, as docs/reference.md says for a declared <base href>;
 * - a root-relative reference (/p?q#f) fixes the path, query and fragment whatever the base is;
 * - a path-relative reference without "." or ".." segments (guide/a?q#f) fixes the end of the path, the query and the
 *   fragment, and the base supplies only the directory in front;
 * - a reference with an empty path (?q, #f) keeps the base path, so only the parts it writes constrain the URL;
 * - a network-path reference (//host/p) names its host, so against an http or https URL with no declared base it is
 *   compared by host, and by path, query and fragment when the host is the same (0.2.65, M9 of the outside audit of
 *   2026-12-15); against a URL of another scheme it is ruled out, as is an empty reference;
 * - a dot segment, an empty or network-path reference through a declared <base href>, or one the parser refuses: not
 *   ruled out.
 */
export function relativeHrefExcludes(rawHref: string, resolved: string, viaBase = false): boolean {
  let u: URL;
  try {
    u = new URL(resolved);
  } catch {
    return false;
  }
  const x = urlParserInput(rawHref);
  // The path part reads a backslash as a slash for an http or https base; a query or a fragment does not.
  const path = (x.split(/[?#]/, 1)[0] ?? '').replace(/\\/g, '/');
  const webTarget = u.protocol === 'http:' || u.protocol === 'https:';
  // A URL of another scheme (javascript:, mailto:, tel:) that no declared base gave: an empty or network-path reference
  // takes the http or https scheme of its base, so it can never equal it (0.2.65, M9).
  if (!viaBase && !webTarget && (x === '' || path.startsWith('//'))) return true;
  if (x === '') return false;
  const sr = schemeRelative(x);
  if (sr !== null) {
    // Against a base of another scheme it is an address of its own, and against one of its own scheme it is the reference
    // after the colon (0.3.1). The URL is ruled out when it is neither.
    if (URL.canParse(x) && new URL(x).href === u.href) return false;
    if (u.protocol !== `${sr.scheme}:`) return true;
    return relativeHrefExcludes(/^[^\/\\?#]*:/.test(sr.rest) ? `./${sr.rest}` : sr.rest, resolved, viaBase);
  }
  if (path.startsWith('//')) {
    if (viaBase || !webTarget) return false;
    // A network-path reference names its host, and its path, query and fragment, whatever the base is; only the scheme
    // comes from the base, so a different host or a different part is ruled out and an equal one is not.
    try {
      // The base must have the scheme of the URL for the two to meet, so the reference is read against that scheme (0.3.1).
      const nu = new URL(x, `${u.protocol}//h.invalid/`);
      // host includes a port that is not the default of the scheme, so another port is another origin.
      return nu.host !== u.host || nu.pathname !== u.pathname || nu.search !== u.search || nu.hash !== u.hash;
    } catch {
      return false;
    }
  }
  let n: URL;
  try {
    // Only the written parts are read from this: the path of a root-relative or path-relative reference does not depend
    // on the base, and neither do its query and fragment.
    n = new URL(x, 'https://h.invalid/');
  } catch {
    return false;
  }
  // Any other scheme: ruled out for a reference that is relative, that is, takes the scheme and host of the base given.
  if (!viaBase && u.protocol !== 'http:' && u.protocol !== 'https:') return n.protocol === 'https:' && n.host === 'h.invalid';
  if (path === '') {
    if (x.startsWith('#')) return u.hash !== n.hash;
    return u.search !== n.search || u.hash !== n.hash;
  }
  if (path.startsWith('/')) return u.pathname !== n.pathname || u.search !== n.search || u.hash !== n.hash;
  if (path.split('/').some((s) => /^(?:\.|%2e){1,2}$/i.test(s))) return false;
  return !u.pathname.endsWith('/' + n.pathname.slice(1)) || u.search !== n.search || u.hash !== n.hash;
}

/** The parts of a reference such as "https:x" or "https:/x", which the URL parser reads as relative against a base of the
 * same scheme and as an address of its own against any other, or null for every other reference. Only http and https
 * count, because the address of a page has one of the two. The argument is what urlParserInput returns. */
function schemeRelative(input: string): { scheme: string; rest: string } | null {
  const m = /^(https?):(?![\/\\]{2})/i.exec(input);
  return m === null ? null : { scheme: m[1]!.toLowerCase(), rest: input.slice(m[0].length) };
}

/**
 * A target as a reference from the address of the page, when the page declares a relative <base href> and that address is
 * not known (0.3.1): "login" through "/other/" is "/other/login", and "/login" through "//host.example/" is
 * "//host.example/login". Null when it cannot be written so, because the target or the base reads differently against an
 * http and an https page (schemeRelative).
 */
export function referenceThrough(base: string, target: string): string | null {
  const l = urlParserInput(target);
  // The parser drops white space at the end of a reference, so what stood in front of the "#" is written as it reads it there.
  const b = urlParserInput(base).split('#', 1)[0]!.replace(/[\x00-\x20]+$/, encodeURIComponent);
  if (schemeRelative(l) !== null || schemeRelative(b) !== null) return null;
  // A target with another scheme that the parser refuses stays what it is.
  if (/^[a-z][a-z0-9+.-]*:/i.test(l)) return l;
  const pathOf = (x: string): string => x.split(/[?#]/, 1)[0]!.replace(/\\/g, '/');
  const lp = pathOf(l);
  if (lp.startsWith('//')) return l;
  const tail = l.slice(lp.length);
  const bp = pathOf(b).replace(/^\/{2,}/, '//');
  const host = /^\/\/[^/]*/.exec(bp)?.[0] ?? '';
  if (lp.startsWith('/')) return host + lp + tail;
  let path = bp.slice(host.length);
  if (host !== '' && path === '') path = '/';
  // A last segment of dots is a directory to the parser.
  if (/(?:^|\/)(?:\.|%2e){1,2}$/i.test(path)) path += '/';
  if (lp !== '') return host + path.slice(0, path.lastIndexOf('/') + 1) + lp + tail;
  if (tail.startsWith('?')) return host + path + tail;
  return host + path + b.slice(pathOf(b).length) + tail;
}

/**
 * The string the URL parser actually reads (WHATWG URL, basic URL parser): leading and trailing C0 controls
 * and spaces are removed, and so is every ASCII tab and newline wherever it is. ".\t./guide" is "../guide" to
 * the parser, so counting ".." segments in the raw text found none where the parser climbs one (found by an
 * outside review, 2026-09-12).
 */
function urlParserInput(href: string): string {
  let start = 0;
  let end = href.length;
  while (start < end && href.charCodeAt(start) <= 0x20) start++;
  while (end > start && href.charCodeAt(end - 1) <= 0x20) end--;
  return href.slice(start, end).replace(/[\t\n\r]/g, '');
}

/**
 * How two references relate when neither could be resolved, which is the case for two relative
 * links and no base URL. A textual difference alone does not make two targets different: ./guide
 * and guide are the same address under every base. Both references are first reduced to the string the URL
 * parser reads (urlParserInput), so the segment counts and the kinds below describe what is resolved.
 *
 * 'same': the two resolve equal under synthetic bases that cover every way a base takes part in
 * resolution, so they are equal under any http or https base, which is the kind of base a web page has. The bases are two origins with different schemes, and
 * for each, two sets of names that share none (directory segment, file and query), each used as a
 * directory, a file and a file with a query, all deeper than any ".." segment in either reference. Two
 * name sets are needed because a reference that climbs above its start and descends again, such as
 * ../d//.., reuses the base's own segment names: under one set it can equal a different reference
 * (found by an independent property test 2026-09-12 before 0.2.6 was released).
 * 'different': the difference cannot depend on the base, because both are network-path references,
 * both are absolute-path references, both are relative-path references with a non-empty path and
 * no ".." segment, both are a query alone, or both are a fragment alone (the last two since 0.3.1).
 * 'uncertain': anything else, because some base could make the two meet
 * (../guide and guide are equal at the root, ?q and ./?q under a directory base).
 */
export function relativeHrefRelation(a: string, b: string, forms: HrefForms = new HrefForms()): HrefRelation {
  const x = forms.of(a);
  const y = forms.of(b);
  if (x.input === y.input) return 'same';
  // Any depth past the ".." segments of both will do. A power of two keeps the number of different depths small.
  const depth = 2 ** Math.ceil(Math.log2(Math.max(x.dotDots, y.dotDots) + 1));
  const rx = forms.resolveAll(x, depth);
  const ry = forms.resolveAll(y, depth);
  if (rx === null || ry === null) return 'different';
  if (rx === ry) return 'same';
  const sx = schemeRelative(x.input);
  const sy = schemeRelative(y.input);
  if (sx !== null || sy !== null) {
    // Two of the shape "https:/x" differ for certain when both of their readings do (relativeHrefExcludes).
    const alone = (input: string): string | null => (URL.canParse(input) ? new URL(input).href : null);
    if (sx === null || sy === null) {
      // One of them only: on a page of its scheme it is the reference after the colon, on any other an address of its own.
      const [own, other] = sx !== null ? [x.input, y.input] : [y.input, x.input];
      const rest = (sx ?? sy)!.rest;
      const address = alone(own);
      return referencesApart(/^[^\/\\?#]*:/.test(rest) ? `./${rest}` : rest, other) && (address === null || referenceApartFrom(other, address)) ? 'different' : 'uncertain';
    }
    if (sx.scheme !== sy.scheme) return 'different';
    return alone(x.input) !== alone(y.input) && relativeHrefRelation(sx.rest, sy.rest, forms) === 'different' ? 'different' : 'uncertain';
  }
  return x.kind !== 'base-dependent' && x.kind === y.kind ? 'different' : 'uncertain';
}

/** What a relative reference fixes of its address whatever the base is. A null part comes from the base. */
interface FixedParts {
  hash: string;
  search: string | null;
  /** The whole path, of a reference that starts with a slash. */
  path: string | null;
  /** The end of the path, after a slash, of a reference with a path of its own; of one with "..", what follows the last. */
  end: string | null;
  /** For a path that depends on the page: the directories it climbs, and the segments it then adds, the last one included. */
  steps: { up: number; down: number } | null;
}

function fixedParts(href: string): FixedParts | null {
  const input = urlParserInput(href);
  if (schemeRelative(input) !== null || /^[a-z][a-z0-9+.-]*:/i.test(input)) return null;
  const path = input.split(/[?#]/, 1)[0]!.replace(/\\/g, '/');
  const tail = input.slice(path.length);
  const segments = path.split('/');
  let from = segments.length;
  while (from > 0 && !/^(?:\.|%2e){2}$/i.test(segments[from - 1]!)) from--;
  // "./" in front keeps a first segment with a colon from being read as a scheme.
  const own = path.startsWith('/') ? path : `./${segments.slice(from).join('/')}`;
  let u: URL;
  try {
    u = new URL(own + tail, 'https://h.invalid/');
  } catch {
    return null;
  }
  const steps = { up: 0, down: 0 };
  // An empty path keeps the last segment of the page's own address.
  segments.forEach((s, i) => {
    const dots = /^(?:\.|%2e){1,2}$/i.test(s);
    if (dots && s.replace(/%2e/gi, '.') === '..') {
      if (steps.down > 0) steps.down--;
      else steps.up++;
    }
    if (!dots || i === segments.length - 1) steps.down++;
  });
  return {
    hash: u.hash,
    search: path === '' && !tail.startsWith('?') ? null : u.search,
    path: path.startsWith('/') ? u.pathname : null,
    end: path === '' ? null : u.pathname,
    steps: path.startsWith('/') ? null : steps,
  };
}

/** Whether two paths that depend on the page have the same number of segments for some page, which two equal paths have.
 * A page's own directory is d segments deep, and a path never climbs above the root. */
function depthsMeet(a: { up: number; down: number }, b: { up: number; down: number }): boolean {
  const depth = (s: { up: number; down: number }, d: number): number => Math.max(0, d - s.up) + s.down;
  // Between the two climbs the difference moves by one for each directory, and outside them it stays.
  const first = depth(a, 0) - depth(b, 0);
  const deep = Math.max(a.up, b.up);
  const last = depth(a, deep) - depth(b, deep);
  return first === 0 || last === 0 || first < 0 !== last < 0;
}

/**
 * Whether two references lead to two addresses from every page, although relativeHrefRelation leaves them uncertain
 * because they are of two kinds: "/guide" and "other" never meet, and "/guide" and "guide" do at the root. Asked when a
 * relative <base href> made one of them out of a target of the other's kind (0.3.1).
 */
export function referencesApart(a: string, b: string): boolean {
  const x = fixedParts(a);
  const y = fixedParts(b);
  return x !== null && y !== null && partsApart(x, y);
}

/** The same for a reference and an address: whether no page can make the reference lead to the address (0.3.1). */
export function referenceApartFrom(reference: string, address: string): boolean {
  const x = fixedParts(reference);
  if (x === null || !URL.canParse(address)) return false;
  const u = new URL(address);
  return partsApart(x, { hash: u.hash, search: u.search, path: u.pathname, end: u.pathname, steps: null });
}

function partsApart(x: FixedParts, y: FixedParts): boolean {
  if (x.hash !== y.hash) return true;
  if (x.search !== null && y.search !== null && x.search !== y.search) return true;
  if (x.steps !== null && y.steps !== null && !depthsMeet(x.steps, y.steps)) return true;
  if (x.end === null || y.end === null) return false;
  if (x.path !== null && y.path !== null) return x.path !== y.path;
  if (x.path !== null) return !x.path.endsWith(y.end);
  if (y.path !== null) return !y.path.endsWith(x.end);
  return !x.end.endsWith(y.end) && !y.end.endsWith(x.end);
}

interface HrefForm {
  /** What the URL parser reads of the reference (urlParserInput). */
  input: string;
  /** The number of ".." segments in its path. */
  dotDots: number;
  kind: 'network' | 'absolute' | 'relative' | 'query' | 'fragment' | 'base-dependent';
  /** Its addresses under the synthetic bases of one depth, joined, or null when the parser refuses it. */
  resolved: Map<number, string | null>;
}

/** The most characters of resolved addresses that HrefForms keeps. */
const MAX_HREF_FORMS = 32 * 1024 * 1024;

/** What relativeHrefRelation works out of one reference, kept for the next pair it is part of (0.3.0). Pairing links by a
 * text they share compares every reference with many others, and up to 0.2.77 each pair resolved both against twelve
 * bases again. */
export class HrefForms {
  private readonly forms = new Map<string, HrefForm>();
  private kept = 0;

  of(href: string): HrefForm {
    let form = this.forms.get(href);
    if (form === undefined) {
      const input = urlParserInput(href);
      const slashed = input.replace(/\\/g, '/');
      const path = slashed.split(/[?#]/, 1)[0] ?? '';
      const dotDots = path.split('/').filter((s) => /^(?:\.|%2e){2}$/i.test(s)).length;
      const kind = slashed.startsWith('//') ? 'network' : slashed.startsWith('/') ? 'absolute' : path !== '' ? (dotDots === 0 ? 'relative' : 'base-dependent') : input.startsWith('?') ? 'query' : input.startsWith('#') ? 'fragment' : 'base-dependent';
      form = { input, dotDots, kind, resolved: new Map() };
      this.keep(input.length);
      this.forms.set(href, form);
    }
    return form;
  }

  resolveAll(form: HrefForm, depth: number): string | null {
    const known = form.resolved.get(depth);
    if (known !== undefined) return known;
    let joined: string | null;
    try {
      joined = syntheticBases(depth).map((base) => new URL(form.input, base).href).join(' ');
    } catch {
      joined = null;
    }
    this.keep(joined?.length ?? 0);
    form.resolved.set(depth, joined);
    return joined;
  }

  /** Starts again from nothing when the limit is reached. */
  private keep(length: number): void {
    this.kept += length;
    if (this.kept <= MAX_HREF_FORMS) return;
    this.forms.clear();
    this.kept = length;
  }
}

function syntheticBases(depth: number): string[] {
  const bases: string[] = [];
  for (const origin of ['https://base.invalid/', 'http://other.invalid/']) {
    for (const [segment, file, query] of [['d', 'f', '?q'], ['e', 'g', '?r']] as const) {
      const dir = origin + `${segment}/`.repeat(depth);
      bases.push(dir, dir + file, dir + file + query);
    }
  }
  return bases;
}
