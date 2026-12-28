// Markdown extraction into the shared block model: mdast-util-from-markdown with the GFM extensions reads the Markdown,
// render.ts writes it as HTML, and html.ts reads that HTML with the parser and the rules of the page (0.3.0).

import { fromMarkdown, type Extension as MdastExtension } from 'mdast-util-from-markdown';
import { gfm } from 'micromark-extension-gfm';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import type { Nodes, Parent, Root, RootContent } from 'mdast';
import type { Construct, Extension, TokenizeContext } from 'micromark-util-types';
import type { Extraction, ExtractionIssue } from './model.js';
import { extractHtml, MAX_NESTING_DEPTH } from './html.js';
import { bareUserinfoSpansOf, decodeBasicReferences, displayJoin, movedUserinfoSpansOf, excerpt, insideHiddenUrlPart, insideUserinfoSpan, keepAuthorityControls, userinfoSpansOf, type UserinfoSpan } from './normalize.js';
import { renderMarkdown, TableFillStop, type Rendered, type RenderHooks } from './render.js';

export interface MarkdownExtractOptions {
  baseUrl?: string | null;
  /** The base came from a redirect whose Location hides user information (markBaseMaskedLinks). */
  baseMasked?: boolean;
  /** What a report shows for the base, used for a link to the page itself when the base is masked. */
  shownBase?: string;
  /**
   * 'keep' (default): nothing is removed; a document that starts with a fence that looks like YAML front
   * matter is compared as written and flagged with a warning. 'strip': the user has said the document
   * carries front matter, so the leading fenced block is removed and reported as info.
   */
  frontMatter?: 'keep' | 'strip';
  /** Deepest node nesting accepted in the parsed Markdown tree. Default MAX_NESTING_DEPTH. */
  maxDepth?: number;
}

export class MarkdownExtractError extends Error {}

/** Deepest node nesting of a Markdown tree, counted with an explicit stack. */
function treeDepth(tree: Root): number {
  let max = 0;
  const stack: Array<[Nodes, number]> = [[tree, 0]];
  while (stack.length > 0) {
    const [n, d] = stack.pop()!;
    if (d > max) max = d;
    if ('children' in n) for (const c of (n as Parent).children) stack.push([c as Nodes, d + 1]);
  }
  return max;
}

/** The source of a Markdown document with the user information found in it, computed when the first literal autolink asks. */
interface MaskSource {
  /** The text handed to the parser, which the node offsets point into. */
  source: string;
  userinfo?: UserinfoSpan[];
  bareUserinfo?: UserinfoSpan[];
  movedUserinfo?: UserinfoSpan[];
  /** The user information of the source with the white space the display drops left in as tabs (isMaskedAutolink). */
  keptUserinfo?: UserinfoSpan[];
}

/** Whether a Markdown link node is a GFM literal autolink inside userinfo spans that must be masked in the report. */
function isMaskedAutolink(ctx: MaskSource, node: { position?: Nodes['position'] }): boolean {
  // A GFM literal autolink starts with neither [ nor <. One that GFM found inside a hidden part of another URL
  // is compared as usual but shown masked (0.2.12). So is one that starts inside the user information of an
  // address, scheme included, which GFM cuts at white space: the head of "https://user:pa ss@host/" is a link of
  // its own, and so is the tail "ss@host" read as an e-mail address. The same holds for the "secret@host.example"
  // that GFM reads out of user:secret@host.example/path, which has no scheme separator (0.2.40).
  const at = node.position?.start.offset;
  return at !== undefined && isLiteralAutolink(ctx, node) && isHiddenAt(ctx, at);
}

/** One that GFM found only in the text of the tree has no position. Every link that the Markdown writes out has one. */
function isLiteralAutolink(ctx: MaskSource, node: { position?: Nodes['position'] }): boolean {
  const at = node.position?.start.offset;
  return at === undefined || (ctx.source[at] !== '[' && ctx.source[at] !== '<');
}

