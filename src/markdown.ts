// Markdown extraction into the shared block model, using mdast-util-from-markdown with GFM extensions.

import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfm } from 'micromark-extension-gfm';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import type { Nodes, Parent, PhrasingContent, Root, RootContent, Table } from 'mdast';
import type { Construct, Extension, TokenizeContext } from 'micromark-util-types';
import type { Block, Extraction, ExtractionIssue, Link, ListInfo } from './model.js';
import { BLOCK_TAGS, extractHtml, HtmlDepthError, MAX_NESTING_DEPTH, opensExcludedSubtree } from './html.js';
import { Parser } from 'htmlparser2';
import { blockStartPops, CONTAINER_PLACEHOLDER, EndTagParser, FOREIGN_NODES, FORMATTING_TAGS, liftsAcross, parseHtmlDocument, putsMarker, readsAsAnyOther, SCOPE_BOUNDARY_TAGS, scopeIgnoresEndTag, tableStartPops, type TreeOps } from './endtag.js';
import { Element, Text, type ChildNode } from 'domhandler';
import { bareUserinfoSpansOf, movedUserinfoSpansOf, excerpt, extractNumbers, insideHiddenUrlPart, insideUserinfoSpan, LinkTargetError, looseNormalize, markBaseMaskedLinks, MAX_LINK_TARGET_CHARS, normalizeCode, resolveHref, shownField, shownNormalize, strictNormalize, userinfoSpansOf, type UserinfoSpan } from './normalize.js';