/** Whether a position of a text lies in a part of an address that a report hides. */
function isHiddenAt(ctx: MaskSource, at: number): boolean {
  if (insideHiddenUrlPart(ctx.source, at)) return true;
  if (ctx.source.includes('//')) {
    ctx.userinfo ??= userinfoSpansOf(ctx.source);
    if (insideUserinfoSpan(ctx.userinfo, at)) return true;
  }
  if (ctx.source.includes('@')) {
    ctx.bareUserinfo ??= bareUserinfoSpansOf(ctx.source);
    if (insideUserinfoSpan(ctx.bareUserinfo, at)) return true;
    // A link read out of a token that the report text masks as moved user information (0.2.43), as the
    // e-mail address in ":secret@host.example/x".
    ctx.movedUserinfo ??= movedUserinfoSpansOf(ctx.source);
    if (insideUserinfoSpan(ctx.movedUserinfo, at)) return true;
    // The indentation after a line break inside user information belongs to the break, as the display reads it (0.2.59, n54
    // of the review of 2026-12-10): "https://user:", a line break, two spaces and "secret@host/p" hides the secret in the text,
    // so the link GFM reads out of it is shown masked too.
    if (ctx.source.includes('//')) {
      ctx.keptUserinfo ??= userinfoSpansOf(keepAuthorityControls(ctx.source));
      if (insideUserinfoSpan(ctx.keptUserinfo, at)) return true;
    }
    if (ctx.source.includes('&') && maskedAfterReferences(ctx.source, at)) return true;
  }
  return false;
}

/** Whether the position of a link lies in user information that the token around it hides once its character references
 * are decoded: "https&colon;&sol;&sol;user&colon;secret@host/p" is that address as the reader sees it (0.2.59, n54). A
 * token longer than the window is left as it is. */
function maskedAfterReferences(source: string, at: number): boolean {
  const WINDOW = 4096;
  const isEdge = (c: string) => /\s/u.test(c);
  let start = at;
  while (start > 0 && at - start < WINDOW && !isEdge(source[start - 1]!)) start--;
  let stop = at;
  while (stop < source.length && stop - at < WINDOW && !isEdge(source[stop]!)) stop++;
  const token = source.slice(start, stop);
  if (!token.includes('&') || !token.includes('@')) return false;
  const decoded = decodeBasicReferences(token);
  if (decoded === token) return false;
  const offset = decodeBasicReferences(source.slice(start, at)).length;
  return (
    insideUserinfoSpan(userinfoSpansOf(decoded), offset) ||
    insideUserinfoSpan(bareUserinfoSpansOf(decoded), offset) ||
    insideUserinfoSpan(movedUserinfoSpansOf(decoded), offset) ||
    insideHiddenUrlPart(decoded, offset)
  );
}

/** The text pieces of a footnote definition for the report excerpt, in order; displayJoin reads them. */
function footnoteParts(node: Nodes, out: string[] = []): string[] {
  if ('value' in node && typeof (node as { value?: unknown }).value === 'string') out.push((node as { value: string }).value);
  else if ('children' in node) for (const c of (node as Parent).children) footnoteParts(c as Nodes, out);
  else out.push('');
  return out;
}