export interface MarkdownExtractOptions {
  baseUrl?: string | null;
  /** The base came from a redirect whose Location hides user information (markBaseMaskedLinks). */
  baseMasked?: boolean;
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

/** The most characters of open-element prefix the raw HTML blocks of one document may be read with, summed over all of
 * them (0.2.47). Every raw HTML block is read behind the elements that earlier blocks left open, so a stack of d open
 * elements read again for each of b blocks costs d times b: 18 KiB of Markdown took 1.2 s on 0.2.46. A document that
 * needs more than this is not one a reader writes by hand, and the run stops with exit code 2 instead of spending time
 * in proportion to depth times blocks. The limit is on the characters written in front of the blocks, so the work
 * stays linear in the size of the document. */
export const MAX_RAW_WRAPPER_WORK = 2 * 1024 * 1024;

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

interface Ctx {
  base: string | null;
  /** The text handed to the parser, which the node offsets point into. */
  source: string;
  /** The user information found in source, computed when the first literal autolink asks. */
  userinfo?: UserinfoSpan[];
  bareUserinfo?: UserinfoSpan[];
  movedUserinfo?: UserinfoSpan[];
  blocks: Block[];
  notes: string[];
  issues: ExtractionIssue[];
  /** Link reference definitions by normalized identifier (first definition wins, per CommonMark). */
  definitions: Map<string, { url: string; title: string | null }>;
  /** The resolved target of each definition target, made once and shared by every reference to it (0.2.50, F7 of the
   * outside review of 2026-12-05: every reference made a copy of its own, and one long target referenced thousands of
   * times took gigabytes). */
  resolvedTargets?: Map<string, string | null>;
  /** Nesting level of the list being read, 0 at the top. */
  listDepth: number;
  /** The caller's nesting limit, handed on to every raw HTML block (the synthetic body wrapper is not counted). */
  maxDepth: number;
  /** Raw HTML elements still open at the end of the last raw HTML block, the whole stack from the outermost one. A
   * wrapper such as <div hidden> or <nav> opened in one Markdown block and closed in a later one hides the blocks
   * between, and a visible <a href> gives them its link. The visible ones stay in the stack because their closing
   * tags close what is open inside them. */
  wrappers: Wrapper[];
  /** The characters of wrapper prefix written in front of the raw HTML blocks read so far, against MAX_RAW_WRAPPER_WORK. */
  wrapperWork: number;
  /** The blockquotes, lists and list items the reader is inside, from the outermost (0.2.51, F11 of the outside review of
   * 2026-12-05): with the wrappers they make the stack a browser reads end tags against (readEndTag). */
  containers: ContainerScope[];
  /** Formatting elements (b, i, a and the rest of FORMATTING_TAGS) that a block or a paragraph closed and that stay on
   * the browser's list of active formatting elements, the outermost first: a browser opens them again for the next text
   * and at the line break after a block (0.2.54, reopenWrappers). */
  afeOff: Wrapper[];
  /** The blocks read while an element that a formatting element's end tag may still lift out from around a Markdown
   * container hid them, not yet released (0.2.55, readUnlessHidden), by the id of each element that hides them. */
  heldBy: Map<number, Held[]>;
  /** The held blocks whose hiding elements were all lifted out from around them, in the order they were held. */
  released: Held[];
  /** The next id of a hiding raw element, and the next sequence number of a held block. */
  nextId: number;
  heldSeq: number;
}

/**
 * A block that a hiding raw element left out, read as if it were shown and kept (0.2.55): "<b>", "<span hidden>", a list
 * and "</b>" move the list, its items included, out of the span in a browser, because the end tag of the b takes the
 * span off the stack and the list is the furthest block. The extractor reads the item when it reaches it, before the end
 * tag, so it keeps what it read, with the issues that reading gave, and shows it when the end tag lifts every element
 * that hid it.
 */
interface Held {
  seq: number;
  /** The ids of the hiding elements not yet lifted out from around the block. */
  remaining: Set<number>;
  /** The Markdown containers open around the block when it was read. */
  chain: ContainerScope[];
  /** Where the block and its issues stood among the ones shown. */
  at: number;
  issuesAt: number;
  blocks: Block[];
  issues: ExtractionIssue[];
  notes: string[];
}

interface Wrapper {
  name: string;
  /** The element hides what it holds: hidden, aria-hidden, or a subtree the HTML side leaves out (nav, form, a role). */
  covers: boolean;
  /** The element is hidden by an element that left the stack from around it and still holds it (a form a </form> took
   * off the stack, 0.2.54). A clone a browser opens of it, as a formatting element opened again, is not. */
  held?: boolean;
  /** The id of a hiding element that a formatting element's end tag can lift out from around a Markdown container, written
   * into the prefix as ID_MARK so that the next raw block finds it again (0.2.55). */
  id?: number;
  /** The href of a visible anchor, which the blocks inside get as their link. */
  href?: string;
  /** The namespace of an element in SVG (1) or MathML (2): a b or an a there is no formatting element and is not opened
   * again, and a Markdown block's start tag leaves it (breakOut). */
  ns?: number;
  /** An annotation-xml with an HTML encoding, which is an HTML integration point in math: a Markdown block's start tag
   * stays in it, and the prefix writes the encoding again (check round 11 of 0.2.55). */
  point?: boolean;
}

interface InlineRun {
  text: string;
  links: Link[];
}

interface InlineTag {
  name: string;
  closing: boolean;
  /** The HTML tokenizer closed the tag itself: a foreign element (svg, math) written with "/>". A "/" at the end of an
   * unquoted attribute value, as in data-url=https://example.com/>, belongs to the value and closes nothing. */
  selfClosing?: boolean;
  attribs: Record<string, string>;
}

/** Parses one inline HTML node (a single tag, per micromark) with htmlparser2. Returns null for comments,
 * processing instructions or anything that is not exactly one tag. */
function parseInlineTag(value: string): InlineTag | null {
  const v = value.trim();
  const closing = /^<\/[A-Za-z]/.test(v);
  if (closing) {
    const m = /^<\/([A-Za-z][A-Za-z0-9-]*)\s*>$/.exec(v);
    return m ? { name: m[1]!.toLowerCase(), closing: true, attribs: {} } : null;
  }
  const tag = singleOpenTag(v);
  if (!tag) return null;
  return { name: tag.name.toLowerCase(), closing: false, selfClosing: tag.selfClosing, attribs: tag.attribs };
}

/** The one opening tag a string consists of, found by the HTML tokenizer so that a quoted attribute value may hold a
 * ">" (title="A > B"); null when the string is anything else: text after the tag, a comment, a tag still open at the
 * end. The first version looked for the closing ">" with a pattern and cut the tag at a quoted one (MP-02). */
function singleOpenTag(v: string): { name: string; attribs: Record<string, string>; selfClosing: boolean } | null {
  if (!/^<[A-Za-z]/.test(v)) return null;
  const seen: { tag: { name: string; attribs: Record<string, string>; end: number } | null; extra: boolean; closed: boolean } = { tag: null, extra: false, closed: false };
  const parser: Parser = new Parser({
    onopentag(name, attribs) {
      if (seen.tag) seen.extra = true;
      else seen.tag = { name, attribs, end: parser.endIndex };
    },
    // The tokenizer closes a foreign element written with "/>" at once, before the end of the input; a void element is
    // closed there too, and the caller reads the flag for foreign elements only.
    onclosetag(name) {
      if (seen.tag && seen.tag.name === name) seen.closed = true;
    },
    ontext() { seen.extra = true; },
    oncomment() { seen.extra = true; },
    onprocessinginstruction() { seen.extra = true; },
  }, { decodeEntities: true });
  parser.write(v);
  if (!seen.tag || seen.extra || seen.tag.end !== v.length - 1) return null;
  return { name: seen.tag.name, attribs: seen.tag.attribs, selfClosing: seen.closed };
}

/**
 * Walks phrasing children in order so that inline HTML anchors (<a href="..">text</a>) become links with
 * their Markdown child text. Other inline tags are structure, not content: <img> contributes its alt
 * text, <br> a space, everything else is dropped while the text between tags stays.
 */
function inlineChildren(ctx: Ctx, children: PhrasingContent[], run: InlineRun, line?: number): void {
  let closes: Map<number, number> | null = null;
  let nested: Map<string, number[]> | null = null;
  for (let i = 0; i < children.length; i++) {
    const node = children[i]!;
    if (node.type !== 'html') {
      inline(ctx, node, run);
      continue;
    }
    const tag = parseInlineTag(node.value);
    if (!tag) continue; // comment or unparsable fragment: no visible content
    // A hidden inline element hides its text in a reader that renders the HTML, as the same attribute does on the
    // HTML side. Up to 0.2.12 only the tags were dropped and the text between them stayed (found by an outside review
    // 2026-09-26). Its content up to the matching closing tag is left out; without one the tag is reported.
    // An inline element the HTML side leaves out (a button, a script, a nav, a role such as navigation) is skipped the
    // same way: up to 0.2.21 only its tags were dropped and its text compared as visible (0.2.22, found by an outside
    // review 2026-10-02).
    // A foreign element written as self-closing (<svg/>, <math hidden/>) is closed and empty, as the HTML parser reads it:
    // there is nothing to skip through and nothing to report. Any other tag with a trailing slash is not closed in
    // HTML (<button/> stays open), so it takes the normal path below. Void elements already end at their own tag.
    if (closesItself(tag)) continue;
    const hiddenTag = tag.attribs['hidden'] !== undefined || tag.attribs['aria-hidden'] === 'true';
    if (!tag.closing && (hiddenTag || opensExcludedSubtree(tag.name, tag.attribs))) {
      // A trailing "/>" on a non-void element is not a self-close in HTML: <span hidden/>text</span> does not
      // show "text" in a browser either, only a void element's own tag ends there. Up to 0.2.15 the slash alone
      // was read as a close, so a malformed but common self-closing spelling left hidden text visible (0.2.16,
      // found by an outside review 2026-09-28).
      if (VOID_TAGS.has(tag.name)) continue;
      closes ??= closingTags(children);
      const end = closes.get(i) ?? -1;
      if (end < 0) {
        ctx.issues.push({ code: 'MARKDOWN_INLINE_HTML_UNSUPPORTED', severity: 'warning', message: `A ${hiddenTag ? 'hidden' : 'left-out'} inline <${tag.name}> has no matching </${tag.name}> in the same paragraph; its text was compared as visible.`, line: node.position?.start.line ?? line, excerpt: excerpt(node.value) });
        continue;
      }
      // A closing tag of the same name below a phrasing node between the two tags ends the element earlier in HTML5 and
      // on the HTML side (<span hidden>*b </span>shown*</span>), where closingTags saw none. The range is not skipped
      // then: skipping it would drop text that a browser shows (0.2.51, F6 of the outside review of 2026-12-05).
      if (end > i + 1) {
        nested ??= nestedClosers(children);
        if (hasNestedCloser(nested, tag.name, i, end)) {
          ctx.issues.push({ code: 'MARKDOWN_INLINE_HTML_UNSUPPORTED', severity: 'warning', message: `The end of a ${hiddenTag ? 'hidden' : 'left-out'} inline <${tag.name}> could not be resolved across Markdown inline nodes (a closing tag or an end-tag sequence sits inside emphasis, a link or a code span); its text was compared as visible.`, line: node.position?.start.line ?? line, excerpt: excerpt(node.value) });
          continue;
        }
      }
      i = end;
      continue;
    }
    if (tag.closing) {
      if (tag.name === 'a') ctx.issues.push({ code: 'MARKDOWN_INLINE_HTML_UNSUPPORTED', severity: 'warning', message: 'A closing </a> without an opening <a> in the same paragraph; the inline HTML structure could not be resolved reliably.', line: node.position?.start.line ?? line, excerpt: excerpt(node.value) });
      continue;
    }
    if (tag.name === 'img') {
      const alt = tag.attribs['alt'];
      if (alt && alt.trim()) run.text += ` ${alt} `;
      continue;
    }
    if (tag.name === 'br') {
      run.text += ' ';
      continue;
    }
    if (tag.name !== 'a') continue; // span, em, strong, sup, ...: the text is in sibling nodes
    // Find the matching </a> among the following siblings.
    let end = -1;
    for (let j = i + 1; j < children.length; j++) {
      const c = children[j]!;
      if (c.type === 'html') {
        const t = parseInlineTag(c.value);
        if (t && t.name === 'a') {
          if (t.closing) {
            end = j;
            break;
          }
          break; // nested <a>: unsupported
        }
      }
    }
    if (end < 0) {
      ctx.issues.push({ code: 'MARKDOWN_INLINE_HTML_UNSUPPORTED', severity: 'warning', message: 'An inline <a> tag has no matching </a> in the same paragraph (or anchors are nested); its link was not compared.', line: node.position?.start.line ?? line, excerpt: excerpt(node.value) });
      continue;
    }
    const inner: InlineRun = { text: '', links: [] };
    inlineChildren(ctx, children.slice(i + 1, end), inner, line);
    const href = tag.attribs['href'];
    if (href !== undefined) run.links.push({ text: strictNormalize(inner.text), ...shownField(inner.text), rawHref: href, resolved: resolveHref(href, ctx.base) });
    run.links.push(...inner.links);
    run.text += inner.text;
    i = end;
  }
}

// Foreign elements that may close themselves with a trailing slash. Any of them written as self-closing is closed and
// empty, as HTML5 foreign content and htmlparser2 read it, whether or not the HTML side leaves it out: <math hidden/>
// and a plain <math/> end at their own tag (0.2.51, F3 of the outside review of 2026-12-05; up to 0.2.50 only a
// left-out one was treated so, and the text after <math hidden/> up to a stray </math> was skipped silently although
// a browser shows it).
const FOREIGN_TAGS = new Set(['svg', 'math']);
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** A foreign element written as self-closing: closed and empty, so it neither hides what follows nor takes the closing
 * tag of an element that is open around it (<svg><svg/>hidden</svg> is one svg that holds the text). */
function closesItself(t: InlineTag): boolean {
  return !t.closing && t.selfClosing === true && FOREIGN_TAGS.has(t.name);
}

/** The elements whose content is raw text, so that a "</name" in a code span or in text ends them as well. */
const RAW_TEXT_END_RE = /<\/(script|style|textarea|title|xmp|iframe|noembed|noframes|noscript|plaintext)/gi;

/**
 * For every tag name, the indexes of the children (ascending) that hold a closing tag for it somewhere below a Markdown
 * phrasing node: an html node inside emphasis, strong, delete or a link, or the text "</script" in a code span or in
 * text of a raw-text element's name. closingTags pairs only direct sibling html nodes, so such a closing tag is
 * invisible to it, while HTML5 and the HTML side end the element there (0.2.51, F6 of the outside review of
 * 2026-12-05). Built once per paragraph, on the first hidden or left-out tag that has a pair, so the cost stays linear.
 */
function nestedClosers(children: PhrasingContent[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const add = (name: string, j: number): void => {
    const list = out.get(name);
    if (!list) out.set(name, [j]);
    else if (list[list.length - 1] !== j) list.push(j);
  };
  children.forEach((c, j) => {
    if (c.type === 'html') return; // direct siblings are closingTags' own business
    const stack: unknown[] = [c];
    while (stack.length > 0) {
      const node = stack.pop() as { type: string; value?: unknown; children?: unknown[] };
      if (node.type === 'html' && typeof node.value === 'string') {
        const t = parseInlineTag(node.value);
        if (t && t.closing) add(t.name, j);
      } else if ((node.type === 'inlineCode' || node.type === 'text') && typeof node.value === 'string') {
        RAW_TEXT_END_RE.lastIndex = 0;
        for (let m = RAW_TEXT_END_RE.exec(node.value); m; m = RAW_TEXT_END_RE.exec(node.value)) add(m[1]!.toLowerCase(), j);
      }
      if (Array.isArray(node.children)) for (const k of node.children) stack.push(k);
    }
  });
  return out;
}

/** Whether a child strictly between from and to holds a closing tag of the given name below a phrasing node. */
function hasNestedCloser(nested: Map<string, number[]>, name: string, from: number, to: number): boolean {
  const list = nested.get(name);
  if (!list) return false;
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]! <= from) lo = mid + 1;
    else hi = mid;
  }
  return lo < list.length && list[lo]! < to;
}

/**
 * For every opening tag among the inline nodes of a paragraph, the index of its matching closing tag, counting
 * nested tags of the same name; an opening tag without one is absent. One pass with a stack per tag name, computed
 * once per paragraph. The first version scanned forward from each hidden tag, so a paragraph with 20 000 unclosed
 * hidden tags took two minutes (found by an independent review before 0.2.13 was released).
 */
function closingTags(children: PhrasingContent[]): Map<number, number> {
  const out = new Map<number, number>();
  const open = new Map<string, number[]>();
  children.forEach((c, j) => {
    if (c.type !== 'html') return;
    const t = parseInlineTag(c.value);
    if (!t) return;
    if (closesItself(t)) return; // it is closed and empty: no closing tag is waiting for it
    const stack = open.get(t.name) ?? [];
    if (!t.closing) {
      stack.push(j);
      open.set(t.name, stack);
    } else if (stack.length > 0) {
      out.set(stack.pop()!, j);
    }
  });
  return out;
}

function inline(ctx: Ctx, node: PhrasingContent | Nodes, run: InlineRun): void {
  switch (node.type) {
    case 'text':
      run.text += node.value;
      return;
    case 'inlineCode':
      run.text += node.value;
      return;
    case 'break':
      run.text += ' ';
      return;
    case 'image':
      if (node.alt && node.alt.trim()) run.text += ` ${node.alt} `;
      return;
    case 'imageReference':
      if (node.alt && node.alt.trim()) run.text += ` ${node.alt} `;
      return;
    case 'html':
      // Inline raw HTML is a tag, not content: the text around it is in sibling text nodes.
      return;
    case 'linkReference': {
      const inner: InlineRun = { text: '', links: [] };
      inlineChildren(ctx, node.children, inner, node.position?.start.line);
      const def = ctx.definitions.get(node.identifier);
      if (def) {
        ctx.resolvedTargets ??= new Map();
        let resolved = ctx.resolvedTargets.get(def.url);
        if (resolved === undefined) {
          resolved = resolveHref(def.url, ctx.base);
          ctx.resolvedTargets.set(def.url, resolved);
        }
        run.links.push({ text: strictNormalize(inner.text), ...shownField(inner.text), rawHref: def.url, resolved });
        run.links.push(...inner.links);
        run.text += inner.text;
      } else {
        // Unreachable with micromark, which only emits a reference that has a definition; kept as a safe
        // fallback that treats an unresolved reference as literal text.
        run.text += `[${inner.text}]`;
        run.links.push(...inner.links);
      }
      return;
    }
    case 'link': {
      const inner: InlineRun = { text: '', links: [] };
      inlineChildren(ctx, node.children, inner, node.position?.start.line);
      const link: Link = { text: strictNormalize(inner.text), ...shownField(inner.text), rawHref: node.url, resolved: resolveHref(node.url, ctx.base) };
      // A GFM literal autolink starts with neither [ nor <. One that GFM found inside a hidden part of another URL
      // is compared as usual but shown masked (0.2.12). So is one that starts inside the user information of an
      // address, scheme included, which GFM cuts at white space: the head of "https://user:pa ss@host/" is a link of
      // its own, and so is the tail "ss@host" read as an e-mail address. The same holds for the "secret@host.example"
      // that GFM reads out of user:secret@host.example/path, which has no scheme separator (0.2.40).
      const at = node.position?.start.offset;
      if (at !== undefined && ctx.source[at] !== '[' && ctx.source[at] !== '<') {
        if (insideHiddenUrlPart(ctx.source, at)) link.masked = true;
        else if (ctx.source.includes('//')) {
          ctx.userinfo ??= userinfoSpansOf(ctx.source);
          if (insideUserinfoSpan(ctx.userinfo, at)) link.masked = true;
        }
        if (!link.masked && ctx.source.includes('@')) {
          ctx.bareUserinfo ??= bareUserinfoSpansOf(ctx.source);
          if (insideUserinfoSpan(ctx.bareUserinfo, at)) link.masked = true;
        }
        // A link read out of a token that the report text masks as moved user information (0.2.43), as the
        // e-mail address in ":secret@host.example/x".
        if (!link.masked && ctx.source.includes('@')) {
          ctx.movedUserinfo ??= movedUserinfoSpansOf(ctx.source);
          if (insideUserinfoSpan(ctx.movedUserinfo, at)) link.masked = true;
        }
      }
      run.links.push(link);
      run.links.push(...inner.links);
      run.text += inner.text;
      return;
    }
    case 'footnoteReference':
      return;
    default:
      if ('children' in node) {
        inlineChildren(ctx, (node as Parent).children as PhrasingContent[], run, node.position?.start.line);
      } else if ('value' in node && typeof (node as { value?: unknown }).value === 'string') {
        run.text += (node as { value: string }).value;
      }
  }
}

function push(ctx: Ctx, partial: Omit<Block, 'loose' | 'numbers' | 'location'>, node: Nodes): void {
  const line = node.position?.start.line;
  const block: Block = {
    ...partial,
    loose: looseNormalize(partial.text),
    numbers: extractNumbers(partial.text),
    location: { line, blockIndex: ctx.blocks.length },
  };
  // A visible raw <a href> left open by an earlier raw HTML block links the blocks inside it, the way the HTML side
  // gives every block of a block anchor the anchor's link with the block's own text; the outermost link comes first (MP-08).
  // The anchors are those of the elements a browser places the block in (placement).
  for (const w of placement(ctx)) {
    const href = w.href;
    if (href !== undefined) block.links.unshift({ text: strictNormalize(block.text), ...(block.shown !== undefined ? { shown: block.shown } : {}), rawHref: href, resolved: resolveHref(href, ctx.base) });
  }
  ctx.blocks.push(block);
}

function handleTable(ctx: Ctx, table: Table, listItem?: ListInfo): void {
  const cells: string[][] = [];
  const cellsShown: string[][] = [];
  let anyShown = false;
  const links: Link[] = [];
  for (const row of table.children) {
    const r: string[] = [];
    const rShown: string[] = [];
    for (const cell of row.children) {
      const run: InlineRun = { text: '', links: [] };
      inlineChildren(ctx, cell.children, run, cell.position?.start.line);
      r.push(strictNormalize(run.text));
      const shownCell = shownNormalize(run.text);
      if (shownCell !== undefined) anyShown = true;
      rShown.push(shownCell ?? r[r.length - 1]!);
      links.push(...run.links);
    }
    cells.push(r);
    cellsShown.push(rShown);
  }
  if (cells.length === 0) return;
  const text = cells.map((r) => r.join(' | ')).join(' \n ');
  const shownTable = anyShown ? { shown: strictNormalize(cellsShown.map((r) => r.join(' | ')).join(' \n ')), cellsShown } : {};
  push(ctx, { type: 'table', text: strictNormalize(text), ...shownTable, cells, links, ...(listItem ? { list: listItem } : {}) }, table);
}

const LEADING_TYPES = new Set<string>(['paragraph', 'heading', 'code', 'table', 'html']);

/** Reads a flow node and, where micromark writes a line break after it, reads that line break (boundary). A link
 * definition, front matter and a footnote definition write nothing where they stand. */
function handleFlow(ctx: Ctx, node: RootContent, listItem?: ListInfo, tight = false, lineAfter = true): void {
  handle(ctx, node, listItem, tight);
  if (lineAfter && !SILENT_TYPES.has(node.type)) boundary(ctx);
}

const SILENT_TYPES = new Set<string>(['definition', 'yaml', 'toml', 'footnoteDefinition']);

/** `tight`: the node is a child of an item of a tight list, where micromark writes a paragraph without <p>. */
function handle(ctx: Ctx, node: RootContent, listItem?: ListInfo, tight = false): void {
  switch (node.type) {
    case 'heading': {
      startBlock(ctx, `h${node.depth}`);
      withReopened(ctx, () => readUnlessHidden(ctx, () => {
        const run: InlineRun = { text: '', links: [] };
        inlineChildren(ctx, node.children, run, node.position?.start.line);
        const text = strictNormalize(run.text);
        if (text !== '') push(ctx, { type: 'heading', text, ...shownField(run.text), depth: node.depth, links: run.links, ...(listItem ? { list: listItem } : {}) }, node);
      }));
      return;
    }
    case 'paragraph': {
      // A paragraph in an item of a tight list is written without <p>; every other one, a loose list's included (0.2.54;
      // up to 0.2.53 only one outside a list), is read as a <p> start tag.
      if (!tight) startBlock(ctx, 'p');
      withReopened(ctx, () => readUnlessHidden(ctx, () => {
        const run: InlineRun = { text: '', links: [] };
        inlineChildren(ctx, node.children, run, node.position?.start.line);
        const text = strictNormalize(run.text);
        if (text !== '') push(ctx, { type: listItem ? 'listItem' : 'paragraph', text, ...shownField(run.text), links: run.links, ...(listItem ? { list: listItem } : {}) }, node);
      }));
      return;
    }
    case 'code': {
      startBlock(ctx, 'pre');
      withReopened(ctx, () => readUnlessHidden(ctx, () => {
        const code = normalizeCode(node.value);
        // The shown text goes with a code block too (0.2.50, F37 of the outside review of 2026-12-05): an open <a> before
        // the block takes its text as the link text, and that text showed a password after a line break whole.
        if (code.trim() !== '') push(ctx, { type: 'code', text: strictNormalize(code), ...shownField(code), code, links: [], ...(listItem ? { list: listItem } : {}) }, node);
      }));
      return;
    }
    case 'table':
      startTable(ctx);
      readUnlessHidden(ctx, () => handleTable(ctx, node, listItem));
      return;
    case 'list': {
      // A Markdown list shows its start number and counts on; its items carry the list kind, the nesting level and
      // the task state for the comparison (0.2.13).
      let n = typeof node.start === 'number' ? node.start : 1;
      // micromark writes <p> in every item of a loose list: one that is spread or has a spread item.
      const loose = node.spread === true || node.children.some((item) => item.spread === true);
      startBlock(ctx, node.ordered === true ? 'ol' : 'ul');
      const listScope = enterContainer(ctx, node.ordered === true ? 'ol' : 'ul');
      boundary(ctx);
      for (const item of node.children) {
        const info: ListInfo = { ordered: node.ordered === true, depth: ctx.listDepth, checked: typeof item.checked === 'boolean' ? item.checked : null };
        if (node.ordered === true) info.ordinal = n;
        n++;
        ctx.listDepth++;
        const scope = enterContainer(ctx, 'li');
        // A line break follows <li> unless the item is empty or a tight one that starts with its text.
        if (item.children.length > 0 && (loose || item.children[0]!.type !== 'paragraph')) boundary(ctx);
        let first = true;
        item.children.forEach((child, k) => {
          // The first child carries the item's list context whatever it is: a paragraph is the item text, a heading,
          // code, a table or raw HTML keep their own type with the context on them (MP-05, MP-06). The text of a tight
          // item that ends it has no line break after it.
          const endsTight = !loose && child.type === 'paragraph' && k === item.children.length - 1;
          handleFlow(ctx, child, first && LEADING_TYPES.has(child.type) ? info : undefined, !loose, !endsTight);
          first = false;
        });
        leaveContainer(ctx, scope);
        ctx.listDepth--;
        boundary(ctx);
      }
      leaveContainer(ctx, listScope);
      return;
    }
    case 'blockquote': {
      startBlock(ctx, 'blockquote');
      const scope = enterContainer(ctx, 'blockquote');
      boundary(ctx);
      for (const c of node.children) handleFlow(ctx, c);
      leaveContainer(ctx, scope);
      return;
    }
    case 'html':
      handleRawHtml(ctx, node.value, node.position?.start.line, listItem);
      return;
    case 'footnoteDefinition':
      // Footnotes are not compared: an HTML page renders them as a numbered list with back links, which would not
      // read as the Markdown definitions. Up to 0.2.12 a definition was dropped without a trace, so a footnote added
      // to the Markdown passed strict mode (found by an outside review 2026-09-26). It is now a warning with its text.
      readUnlessHidden(ctx, () => {
        ctx.issues.push({ code: 'MARKDOWN_FOOTNOTE_NOT_COMPARED', severity: 'warning', message: `Footnote [^${node.identifier}] is not compared; its text, numbers and links were left out of the comparison.`, line: node.position?.start.line, excerpt: excerpt(footnoteText(node)) });
      });
      return;
    case 'thematicBreak':
      startBlock(ctx, 'hr');
      return;
    case 'definition':
    case 'yaml':
      return;
    default:
      if ('children' in node) for (const c of (node as Parent).children) handle(ctx, c as RootContent);
  }
}