const YAML_LINE = /^(?:[A-Za-z0-9_.-]+\s*:(?:\s|$)|\s+\S|-\s|#)/;
// The fence is "---", a body and a closing "---" or "...". An opening "---" followed at once by "..." is an empty front
// matter closed by the YAML document end marker (0.2.45, R14.3 of the 2026-12-01 review: the "..." stayed a paragraph);
// a pair of "---" lines with nothing between them is still no front matter.
const FENCE_RE = /^(?:\ufeff)?---[ \t]*(?:\r\n|\r(?!\n)|\n)(?:\.\.\.[ \t]*(?=\r\n|\r|\n|$)|([\s\S]*?)(?:\r\n|\r(?!\n)|\n)(?:---|\.\.\.))[ \t]*(?:\r\n|\r(?!\n)|\n|$)/;

interface FrontMatterScan {
  /** Text handed to the parser. */
  text: string;
  /** Number of source lines removed (0 when nothing was removed). */
  skippedLines: number;
  /** A leading fenced block exists and every non-empty line in it looks like YAML. */
  looksLikeYaml: boolean;
  /** Content between the fences, for the report excerpt. */
  body: string;
}

/**
 * Front matter is never removed on guesswork. With 'keep' the source is parsed as written and a leading
 * fenced block that looks like YAML only raises a warning (strict fails). With 'strip' the user has
 * declared that the document carries front matter, so the leading fenced block is removed and reported.
 */
function scanFrontMatter(source: string, mode: 'keep' | 'strip'): FrontMatterScan {
  const m = FENCE_RE.exec(source);
  if (!m) return { text: source, skippedLines: 0, looksLikeYaml: false, body: '' };
  const body = m[1] ?? '';
  const nonEmpty = body.split(/\r\n|\r|\n/).filter((l) => l.trim() !== '');
  const looksLikeYaml = nonEmpty.length > 0 && nonEmpty.every((l) => YAML_LINE.test(l));
  if (mode === 'keep') return { text: source, skippedLines: 0, looksLikeYaml, body };
  const skippedLines = m[0].split(/\r\n|\r|\n/).length - (/[\r\n]$/.test(m[0]) ? 1 : 0);
  return { text: source.slice(m[0].length), skippedLines, looksLikeYaml, body };
}

function collectDefinitions(tree: Root): Map<string, { url: string; title: string | null }> {
  const defs = new Map<string, { url: string; title: string | null }>();
  const visit = (node: Nodes) => {
    if (node.type === 'definition') {
      if (!defs.has(node.identifier)) defs.set(node.identifier, { url: node.url, title: node.title ?? null });
      return;
    }
    if ('children' in node) for (const c of (node as Parent).children) visit(c as Nodes);
  };
  visit(tree);
  return defs;
}

// micromark ends an unquoted attribute value at a slash, so <svg data-url=https://example.com/> and <a href=/docs/page>
// are no HTML tags for it and the tag is read as text, while the CommonMark specification and every HTML parser let such
// a value hold slashes (0.2.45, R14.2 of the 2026-12-01 review). The slashes inside the unquoted values of complete
// opening tags are swapped for a private-use character, which is one UTF-16 unit like the slash so no offset moves, and
// swapped back in every string of the tree.

/** A private-use character that the text does not hold (0.3.0), or null when it holds all 6 400 of them. Up to 0.2.77 the
 * character was always U+E000, so one such character anywhere in a document, as an icon font writes it, left every tag
 * with a slash in an unquoted value as text. */
function unusedCharacter(text: string): string | null {
  for (let code = 0xe000; code <= 0xf8ff; code++) {
    const c = String.fromCharCode(code);
    if (!text.includes(c)) return c;
  }
  return null;
}

/** The most a candidate tag is scanned, so a hostile run of "<a" and quotes costs a bounded amount per "<". */
const MAX_TAG_SCAN = 4096;
const isTagSpace = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
const isTagNameChar = (c: number) => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39) || c === 0x2d;
const isAttrStart = (c: number) => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f || c === 0x3a;
const isAttrChar = (c: number) => isAttrStart(c) || (c >= 0x30 && c <= 0x39) || c === 0x2e || c === 0x2d;

/** The positions of the slashes inside unquoted attribute values of the complete opening tag that starts at i, and the
 * position after its ">"; null when the text at i is not a complete opening tag within the scan limit. */