/**
 * The raw HTML elements open around a block and the Markdown blockquotes, lists and list items around it are one stack
 * in a browser, and every end tag is read against it (0.2.51, F11 of the outside review of 2026-12-05). Up to 0.2.50 the
 * wrapper stack was one for the whole document and the containers were not in it, so "> <div hidden>" hid every later
 * block in silence. A container sits in that stack between the wrappers below its depth on entry and those above it.
 * When a container ends, its end tag (</blockquote>, </li>, and </ul> or </ol> after the last item) is read by
 * readEndTag like any other end tag; a closing tag in a raw block that pops a wrapper below a container, or a raw
 * </blockquote>, </ul>, </ol> or </li> that reaches it, ends the container in the same way (openWrappers). The release
 * fuzz of 0.2.51 found what the first version missed: an element that bounds the scope of the end tag (such as
 * template, object or marquee; boundsScope holds the whole set) makes the browser ignore it, and the end tag of a
 * container that ended early ends the next open element of its name further out.
 */
interface ContainerScope {
  /** The number of wrappers open when the container began. */
  depth: number;
  /** The tag name of the end tag the container writes: blockquote, li, ul or ol. */
  end: string;
  /** An end tag has already ended the container. */
  closed: boolean;
}

function enterContainer(ctx: Ctx, end: string): ContainerScope {
  const scope = { depth: ctx.wrappers.length, end, closed: false };
  ctx.containers.push(scope);
  return scope;
}

function leaveContainer(ctx: Ctx, scope: ContainerScope): void {
  const hit = readEndTag(ctx.wrappers, ctx.containers, scope.end);
  if (hit !== null) {
    let keep = hit.index;
    if (hit.container) {
      keep = ctx.containers[hit.index]!.depth;
      for (let j = hit.index; j < ctx.containers.length; j++) ctx.containers[j]!.closed = true;
    } else {
      closeAbove(ctx.containers, keep);
    }
    popWrappers(ctx, keep);
  }
  // Left for good: a block held inside it is not moved by an end tag later (readUnlessHidden).
  scope.closed = true;
  ctx.containers.pop();
}

/**
 * What an end tag of `name` ends in a browser, read from the innermost open element: a wrapper of that name (its index
 * in the wrapper stack) or an open container that writes that end tag (its index in the container chain). Null when an
 * element that bounds the scope comes first (boundsScope, and for </li> an open list as well) or when nothing matches:
 * the browser ignores the tag then.
 */
function readEndTag(wrappers: Wrapper[], containers: ContainerScope[], name: string): { container: boolean; index: number } | null {
  const listItem = name === 'li';
  let c = containers.length - 1;
  for (let i = wrappers.length - 1; ; i--) {
    // The containers that began with more than i wrappers open sit above wrapper i.
    for (; c >= 0 && containers[c]!.depth > i; c--) {
      const container = containers[c]!;
      if (container.closed) continue;
      if (container.end === name) return { container: true, index: c };
      if (listItem && (container.end === 'ul' || container.end === 'ol')) return null;
    }
    if (i < 0) return null;
    if (wrappers[i]!.name === name) return { container: false, index: i };
    if (boundsScope(wrappers, i, listItem)) return null;
  }
}

/** A Markdown table is written as a <table> start tag, which a browser reads like one in a raw block (0.2.53,
 * tableStartPops): directly in an open raw table, row group or row it ends that table, and in body it ends an open
 * paragraph. The wrappers it pops are dropped and the containers that began above them end with them. Up to 0.2.52 the
 * raw table stayed open, and a later raw <table> start tag, which now ends the open table, ended it with a hidden
 * element opened after it. */
function startTable(ctx: Ctx): void {
  breakOut(ctx);
  const pops = tableStartPops(ctx.wrappers.map((w) => w.name.toLowerCase()).reverse(), 'table');
  if (pops === null || pops === 0) return;
  popWrappers(ctx, ctx.wrappers.length - pops);
}

/** A Markdown paragraph, heading, code block, list, blockquote or thematic break is written as the start tag of an
 * element that ends an open paragraph in a browser (0.2.53, blockStartPops), so a raw <p> that an earlier block left
 * open, as in "<p hidden>a", ends there with what is open in it. Up to 0.2.52 it stayed open and hid every later
 * block. A formatting element such as <b> open in that paragraph closes with it and stays on the list of active
 * formatting elements (popWrappers), as in a raw block (0.2.54). A heading start tag then also ends a raw heading that is
 * the current node (0.2.54): a Markdown container or a reopened formatting element opened after the raw heading is the
 * current node instead and keeps it open, so the rule reads both stacks (innermostWrapper). */
function startBlock(ctx: Ctx, name: string): void {
  breakOut(ctx);
  const pops = blockStartPops(ctx.wrappers.map((w) => w.name.toLowerCase()).reverse(), name);
  if (pops !== null && pops > 0) popWrappers(ctx, ctx.wrappers.length - pops);
  if (HEADING_NAME.test(name)) {
    const inner = innermostWrapper(ctx);
    if (inner !== null && HEADING_NAME.test(inner.name.toLowerCase())) popWrappers(ctx, ctx.wrappers.length - 1);
  }
}

const HEADING_NAME = /^h[1-6]$/;

/** Marks every container that began with more than `length` wrappers open as ended: a browser popped it with them. */
function closeAbove(containers: ContainerScope[], length: number): void {
  for (const c of containers) if (c.depth > length) c.closed = true;
}

/** The innermost element of the stack a browser holds, the wrappers and the Markdown containers together: the last
 * wrapper, or null where no wrapper is open or a container began after the last one. */
function innermostWrapper(ctx: Ctx): Wrapper | null {
  const last = ctx.wrappers[ctx.wrappers.length - 1];
  if (last === undefined) return null;
  for (const c of ctx.containers) if (!c.closed && c.depth === ctx.wrappers.length) return null;
  return last;
}

/**
 * Pops the wrappers from `keep` on, as a browser pops those elements (0.2.54): the containers that began above them
 * end, and a formatting element among them stays on the list of active formatting elements, closed (ctx.afeOff), to be
 * opened again for later text. A cell or a caption among them clears the list back to the marker it put there, with the
 * entries after it; an applet, marquee, object or template leaves its marker, so only the entries after it open again.
 */
function popWrappers(ctx: Ctx, keep: number): void {
  if (ctx.wrappers.length <= keep) return;
  const names = ctx.wrappers.map((w) => w.name.toLowerCase()).reverse();
  // The wrappers are popped by another element's tag, never by their own end tag, so a marker an applet, object, marquee
  // or template put on the list stays there: the formatting elements opened inside it open again, and the ones before
  // it no longer do (0.2.54, EndTagParser.closed).
  let reopen = ctx.afeOff;
  for (let i = ctx.wrappers.length - 1; i >= keep; i--) {
    const w = ctx.wrappers[i]!;
    const at = ctx.wrappers.length - 1 - i;
    if (FORMATTING_TAGS.has(names[at]!) && w.ns === undefined) reopen = [w, ...reopen];
    else if (putsMarker(names, at)) {
      // A cell or a caption is closed as a browser closes one, which clears the list back to its marker.
      if (!CELL_TAGS.has(names[at]!)) break;
      reopen = [];
    }
  }
  ctx.afeOff = reopen;
  closeAbove(ctx.containers, keep);
  ctx.wrappers = ctx.wrappers.slice(0, keep);
}

/** Whether the current node is an element of svg or math that is no integration point: a browser reads the next text
 * as foreign content and opens no formatting element again, and a Markdown block's start tag leaves it. The namespace
 * decides since 0.2.54: a desc in math is no integration point, an mtext in svg is none either. */
function foreignOpen(ctx: Ctx): boolean {
  const w = innermostWrapper(ctx);
  if (w === null || w.ns === undefined) return false;
  const n = w.name.toLowerCase();
  return w.ns === 1 ? !SVG_POINT_TAGS.has(n) : !MATH_TEXT_TAGS.has(n) && w.point !== true;
}

const SVG_POINT_TAGS = new Set(['foreignobject', 'desc', 'title']);
const MATH_TEXT_TAGS = new Set(['mi', 'mo', 'mn', 'ms', 'mtext']);
// An annotation-xml with one of these encodings is an HTML integration point (as HTML_ENCODINGS in endtag.ts).
const ANNOTATION_HTML_ENCODINGS = new Set(['text/html', 'application/xhtml+xml']);

/** A Markdown block's start tag (p, a heading, pre, a list, blockquote, hr, table) leaves svg or math as in a browser: the
 * foreign elements close up to the nearest HTML element or integration point (0.2.54). Up to 0.2.53 they stayed open,
 * and the next raw block closed them together with the Markdown container that began after them. */
function breakOut(ctx: Ctx): void {
  let keep = ctx.wrappers.length;
  while (foreignOpen(ctx) && keep > 0) {
    keep--;
    popWrappers(ctx, keep);
  }
}
const CELL_TAGS = new Set(['td', 'th', 'caption']);

/**
 * Opens again, as wrappers, the formatting elements a browser reopens (ctx.afeOff), each inside the one before, and
 * returns how many. Up to 0.2.53 "<p><b hidden>x" before a Markdown paragraph kept the paragraph open, and a raw
 * "<p hidden><b>x" hid the next block although a browser closes the hidden paragraph and opens the b again outside it.
 */
function reopenWrappers(ctx: Ctx): number {
  if (ctx.afeOff.length === 0 || foreignOpen(ctx)) return 0;
  const n = ctx.afeOff.length;
  for (const w of ctx.afeOff) ctx.wrappers.push({ ...w, held: false });
  ctx.afeOff = [];
  if (ctx.wrappers.length > ctx.maxDepth) throw new HtmlDepthError(ctx.wrappers.length, ctx.maxDepth);
  return n;
}

/** The line break micromark writes after a block and after <ul>, <ol>, <blockquote> and most <li> is text, and a
 * browser opens the closed formatting elements again for it where it stands; they stay open around the blocks that
 * follow until an end tag closes them. In a table's structure the line break is white space the table keeps, and
 * nothing is opened. */
function boundary(ctx: Ctx): void {
  const inner = innermostWrapper(ctx);
  if (inner !== null && inner.ns === undefined && TABLE_MODE_TAGS.has(inner.name.toLowerCase())) return;
  reopenWrappers(ctx);
}

/** Reads the text of a Markdown block with the closed formatting elements opened again around it, as a browser opens
 * them inside the block's element, and closes them after, where the block's end tag closes them. */
function withReopened(ctx: Ctx, read: () => void): void {
  const saved = ctx.afeOff;
  const before = ctx.wrappers.length;
  if (reopenWrappers(ctx) === 0) {
    read();
    return;
  }
  try {
    read();
  } finally {
    ctx.wrappers = ctx.wrappers.slice(0, before);
    ctx.afeOff = saved;
  }
}

// The elements that bound the scope an end tag such as </blockquote> or </li> searches in HTML ("has an element in
// scope"): with one of them open inside the container, the browser ignores the container's end tag. The MathML and SVG
// names bound it only as MathML and SVG elements; htmlparser2 gives the names in lower case. SCOPE_BOUNDARY_TAGS is in
// endtag.ts.
const MATH_SCOPE_TAGS = new Set(['mi', 'mo', 'mn', 'ms', 'mtext', 'annotation-xml']);
const SVG_SCOPE_TAGS = new Set(['foreignobject', 'desc', 'title']);

/** Whether the element at `i` in the wrapper stack bounds the scope of an end tag; for </li> (list item scope) ul and ol
 * bound it as well. */
function boundsScope(stack: Wrapper[], i: number, listItem: boolean): boolean {
  // htmlparser2 writes some SVG names in their camel case (foreignObject), so the name is compared in lower case.
  // An HTML element bounds the scope by the HTML names and a foreign element by the MathML and SVG names, as in a browser:
  // a th in svg bounds nothing, and an mi that HTML content in an mtext opens is an HTML element, which bounds nothing
  // either (check round 12 of 0.2.55). Up to then the name alone decided. For a foreign element the outer svg or math
  // still decides which names count, as before, because inside svg and math opened in each other a browser gives the
  // elements the outer namespace (check round 13 of 0.2.55).
  const w = stack[i]!;
  const name = w.name.toLowerCase();
  if (w.ns === undefined) return SCOPE_BOUNDARY_TAGS.has(name) || (listItem && (name === 'ul' || name === 'ol'));
  const root = MATH_SCOPE_TAGS.has(name) ? 'math' : SVG_SCOPE_TAGS.has(name) ? 'svg' : null;
  if (root !== null) {
    for (let j = 0; j < i; j++) if (stack[j]!.name === root) return true;
  }
  return false;
}

/** Plain text of a footnote definition for the report excerpt. */
function footnoteText(node: Nodes): string {
  if ('value' in node && typeof (node as { value?: unknown }).value === 'string') return (node as { value: string }).value;
  if ('children' in node) return (node as Parent).children.map((c) => footnoteText(c as Nodes)).join(' ');
  return '';
}

/** A raw HTML block in Markdown is parsed with the HTML extractor so its content takes part in the
 * comparison; the report shows that this happened. Comments and bare tags without text yield nothing. */