function scanOpenTag(s: string, i: number): { end: number; slashes: number[] } | null {
  const limit = Math.min(s.length, i + MAX_TAG_SCAN);
  const slashes: number[] = [];
  let j = i + 1;
  while (j < limit && isTagNameChar(s.charCodeAt(j))) j++;
  for (;;) {
    let k = j;
    while (k < limit && isTagSpace(s.charCodeAt(k))) k++;
    if (k === j || k >= limit || !isAttrStart(s.charCodeAt(k))) {
      j = k;
      break;
    }
    j = k + 1;
    while (j < limit && isAttrChar(s.charCodeAt(j))) j++;
    let p = j;
    while (p < limit && isTagSpace(s.charCodeAt(p))) p++;
    if (p >= limit || s.charCodeAt(p) !== 0x3d) continue; // no value; the spaces are read again as the gap before the next name
    p++;
    while (p < limit && isTagSpace(s.charCodeAt(p))) p++;
    if (p >= limit) return null;
    const q = s.charCodeAt(p);
    if (q === 0x22 || q === 0x27) {
      let close = p + 1;
      while (close < limit && s.charCodeAt(close) !== q) close++;
      if (close >= limit) return null;
      j = close + 1;
      continue;
    }
    const v0 = p;
    while (p < limit) {
      const c = s.charCodeAt(p);
      if (isTagSpace(c) || c === 0x22 || c === 0x27 || c === 0x3d || c === 0x3c || c === 0x3e || c === 0x60) break;
      if (c === 0x2f) slashes.push(p);
      p++;
    }
    if (p === v0) return null;
    j = p;
  }
  if (j < limit && s.charCodeAt(j) === 0x2f) j++;
  // A blank line ends a paragraph, so CommonMark inline HTML cannot hold one, and a tag that does is no candidate: the
  // slashes of "See ref=https://evil.example/phish>" in the next paragraph are not the value of the "<a" before the
  // blank line, and swapping them hid a GFM autolink in silence (0.2.51, F39 of the outside review of 2026-12-05).
  if (j < limit && s.charCodeAt(j) === 0x3e) return BLANK_LINE_RE.test(s.slice(i, j + 1)) ? null : { end: j + 1, slashes };
  return null;
}

// A line ending, optional spaces or tabs, another line ending; a CRLF pair is one line ending.
const BLANK_LINE_RE = /(?:\r\n|\r(?!\n)|\n)[ \t]*(?:\r\n|\r(?!\n)|\n)/;

interface ShieldedTag {
  start: number;
  slashes: number[];
}

/** The text with the slashes of the candidate tags swapped, and the tags that were shielded. A tag whose start is in
 * skip is left as it is (the caller dropped it after the check below). */
function shieldUnquotedSlashes(text: string, shield: string | null, skip?: ReadonlySet<number>): { text: string; tags: ShieldedTag[] } {
  const tags: ShieldedTag[] = [];
  if (shield === null) return { text, tags };
  let out: string | null = null;
  let copied = 0;
  for (let i = text.indexOf('<'); i >= 0; i = text.indexOf('<', i + 1)) {
    const c = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
    if (!((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a))) continue;
    const tag = scanOpenTag(text, i);
    if (tag === null || tag.slashes.length === 0) continue;
    if (!skip?.has(i)) {
      out ??= '';
      for (const at of tag.slashes) {
        out += text.slice(copied, at) + shield;
        copied = at + 1;
      }
      tags.push({ start: i, slashes: tag.slashes });
      // Only past a tag that was swapped: a candidate that the Markdown parser reads as something else, as in a code span,
      // can hold a real tag further on (0.3.0).
      i = tag.end - 1;
    }
  }
  return { text: out === null ? text : out + text.slice(copied), tags };
}

/**
 * The start of every shielded tag one of whose swapped slashes did not end up inside an html node (inline or block) of
 * the tree: the scan reads a tag where the Markdown parser reads something else (after a backslash, in a code span, in a
 * link target), and a swapped slash there can take a link away from the autolink reading (0.2.51, F39 of the outside
 * review of 2026-12-05). The offsets of the tree are those of the text that was parsed, which is the text the swap was
 * made in: one UTF-16 unit for one, so nothing moved.
 */
function misplacedShields(tree: Root, tags: ShieldedTag[]): Set<number> {
  const spans: Array<[number, number]> = [];
  const stack: unknown[] = [tree];
  while (stack.length > 0) {
    const node = stack.pop() as { type: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: unknown[] };
    if (node.type === 'html') {
      const a = node.position?.start.offset;
      const b = node.position?.end.offset;
      if (a !== undefined && b !== undefined) spans.push([a, b]);
      continue;
    }
    if (Array.isArray(node.children)) for (const c of node.children) stack.push(c);
  }
  spans.sort((x, y) => x[0] - y[0]);
  const inside = (at: number): boolean => {
    let lo = 0;
    let hi = spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (spans[mid]![0] <= at) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && at < spans[lo - 1]![1];
  };
  const bad = new Set<number>();
  for (const t of tags) if (t.slashes.some((at) => !inside(at))) bad.add(t.start);
  return bad;
}