function handleRawHtml(ctx: Ctx, value: string, line: number | undefined, listItem?: ListInfo): void {
  // The closed formatting elements are opened again in front of the block (0.2.54): a browser has already done so at the
  // line break before it, and in a table's structure, where it has not, the next text or table part the block writes
  // reads the same either way.
  reopenWrappers(ctx);
  // A table part's start tag outside any table is dropped (0.2.54) where the parse sees whether a table is open: with
  // the wrappers written in front of the block, or with no table among them.
  const strays = !ctx.wrappers.some((w) => w.name.toLowerCase() === 'table');
  // Wrappers an earlier raw block left open are written in front of this one, on the same line, so the extractor
  // sees the same element tree a browser would and hides what a covering wrapper still holds (P07). A wrapper that
  // hides is written with the hidden attribute whatever hid it, and an anchor with its href.
  // A held wrapper is written hidden with a mark of its own, so the next stack knows a clone of it is not hidden.
  const prefix = ctx.wrappers.map(wrapperTag).join('');
  // The stack always follows the prefix, because a closing tag here may end an element opened earlier. The extractor
  // sees the prefix only while an open element hides content or links it: with nothing of the kind open the block is
  // read on its own, as before (a long run of unclosed visible tags costs the stack but no tree per block).
  // An open table counts as well (0.2.54): a table part's start tag in the block closes what a browser moved out of the
  // table, as in a "<div hidden>" before a "<tr>", and read on its own the block kept it open.
  const relevant = ctx.wrappers.some((w) => w.covers || w.held === true || w.href !== undefined || w.name.toLowerCase() === 'table');
  // The id marks of 0.2.55 are bookkeeping of the tool's own, so they do not count toward the limit, which stays where
  // 0.2.54 drew it.
  let marks = 0;
  for (const w of ctx.wrappers) if (w.id !== undefined) marks += ID_MARK.length + String(w.id).length + 4;
  ctx.wrapperWork += prefix.length - marks;
  if (ctx.wrapperWork > MAX_RAW_WRAPPER_WORK) {
    throw new MarkdownExtractError(`Raw HTML wrapper limit exceeded: the elements that raw HTML blocks leave open are written in front of every later block, and this document needs more than ${MAX_RAW_WRAPPER_WORK} characters of that. The comparison was not run; close the elements within the block that opens them.`);
  }
  // The extraction reads the block with a placeholder where a Markdown container stands among the wrappers (0.2.54), so
  // a raw heading or p start tag in a list item does not close one opened before the list, as a browser keeps it. It is
  // taken from the wrappers and containers as they stand in front of the block, before the block's own tags move them.
  const framed = relevant ? containerPrefix(ctx, prefix) : '';
  const opened = openWrappers(prefix, value, ctx.containers, ctx.maxDepth + 8, () => ctx.nextId++, (id, index) => liftedHider(ctx, id, index));
  ctx.wrappers = opened.stack;
  ctx.afeOff = opened.reopen;
  if (ctx.wrappers.length > ctx.maxDepth) throw new HtmlDepthError(ctx.wrappers.length, ctx.maxDepth);
  const fragment = relevant ? framed + value : value;
  const dropStrayParts = relevant || strays;
  // Text check for the fallback warning, taken from the parsed DOM rather than from regex stripping:
  // comments are not text, and script, style, template and noscript are page machinery on both sides,
  // so their content does not count as skipped text. Hidden elements are left out, as in the extraction.
  // Raw, not normalized (0.2.50, F40 of the outside review of 2026-12-05): the excerpt masks the text before its white
  // space collapses, and a password after a tab in a raw block showed whole when the text came here normalized.
  const rawText = visibleText(fragment, dropStrayParts);
  const textOnly = strictNormalize(rawText);
  let parsed: Extraction | null = null;
  try {
    parsed = extractHtml(`<body>${fragment}</body>`, { selector: 'body', baseUrl: ctx.base, maxDepth: ctx.maxDepth + 1, fragment: true, dropStrayParts });
  } catch (err) {
    // A block nested past the caller's limit stops the comparison like the same nesting in the HTML page does
    // (run.ts turns this into the RunError, exit 2). Any other parse failure still falls back to the warning.
    // The wrapper body is one level the block does not have, so the limit passed above is one higher and the
    // reported depth one lower: the block is held to the same limit, and reported in the same terms, as the
    // same element tree on the HTML side.
    if (err instanceof HtmlDepthError) throw new HtmlDepthError(err.depth - 1, ctx.maxDepth, err.atLeast);
    // A link target over the limit stops the comparison, as it does on the HTML side.
    if (err instanceof LinkTargetError) throw err;
    parsed = null;
  }
  const blocks = parsed?.blocks ?? [];
  if (blocks.length > 0) {
    let lead = listItem !== undefined && rawLeadsItem(value);
    for (const b of blocks) {
      // The wrapper <body> sits on the fragment's first line, so the extractor's line is 1-based within
      // the fragment and maps onto the html node's start line.
      const inner = b.location.line;
      const absolute = line !== undefined && inner !== undefined ? line + inner - 1 : line;
      let block: Block = { ...b, location: { line: absolute, blockIndex: ctx.blocks.length } };
      // A list inside a raw block sits below the Markdown list the block is in (MP-05).
      if (block.list && ctx.listDepth > 0) block = { ...block, list: { ...block.list, depth: block.list.depth + ctx.listDepth } };
      // The first block of a raw block that leads a Markdown list item is the item's own text, or the item's leading
      // heading, code or table, and carries the item's list context (MP-05, MP-06). A nested list there has its own.
      if (lead) {
        lead = false;
        if (!block.list && listItem) block = { ...block, ...(block.type === 'paragraph' ? { type: 'listItem' as const } : {}), list: { ...listItem } };
      }
      ctx.blocks.push(block);
    }
    // The nested extraction's own structural "not compared" issues (a spanned table, a reversed list) were
    // read off parsed.blocks only up to here; parsed.issues was silently dropped, so a page whose span or
    // reversed numbering lived inside a raw HTML block in the Markdown showed only the generic
    // MARKDOWN_RAW_HTML_PARSED note about readers that do not render HTML, with no disclosure that the span
    // or the numbering itself was not reliably compared (N-P-raw-html, found by an outside review
    // 2026-09-28). The line offset matches the block loop just above.
    for (const i of parsed?.issues ?? []) {
      const absolute = line !== undefined && i.line !== undefined ? line + i.line - 1 : line;
      ctx.issues.push({ ...i, line: absolute });
    }
    ctx.issues.push({ code: 'MARKDOWN_RAW_HTML_PARSED', severity: 'info', message: `A raw HTML block in the Markdown was parsed as HTML (${blocks.length} block(s)); Markdown readers that do not render HTML will not see it.`, line, excerpt: excerpt(rawText) });
  } else if (textOnly !== '') {
    ctx.issues.push({ code: 'MARKDOWN_RAW_HTML_SKIPPED', severity: 'warning', message: 'A raw HTML block in the Markdown carries text that could not be parsed into blocks; it was not compared.', line, excerpt: excerpt(rawText) });
  }
}

/**
 * Whether a raw HTML block that leads a Markdown list item is read as the item's own content, by the rule of html.ts
 * handleListItem: the item's own text or inline content, a paragraph without block children, a heading, a pre or a
 * table. Any other block element (div, blockquote, section, details, a list) is a block child of the item and gets no
 * list context, as on the HTML side (N-1).
 */
function rawLeadsItem(value: string): boolean {
  for (const node of parseHtmlDocument(value).children) {
    if (node instanceof Text) {
      if (node.data.trim() !== '') return true;
      continue;
    }
    if (!(node instanceof Element)) continue;
    const name = node.name.toLowerCase();
    if (opensExcludedSubtree(name, node.attribs) || node.attribs['hidden'] !== undefined || node.attribs['aria-hidden'] === 'true') continue;
    if (name === 'p') return !node.children.some((c) => c instanceof Element && BLOCK_TAGS.has(c.name.toLowerCase()));
    if (/^h[1-6]$/.test(name) || name === 'pre' || name === 'table') return true;
    return !BLOCK_TAGS.has(name);
  }
  return false;
}

/** `prefix` (one start tag per wrapper, handleRawHtml) with a CONTAINER_PLACEHOLDER start tag where each open Markdown
 * container began. */
function containerPrefix(ctx: Ctx, prefix: string): string {
  if (!ctx.containers.some((c) => !c.closed)) return prefix;
  const tags = ctx.wrappers.map(wrapperTag);
  let out = '';
  for (let i = 0; i <= tags.length; i++) {
    for (const c of ctx.containers) if (!c.closed && c.depth === i) out += `<${CONTAINER_PLACEHOLDER}>`;
    if (i < tags.length) out += tags[i];
  }
  return out;
}

/** The start tag a wrapper is written with in front of a raw block (handleRawHtml). */
function wrapperTag(w: Wrapper): string {
  return `<${w.name}${w.covers ? ' hidden' : w.held === true ? ` hidden ${HELD_MARK}` : ''}${w.point === true ? ' encoding="text/html"' : ''}${w.id !== undefined ? ` ${ID_MARK}="${w.id}"` : ''}${w.href !== undefined ? ` href="${w.href.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"` : ''}>`;
}

/**
 * Reads a Markdown block unless a raw HTML wrapper from an earlier block that hides what it holds is around it
 * (placement). A block that only elements such as a span or a q hide, inside a Markdown container that began after them,
 * is read and kept instead of dropped (0.2.55, Held): the end tag of a formatting element across the container lifts
 * those elements off the stack, and the container, its blocks included, is shown. Every other hidden block is left
 * unread, so its issues are never reported.
 */
function readUnlessHidden(ctx: Ctx, read: () => void): void {
  const hiders = placement(ctx).filter((w) => w.covers || w.held === true);
  if (hiders.length === 0) {
    read();
    return;
  }
  const chain = ctx.containers.filter((c) => !c.closed);
  if (chain.length === 0) return;
  const remaining = new Set<number>();
  for (const w of hiders) {
    if (w.id === undefined || w.held === true) return;
    remaining.add(w.id);
  }
  const held: Held = { seq: ctx.heldSeq++, remaining, chain, at: ctx.blocks.length, issuesAt: ctx.issues.length, blocks: [], issues: [], notes: [] };
  const shown = { blocks: ctx.blocks, issues: ctx.issues, notes: ctx.notes };
  ctx.blocks = held.blocks;
  ctx.issues = held.issues;
  ctx.notes = held.notes;
  try {
    read();
  } finally {
    ctx.blocks = shown.blocks;
    ctx.issues = shown.issues;
    ctx.notes = shown.notes;
  }
  if (held.blocks.length === 0 && held.issues.length === 0 && held.notes.length === 0) return;
  for (const id of remaining) {
    const list = ctx.heldBy.get(id);
    if (list === undefined) ctx.heldBy.set(id, [held]);
    else list.push(held);
  }
}

/** The element `id` was lifted off the stack from around the containers that began inside it, at position `index` of
 * the stack (the outermost 0): the blocks held for it come out of it when a container in their chain is still open and
 * began inside it, and are shown once no other element hides them. */
function liftedHider(ctx: Ctx, id: number, index: number): void {
  const list = ctx.heldBy.get(id);
  if (list === undefined) return;
  ctx.heldBy.delete(id);
  for (const held of list) {
    if (!held.chain.some((c) => !c.closed && c.depth > index)) continue;
    held.remaining.delete(id);
    if (held.remaining.size === 0) ctx.released.push(held);
  }
}

/** Puts the released blocks where they stood among the shown ones and numbers the blocks again. */
function mergeReleased(ctx: Ctx): void {
  if (ctx.released.length === 0) return;
  const released = ctx.released.slice().sort((a, b) => a.seq - b.seq);
  const blocks: Block[] = [];
  const issues: ExtractionIssue[] = [];
  let b = 0;
  let n = 0;
  for (let i = 0; i <= ctx.blocks.length; i++) {
    for (; b < released.length && released[b]!.at <= i; b++) blocks.push(...released[b]!.blocks);
    if (i < ctx.blocks.length) blocks.push(ctx.blocks[i]!);
  }
  for (let i = 0; i <= ctx.issues.length; i++) {
    for (; n < released.length && released[n]!.issuesAt <= i; n++) issues.push(...released[n]!.issues);
    if (i < ctx.issues.length) issues.push(ctx.issues[i]!);
  }
  for (const h of released) ctx.notes.push(...h.notes);
  blocks.forEach((block, i) => {
    block.location.blockIndex = i;
  });
  ctx.blocks = blocks;
  ctx.issues = issues;
}