/** Puts the slashes back in every string of the tree, with an explicit stack. */
function unshieldTree(tree: Root, shield: string): void {
  const stack: unknown[] = [tree];
  while (stack.length > 0) {
    const node = stack.pop() as Record<string, unknown>;
    for (const key of Object.keys(node)) {
      const v = node[key];
      if (typeof v === 'string') {
        if (v.includes(shield)) node[key] = v.split(shield).join('/');
      } else if (typeof v === 'object' && v !== null && key !== 'position') stack.push(v);
    }
  }
}

// micromark 4 reads a list that starts after an indented code block as if it interrupted a paragraph: its document tokenizer
// sets `interrupt` whenever the flow construct of the line before is still open, and an indented code block stays open until
// the first line that is not part of it. A list may interrupt a paragraph only when it starts with 1 and its first item is
// not empty, so after "    i" the line "2) i" became paragraph text and "-" alone a paragraph too, where CommonMark 0.31.2
// opens a list (micromark-core-commonmark code-indented.js carries "To do: allow interrupting"). An indented code block is
// no paragraph and anything may follow it, so this construct takes the place of the list construct, clears `interrupt` when
// the open flow construct is an indented code block, and hands over to micromark's own list construct for everything else.
// Found by a differential run against commonmark.js (Codex run K12, 2026-12-04).
const LIST_START_CODES = [42, 43, 45, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57];
function coreList(self: TokenizeContext): Construct {
  const own = self.parser.constructs.document?.[42];
  for (const c of Array.isArray(own) ? own : own ? [own] : []) if (c.name === 'list' && c !== listAfterIndentedCode) return c;
  throw new Error('micromark list construct not found');
}
function afterIndentedCode(self: TokenizeContext): boolean {
  for (let i = self.events.length - 1; i >= 0; i--) {
    const token = self.events[i]![1] as { type: string; _tokenizer?: TokenizeContext };
    if (token.type === 'chunkFlow') return token._tokenizer?.currentConstruct?.name === 'codeIndented';
  }
  return false;
}
const listAfterIndentedCode: Construct = {
  name: 'list',
  tokenize(effects, ok, nok) {
    if (this.interrupt && afterIndentedCode(this)) this.interrupt = false;
    return coreList(this).tokenize.call(this, effects, ok, nok);
  },
  continuation: { tokenize(effects, ok, nok) { return coreList(this).continuation!.tokenize.call(this, effects, ok, nok); } },
  exit(effects) { coreList(this).exit!.call(this, effects); },
};
const listAfterIndentedCodeExtension: Extension = { document: Object.fromEntries(LIST_START_CODES.map((c) => [c, listAfterIndentedCode])) };

/** The most characters of running text that Markdown reads as the start or the end of something: a bracket, a backtick, an
 * asterisk, an underscore, a tilde, a "<", an "&" and a backslash. A run of asterisks, underscores or backticks is one, and so is a pair of tildes, while a longer
 * run of tildes marks nothing and counts by the tilde. micromark keeps several objects for each until the whole
 * document is read, so a few megabytes of links use up the memory of the process before any other limit can stop them.
 * Characters in a code block do not count. */
export const MAX_INLINE_MARKS = 300_000;
const INLINE_MARKS = [38, 42, 60, 91, 92, 93, 95, 96, 126];
function inlineMarkLimit(): Extension {
  let count = 0;
  const add = (): void => {
    if (++count > MAX_INLINE_MARKS) throw new MarkdownExtractError(`The Markdown has more than ${MAX_INLINE_MARKS} inline marks (such as brackets, asterisks and backticks) in its text. The comparison was not run.`);
  };
  const guard: Construct = {
    name: 'inlineMarkLimit',
    tokenize(_effects, _ok, nok) {
      add();
      return nok;
    },
  };
  // The rule of micromark's own code span: only the first backtick of a run can start one. Without it every backtick of
  // a run would be tried, and each try reads the rest of the run.
  const backtickGuard: Construct = {
    ...guard,
    previous(code) {
      return code !== 96 || this.events[this.events.length - 1]?.[1].type === 'characterEscape';
    },
  };
  // The start of an image takes its bracket with it, so the guard above never sees that one. An exclamation mark in front
  // of anything else is no mark.
  const imageGuard: Construct = {
    name: 'inlineMarkLimitImage',
    tokenize(effects, _ok, nok) {
      return (code) => {
        effects.enter('data');
        effects.consume(code);
        effects.exit('data');
        return (next) => {
          if (next === 91) add();
          return nok(next);
        };
      };
    },
  };
  return { text: { ...Object.fromEntries(INLINE_MARKS.map((c) => [c, guard])), 33: imageGuard, 96: backtickGuard } };
}

// GFM finds some literal autolinks only after the parse, in the text of the tree. That search looks up the place of every
// text node among its siblings, which is quadratic in a paragraph of many links, and it reads one text node at a time. So
// it is given a tree of its own for each text node that can hold such a link (0.3.0).
const MAY_HOLD_AUTOLINK = /:\/\/|www\.|@/i;
export function gfmTreeExtensions(): MdastExtension[] {
  return gfmFromMarkdown().map((extension) => {
    const { transforms } = extension;
    return transforms ? { ...extension, transforms: transforms.map((transform) => (tree: Root) => transformTexts(tree, transform)) } : extension;
  });
}
function transformTexts(tree: Root, transform: (tree: Root) => Root | undefined | null | void): void {
  const stack: Parent[] = [tree];
  while (stack.length > 0) {
    const parent = stack.pop()!;
    if (parent.type === 'link' || parent.type === 'linkReference') continue;
    let changed = false;
    const children: RootContent[] = [];
    for (const child of parent.children) {
      if (child.type === 'text' && MAY_HOLD_AUTOLINK.test(child.value)) {
        const alone: Root = { type: 'root', children: [child] };
        for (const c of (transform(alone) || alone).children) children.push(c);
        changed = true;
        continue;
      }
      if ('children' in child) stack.push(child);
      children.push(child);
    }
    if (changed) parent.children = children;
  }
}

/** The front matter mode of the options. Up to 0.2.77 any value but "keep", a misspelled one included, removed the block,
 * and the warning about a block that looks like YAML said that it was compared as written (0.3.0). */
export function frontMatterMode(options: MarkdownExtractOptions): 'keep' | 'strip' {
  const mode = options.frontMatter ?? 'keep';
  if (mode !== 'keep' && mode !== 'strip') throw new MarkdownExtractError('Unknown front matter mode. Use keep or strip.');
  return mode;
}