// The elements that put a browser's tree builder in table mode when they are the current node: content the table has
// no place for is then moved out in front of the table (foster parenting). TABLE_INNER_TAGS are what stays inside.
const TABLE_MODE_TAGS = new Set(['table', 'colgroup', 'tbody', 'thead', 'tfoot', 'tr']);
const TABLE_INNER_TAGS = new Set(['caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'template', 'script', 'style']);

/**
 * The open elements a block written now sits in, the innermost first, as a browser places it (0.2.52, T1 of Tek-958).
 * The raw HTML wrappers and the open Markdown containers make one stack (readEndTag). Each element's parent is the one
 * below it, except where the one below is a table, a row group or a row and the element has no place there: a browser
 * moves it, with what it then holds, in front of the last table, so its parent is the element below that table. A
 * block written while a table, a row group or a row is the current node is moved the same way. Up to 0.2.51 every open
 * wrapper counted, so "<table hidden>" hid every later Markdown block although a browser shows them in front of the
 * table. A cell, a caption and the rest of TABLE_INNER_TAGS stay in the table and keep what it hides hidden.
 */
function placement(ctx: Ctx): Wrapper[] {
  const stack: Wrapper[] = [];
  let c = 0;
  const open = ctx.containers;
  // A container that began with i wrappers open sits between wrapper i - 1 and wrapper i; an ended one is gone.
  for (let i = 0; i < ctx.wrappers.length; i++) {
    for (; c < open.length && open[c]!.depth <= i; c++) if (!open[c]!.closed) stack.push({ name: open[c]!.end, covers: false });
    stack.push(ctx.wrappers[i]!);
  }
  for (; c < open.length; c++) if (!open[c]!.closed) stack.push({ name: open[c]!.end, covers: false });
  // lastTable[k]: the index of the last table at or below k with no template between, or -1. A template above the last
  // table is the place a browser inserts into ("appropriate place for inserting a node": when the last template is
  // lower in the stack than the last table, the node goes into the template's contents), so what is written while a
  // row or a row group is the current node inside the template is not moved in front of the table (0.2.55).
  const lastTable: number[] = [];
  for (let k = 0; k < stack.length; k++) {
    const n = stack[k]!.name.toLowerCase();
    lastTable.push(n === 'table' ? k : n === 'template' ? -1 : k > 0 ? lastTable[k - 1]! : -1);
  }
  // A tr or tbody in svg or math (ns) is no table part (0.2.55).
  const tableMode = (k: number): boolean => k >= 0 && lastTable[k]! >= 0 && stack[k]!.ns === undefined && TABLE_MODE_TAGS.has(stack[k]!.name.toLowerCase());
  const out: Wrapper[] = [];
  let i = stack.length - 1;
  if (tableMode(i)) i = lastTable[i]! - 1;
  while (i >= 0) {
    out.push(stack[i]!);
    i = tableMode(i - 1) && !TABLE_INNER_TAGS.has(stack[i]!.name.toLowerCase()) ? lastTable[i - 1]! - 1 : i - 1;
  }
  return out;
}

/**
 * The elements still open at the end of a raw HTML fragment, all of them from the outermost. An element hides content
 * when it is hidden or aria-hidden or the HTML side leaves its subtree out (a nav, a form, a role such as navigation);
 * a visible anchor with an href links what it holds. The visible elements are kept as well, because an element opened
 * in an earlier block can be hidden or linked only by a later one, and because their closing tags close what is open
 * inside them: </ul> ends an open <li hidden> (MP-07). The parser is not ended, because ending it closes every open
 * element and the open ones are the answer. The stack is written in front of every following raw block, so the caller
 * stops the comparison when it is deeper than the nesting limit, as the same nesting is on the HTML side.
 *
 * The end tags in the value are read the way a browser reads them against the wrappers and the Markdown containers
 * around the block (0.2.51, F11 and the release fuzz): a closing tag that pops a wrapper ends every container that began
 * above it, and a </blockquote>, </ul>, </ol> or </li> goes through readEndTag, so it ends the container it reaches
 * together with every wrapper opened inside it, and it is ignored where an element bounds its scope. htmlparser2 alone
 * ignores such a tag when no wrapper has its name, and pops a wrapper of that name that sits below the container. Any
 * other end tag is ignored where an element that bounds its scope is open inside the wrapper of its name, as on the HTML
 * side (0.2.52, O1 of Tek-958, scopeIgnoresEndTag).
 */
function openWrappers(prefix: string, value: string, containers: ContainerScope[], depthCap: number, newId: () => number, onLift: (id: number, index: number) => void): { stack: Wrapper[]; reopen: Wrapper[] } {
  const stack: Wrapper[] = [];
  // The prefix replays the wrappers already open; it is written first and on its own, so that only the end tags of the
  // value touch the containers. The tokenizer treats the two writes as one text.
  let tracking = false;
  // The parser reopens formatting elements and runs the adoption agency on this stack (0.2.54): a reopened element is a
  // wrapper like any other, and the adoption agency takes wrappers out of the middle of the stack.
  const tree: TreeOps = {
    opened: () => stack[stack.length - 1],
    create: (name, attribs) => wrapperFor(name, unheld(attribs)),
    // A node the adoption agency moves under another element is held by an element that left the stack only where its
    // new parent is.
    append(node, parent) {
      const w = node as Wrapper;
      if (parent !== undefined && (parent as Wrapper).held === true) w.held = true;
      else delete w.held;
    },
    moveChildren() {},
    restack(nodes) {
      stack.length = 0;
      for (const n of nodes) stack.push(n as Wrapper);
    },
    // A form that leaves the stack from under open elements still holds them, so a form the HTML side leaves out keeps
    // hiding them (0.2.54).
    detached(node, inner) {
      const held = node as Wrapper;
      if (!held.covers && held.held !== true) return;
      for (const w of inner) (w as Wrapper).held = true;
    },
    // A formatting element the adoption agency takes out from around a Markdown container: the containers that began
    // after it now begin one wrapper lower.
    lifted(index) {
      // A hiding element taken off the stack from around the containers that began inside it: they are no longer in it
      // (0.2.55). The depths are read before this lift moves them.
      const gone = stack[index];
      if (gone?.id !== undefined) onLift(gone.id, index);
      for (const c of containers) if (!c.closed && c.depth > index) c.depth--;
    },
  };
  const parser: EndTagParser = new EndTagParser({
    onopentag(name, attribs) {
      // The id and held marks are the tool's own and are read only from the prefix it wrote: ones that the document writes
      // on an element of its own are dropped, so they cannot release the blocks a real hiding element holds (0.2.55; the
      // held mark since check round 13 of 0.2.55).
      const w = wrapperFor(name, tracking ? withoutMarks(attribs) : attribs);
      const ns = parser.foreignAt(0);
      if (ns !== 0) w.ns = ns;
      // An element of the value that hides and that an end tag can lift out from around a container gets an id, which the
      // prefix carries to the next raw block (0.2.55).
      else if (tracking && w.covers && liftsAcross(name)) w.id = newId();
      stack.push(w);
    },
    onclosetag() {
      stack.pop();
      if (tracking) closeAbove(containers, stack.length);
    },
  }, { decodeEntities: true }, tree);
  parser.depthCap = depthCap;
  // A Markdown container opened after the innermost wrapper is the current node in a browser (0.2.54).
  parser.containerInnermost = () => containers.some((c) => !c.closed && c.depth === stack.length);
  parser.containerDepth = () => {
    let depth = -1;
    for (const c of containers) if (!c.closed && c.depth > depth) depth = c.depth;
    return depth;
  };
  // A Markdown container that began inside the formatting element would move with it in a browser; the containers are
  // not on the parser's stack, so the element is closed as htmlparser2 closes it (a named limit of the README).
  parser.adoptable = (index) => !containers.some((c) => !c.closed && c.depth > index);
  parser.containersBeyond = (index) => {
    let n = 0;
    for (const c of containers) if (!c.closed && c.depth > index) n++;
    return n;
  };
  parser.liftDepth = (index) => {
    let depth = Number.POSITIVE_INFINITY;
    for (const c of containers) if (!c.closed && c.depth > index && c.depth < depth) depth = c.depth;
    return depth === Number.POSITIVE_INFINITY ? index + 1 : depth;
  };
  // The prefix replays every wrapper still open, so the parser sees whether a table holds a row or cell start tag.
  parser.dropStrayParts = true;
  parser.endTag = (name) => {
    if (tracking && !CONTAINER_END_TAGS.has(name) && readsAsAnyOther(name)) {
      // A Markdown container is special in a browser: an "any other end tag" such as </span> is ignored when one began
      // inside the element of that name (0.2.54). Up to 0.2.53 it popped the element and ended the container.
      for (let w = stack.length - 1; w >= 0; w--) {
        if (stack[w]!.name !== name) continue;
        if (containers.some((c) => !c.closed && c.depth > w)) return true;
        break;
      }
    }
    if (!tracking || !CONTAINER_END_TAGS.has(name)) return scopeIgnoresEndTag(parser.openNames(), name, (i) => parser.foreignAt(i), parser.foreignRootOpen());
    const hit = readEndTag(stack, containers, name);
    // A wrapper of that name is the element htmlparser2 pops as well.
    if (hit !== null && !hit.container) return false;
    if (hit !== null) {
      for (let j = hit.index; j < containers.length; j++) containers[j]!.closed = true;
      parser.popTo(containers[hit.index]!.depth, () => stack.length);
    }
    return true;
  };
  parser.write(prefix);
  tracking = true;
  parser.write(value);
  return { stack, reopen: parser.reopenable().map((r) => wrapperFor(r.name, unheld(r.attribs))) };
}

// The attribute a held wrapper carries in the prefix, next to hidden (handleRawHtml).
const HELD_MARK = 'data-markdown-parity-check-held';
// The attribute that carries the id of a hiding wrapper in the prefix (0.2.55, Wrapper.id).
const ID_MARK = 'data-markdown-parity-check-id';

/** The attributes of a clone of an element: a held element's mark and the hidden attribute written with it go. */
/** The attributes without the tool's own marks, which only the prefix it writes may carry. */
function withoutMarks(attribs: Record<string, string>): Record<string, string> {
  if (attribs[HELD_MARK] === undefined && attribs[ID_MARK] === undefined) return attribs;
  const out = { ...attribs };
  delete out[HELD_MARK];
  delete out[ID_MARK];
  return out;
}

function unheld(attribs: Record<string, string>): Record<string, string> {
  if (attribs[HELD_MARK] === undefined && attribs[ID_MARK] === undefined) return attribs;
  const out = { ...attribs };
  if (attribs[HELD_MARK] !== undefined) {
    delete out[HELD_MARK];
    delete out['hidden'];
  }
  delete out[ID_MARK];
  return out;
}

/** The wrapper for an element a raw block opens: whether it hides what it holds, and the href of a visible anchor. */
function wrapperFor(name: string, attribs: Record<string, string>): Wrapper {
  const held = attribs[HELD_MARK] !== undefined;
  const own = held ? unheld(attribs) : attribs;
  const covers = own['hidden'] !== undefined || own['aria-hidden'] === 'true' || opensExcludedSubtree(name, own);
  const wrapper: Wrapper = { name, covers };
  if (held) wrapper.held = true;
  if (attribs[ID_MARK] !== undefined) wrapper.id = Number(attribs[ID_MARK]);
  if (name === 'annotation-xml' && ANNOTATION_HTML_ENCODINGS.has((own['encoding'] ?? '').toLowerCase())) wrapper.point = true;
  if (name === 'a' && attribs['href'] !== undefined && !covers) {
    // The href is written into the prefix of every raw HTML block that follows while the anchor is open, so a long
    // one costs its length for each of them (0.2.39), also inside a wrapper that hides the blocks and never resolves it.
    if (attribs['href'].length > MAX_LINK_TARGET_CHARS) throw new LinkTargetError(attribs['href'].length);
    wrapper.href = attribs['href'];
  }
  return wrapper;
}

const CONTAINER_END_TAGS = new Set(['blockquote', 'ul', 'ol', 'li']);
// The parts of a table's structure (visibleText).
const TABLE_PART_TAGS = new Set(['caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']);


/** The text of an HTML fragment as a parser sees it, its text nodes joined with a space and not normalized: comments and
 * machinery elements excluded. */
function visibleText(fragment: string, dropStrayParts: boolean): string {
  const parts: string[] = [];
  // The mode says where the nodes stand, read the way html.ts reads a table the page hides (0.2.52, T1 of Tek-958):
  // 'open' anywhere else; 'table' in the structure of a hidden table, row group or row, where a cell or caption is
  // hidden with the table and the rest is what a browser moves out in front of it; 'moved' inside such moved content,
  // where a table part belongs back in the hidden table.
  const walk = (nodes: ChildNode[], mode: 'open' | 'table' | 'moved' = 'open'): void => {
    for (const node of nodes) {
      if (node instanceof Text) parts.push(node.data);
      else if (node instanceof Element) {
        const name = node.name.toLowerCase();
        const hides = node.attribs['hidden'] !== undefined || node.attribs['aria-hidden'] === 'true' || opensExcludedSubtree(name, node.attribs);
        if (name === 'table') {
          walk(node.children, hides ? 'table' : 'open');
          continue;
        }
        // A tr, td or caption in svg or math is no part of a table (0.2.55): it hides what it holds as any element does.
        const part = !FOREIGN_NODES.has(node);
        if (mode === 'moved' && part && TABLE_PART_TAGS.has(name)) continue;
        if (part && TABLE_MODE_TAGS.has(name)) {
          walk(node.children, mode === 'table' || hides ? 'table' : 'open');
          continue;
        }
        if (mode === 'table' && part && TABLE_PART_TAGS.has(name)) continue;
        // The subtrees the HTML side leaves out (script, style, template, noscript, nav, form, dialog, a role such as
        // navigation and the rest of opensExcludedSubtree) are not text that was left unread (MP-04).
        if (hides) continue;
        walk(node.children, mode === 'open' ? 'open' : 'moved');
      }
    }
  };
  walk(parseHtmlDocument(fragment, {}, false, undefined, dropStrayParts).children);
  return parts.join(' ');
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
// swapped back in every string of the tree. Text that holds the character already is left as it is.
const SLASH_SHIELD = String.fromCharCode(0xe000);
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
function shieldUnquotedSlashes(text: string, skip?: ReadonlySet<number>): { text: string; tags: ShieldedTag[] } {
  const tags: ShieldedTag[] = [];
  if (!text.includes('<') || text.includes(SLASH_SHIELD)) return { text, tags };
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
        out += text.slice(copied, at) + SLASH_SHIELD;
        copied = at + 1;
      }
      tags.push({ start: i, slashes: tag.slashes });
    }
    i = tag.end - 1;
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
function unshieldTree(tree: Root): void {
  const stack: unknown[] = [tree];
  while (stack.length > 0) {
    const node = stack.pop() as Record<string, unknown>;
    for (const key of Object.keys(node)) {
      const v = node[key];
      if (typeof v === 'string') {
        if (v.includes(SLASH_SHIELD)) node[key] = v.split(SLASH_SHIELD).join('/');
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

export function extractMarkdown(source: string, options: MarkdownExtractOptions = {}): Extraction {
  const mode = options.frontMatter ?? 'keep';
  const fm = scanFrontMatter(source, mode);
  const parse = (text: string): Root => fromMarkdown(text, { extensions: [gfm(), listAfterIndentedCodeExtension], mdastExtensions: [gfmFromMarkdown()] });
  let shielded = shieldUnquotedSlashes(fm.text);
  let tree: Root = parse(shielded.text);
  // Every swapped slash must end up inside an html node. A tag that fails is dropped from the shielding and the text is
  // parsed again; after two such rounds whatever is left is parsed unshielded. At most four parses (0.2.51, F39).
  if (shielded.tags.length > 0) {
    const dropped = new Set<number>();
    for (let round = 0; round < 2 && shielded.tags.length > 0; round++) {
      const bad = misplacedShields(tree, shielded.tags);
      if (bad.size === 0) break;
      for (const start of bad) dropped.add(start);
      shielded = shieldUnquotedSlashes(fm.text, dropped);
      tree = parse(shielded.text);
    }
    if (shielded.tags.length > 0 && misplacedShields(tree, shielded.tags).size > 0) {
      shielded = { text: fm.text, tags: [] };
      tree = parse(fm.text);
    }
  }
  if (shielded.text !== fm.text) unshieldTree(tree);
  const maxDepth = options.maxDepth ?? MAX_NESTING_DEPTH;
  const depth = treeDepth(tree);
  if (depth > maxDepth) throw new MarkdownExtractError(`Markdown nesting depth ${depth} exceeds the limit of ${maxDepth} levels; the comparison was not run.`);
  const ctx: Ctx = { base: options.baseUrl ?? null, source: fm.text, blocks: [], notes: [], issues: [], definitions: collectDefinitions(tree), listDepth: 0, maxDepth, wrappers: [], wrapperWork: 0, containers: [], afeOff: [], heldBy: new Map(), released: [], nextId: 1, heldSeq: 0 };
  // The body goes to excerpt as it is (0.2.50, F5 of the outside review of 2026-12-05): collapsing its white space first
  // turned a tab or a line break after the colon of "https://user:<tab>secret@host/p" into a plain space, which the
  // masking reads as prose. excerpt collapses the white space after it has masked the raw text.
  const fmExcerpt = () => excerpt(fm.body);
  if (mode === 'strip' && fm.skippedLines > 0) {
    ctx.notes.push(`Front matter (${fm.skippedLines} lines) was stripped as requested (--front-matter strip).`);
    ctx.issues.push({ code: 'MARKDOWN_FRONT_MATTER_STRIPPED', severity: 'info', message: `Lines 1-${fm.skippedLines} were stripped as front matter (--front-matter strip) and not compared.`, line: 1, excerpt: fmExcerpt() });
  } else if (mode === 'strip') {
    ctx.notes.push('--front-matter strip was given but the document does not start with a fenced block; nothing was stripped.');
  } else if (fm.looksLikeYaml) {
    ctx.issues.push({ code: 'MARKDOWN_POSSIBLE_FRONT_MATTER', severity: 'warning', message: 'The document starts with a fenced block that looks like YAML front matter. It was compared as written (nothing is removed by default); pass --front-matter strip if it is metadata.', line: 1, excerpt: fmExcerpt() });
  }
  for (const child of tree.children) handleFlow(ctx, child);
  mergeReleased(ctx);
  if (fm.skippedLines > 0) {
    for (const b of ctx.blocks) if (b.location.line !== undefined) b.location.line += fm.skippedLines;
    for (const i of ctx.issues) if (i.code !== 'MARKDOWN_FRONT_MATTER_STRIPPED' && i.line !== undefined) i.line += fm.skippedLines;
  }
  markBaseMaskedLinks(ctx.blocks, [options.baseUrl], options.baseMasked ?? false);
  return { blocks: ctx.blocks, strategy: 'markdown', confidence: 'high', notes: ctx.notes, issues: ctx.issues };
}