export function extractMarkdown(source: string, options: MarkdownExtractOptions = {}): Extraction {
  const mode = frontMatterMode(options);
  const fm = scanFrontMatter(source, mode);
  const parse = (text: string): Root => fromMarkdown(text, { extensions: [gfm(), listAfterIndentedCodeExtension, inlineMarkLimit()], mdastExtensions: gfmTreeExtensions() });
  const shield = fm.text.includes('<') ? unusedCharacter(fm.text) : null;
  let shielded = shieldUnquotedSlashes(fm.text, shield);
  let tree: Root = parse(shielded.text);
  // Every swapped slash must end up inside an html node. A tag that fails is dropped from the shielding and the text is
  // parsed again; after two such rounds whatever is left is parsed unshielded. At most four parses (0.2.51, F39).
  if (shielded.tags.length > 0) {
    const dropped = new Set<number>();
    for (let round = 0; round < 2 && shielded.tags.length > 0; round++) {
      const bad = misplacedShields(tree, shielded.tags);
      if (bad.size === 0) break;
      for (const start of bad) dropped.add(start);
      shielded = shieldUnquotedSlashes(fm.text, shield, dropped);
      tree = parse(shielded.text);
    }
    if (shielded.tags.length > 0 && misplacedShields(tree, shielded.tags).size > 0) {
      shielded = { text: fm.text, tags: [] };
      tree = parse(fm.text);
    }
  }
  if (shield !== null && shielded.text !== fm.text) unshieldTree(tree, shield);
  const maxDepth = options.maxDepth ?? MAX_NESTING_DEPTH;
  const depth = treeDepth(tree);
  if (depth > maxDepth) throw new MarkdownExtractError(`Markdown nesting depth ${depth} exceeds the limit of ${maxDepth} levels. The comparison was not run.`);

  const notes: string[] = [];
  const issues: ExtractionIssue[] = [];
  // The body goes to excerpt as it is (0.2.50, F5 of the outside review of 2026-12-05): collapsing its white space first
  // turned a tab or a line break after the colon of "https://user:<tab>secret@host/p" into a plain space, which the
  // masking reads as prose. excerpt collapses the white space after it has masked the raw text.
  const fmExcerpt = () => excerpt(fm.body);
  if (mode === 'strip' && fm.skippedLines > 0) {
    notes.push(`Front matter (${fm.skippedLines} lines) was stripped as requested (--front-matter strip).`);
    issues.push({ code: 'MARKDOWN_FRONT_MATTER_STRIPPED', severity: 'info', message: `Lines 1-${fm.skippedLines} were stripped as front matter (--front-matter strip) and not compared.`, line: 1, excerpt: fmExcerpt() });
  } else if (mode === 'strip') {
    notes.push('--front-matter strip was given but the document does not start with a fenced block. Nothing was stripped.');
  } else if (fm.looksLikeYaml) {
    issues.push({ code: 'MARKDOWN_POSSIBLE_FRONT_MATTER', severity: 'warning', message: 'The document starts with a fenced block that looks like YAML front matter. It was compared as written (nothing is removed by default). Pass --front-matter strip if it is metadata.', line: 1, excerpt: fmExcerpt() });
  }

  const own: ExtractionIssue[] = [];
  const maskSource: MaskSource = { source: fm.text };
  const hooks: RenderHooks = {
    isMasked: (node) => isMaskedAutolink(maskSource, node),
    isLiteral: (node) => isLiteralAutolink(maskSource, node),
  };
  const hiddenIn = (text: string) => {
    const own: MaskSource = { source: text };
    return (at: number) => isHiddenAt(own, at);
  };
  let rendered: Rendered;
  try {
    rendered = renderMarkdown(tree, collectDefinitions(tree), hooks);
  } catch (err) {
    if (err instanceof TableFillStop) throw new MarkdownExtractError(err.message);
    throw err;
  }
  const read = extractHtml(rendered.html, { rendered, hiddenIn, baseUrl: options.baseUrl, baseMasked: options.baseMasked, shownBase: options.shownBase, maxDepth });
  // Footnotes are not compared: an HTML page renders them as a numbered list with back links, which would not
  // read as the Markdown definitions. Up to 0.2.12 a definition was dropped without a trace, so a footnote added
  // to the Markdown passed strict mode (found by an outside review 2026-09-26). It is a warning with its text. One inside
  // a hidden element is left out like everything else there.
  for (const [at, node] of rendered.footnotes) {
    if (!rendered.shownFootnotes.has(at)) continue;
    own.push({ code: 'MARKDOWN_FOOTNOTE_NOT_COMPARED', severity: 'warning', message: `Footnote [^${node.identifier}] is not compared. Its text, numbers and links were left out of the comparison.`, line: node.position?.start.line, excerpt: excerpt(displayJoin(footnoteParts(node))) });
  }
  // A raw HTML block is compared as a browser shows it, and the report says that it was there. One that shows nothing, such
  // as a comment or a tag alone, is not worth a finding.
  for (const raw of rendered.raws) {
    if (raw.blocks === 0 && raw.texts.length === 0) continue;
    // The excerpt reads the pieces joined the way that hides more user information (displayJoin).
    own.push({ code: 'MARKDOWN_RAW_HTML_PARSED', severity: 'info', message: `A raw HTML block in the Markdown was parsed as HTML (${raw.blocks} block(s)). Markdown readers that do not render HTML will not see it.`, line: raw.line, excerpt: excerpt(displayJoin(raw.texts)) });
  }
  own.push(...read.issues);
  own.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  if (fm.skippedLines > 0) {
    for (const b of read.blocks) if (b.location.line !== undefined) b.location.line += fm.skippedLines;
    for (const i of own) if (i.line !== undefined) i.line += fm.skippedLines;
  }
  return { blocks: read.blocks, strategy: 'markdown', confidence: 'high', notes: [...notes, ...read.notes], issues: [...issues, ...own] };
}
