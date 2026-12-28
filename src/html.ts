// HTML main-content extraction into the shared block model. Uses parse5 (tree.ts) and css-select (selectors). The page
// and the HTML that render.ts writes for the Markdown are both read here. No JavaScript is executed; dynamic pages are
// compared as served.

import { FOREIGN_NODES, FOREIGN_NS, parseHtmlDocument, ParseDepthStop, ParseReopenStop, REOPENED_NODES } from './tree.js';
import type { RawBlock, Rendered } from './render.js';
import { selectAll } from 'css-select';
import { Comment, Element, Text, type AnyNode, type ChildNode, type Document, type ParentNode } from 'domhandler';
import type { Block, Extraction, ExtractionIssue, Link, ListInfo } from './model.js';
import { excerpt, extractNumbers, LinkTotalError, looseNormalize, markBaseMaskedLinks, maskEnteredValue, MAX_LINK_TARGET_TOTAL, normalizeCode, redactText, referenceThrough, relativeHrefRelation, resolveHref, shownField, shownNormalize, stripControlChars, strictNormalize } from './normalize.js';

export interface HtmlExtractOptions {
  /** Opt-in component semantics. The default keeps generic HTML visibility rules. */
  profile?: 'generic' | 'starlight';
  /** User supplied CSS selector for the main content. */
  selector?: string;
  /** Base URL for resolving relative links; a <base href> in the document takes precedence. */
  baseUrl?: string | null;
  /** The base can hold text that the masking hides (SourceInput in run.ts, markBaseMaskedLinks). */
  baseMasked?: boolean;
  /** What a report shows for the base, used for a link to the page itself when the base is masked. */
  shownBase?: string;
  /** Deepest element nesting accepted, counted from the document root. Default MAX_NESTING_DEPTH. */
  maxDepth?: number;
  /** Internal, set only by the Markdown extractor (not part of the public API in core.ts): the source is the HTML that
   * render.ts wrote for a Markdown document. Its body is the content whatever it holds, a header or footer directly under
   * it is content and not page chrome, and lines and masked links are those of the Markdown. */
  rendered?: Rendered;
  /** For rendered Markdown: given the text of a block, whether a report hides the part of an address that a position lies in. */
  hiddenIn?: (text: string) => (at: number) => boolean;
}

export class HtmlExtractError extends Error {
  /** The user-supplied value the message names (here, --selector), capped the way the hosted validator's cut()
   * (src/worker.ts in turva-worker) caps a reflected value: in its own field, not only interpolated into the sentence, and bounded so an
   * arbitrarily long selector cannot make the error text arbitrarily long (V10-P3-01, found by an outside
   * review 2026-09-28). Report rendering still masks every string, value included, through redactText. */
  value?: string;
  constructor(message: string, value?: string) {
    super(message);
    // Masked before the cut (0.2.50, F33 of the outside review of 2026-12-05): a cut that fell in front of the "=" of a
    // fragment value left a value that no masking recognizes.
    if (value !== undefined) this.value = capValue(redactText(value));
  }
}

/** Caps a value that a message reflects back to the caller, the same length the hosted validator's cut() (src/worker.ts in turva-worker) uses, and
* drops a trailing lone high surrogate a plain slice can leave behind. */
function capValue(s: string, n = 120): string {
  const cut = s.slice(0, n);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** Default nesting limit for both extractors. The extraction walks the tree recursively, and a document
 * nested a few thousand levels deep exhausts the call stack (measured 2026-09-11: 5 000 nested div
 * elements under Node.js 24). Real pages stay far below this. */
export const MAX_NESTING_DEPTH = 1024;

/** Deepest element nesting under a node, counted with an explicit stack so the count itself cannot
 * exhaust the call stack. An element that the parser added (html, head, body or tbody with no tag in the source, which has
 * no startIndex) is no level, so a page that leaves these tags out has the same limit as before (0.3.0). `uncounted`
 * names further elements by their start offset. */
export function nestingDepth(node: ParentNode, uncounted?: ReadonlySet<number>): number {
  let max = 0;
  const stack: Array<[ChildNode, number]> = node.children.map((c) => [c, 0]);
  while (stack.length > 0) {
    const [n, above] = stack.pop()!;
    if (!(n instanceof Element)) continue;
    const d = n.startIndex === null || uncounted?.has(n.startIndex) ? above : above + 1;
    if (d > max) max = d;
    for (const c of n.children) stack.push([c, d]);
  }
  return max;
}

// title, noembed and noframes hold text that no browser shows, wherever they stand (0.3.0).
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'noembed', 'noframes', 'title', 'template', 'nav', 'iframe', 'svg', 'canvas', 'object', 'embed', 'map', 'form', 'button', 'input', 'select', 'textarea', 'dialog']);
function isSkippedTag(el: Element): boolean {
  if (!SKIP_TAGS.has(el.name)) return false;
  const ns = FOREIGN_NS.get(el) ?? 0;
  return ns === 0 || (el.name === 'svg' && ns === 1);
}
const SKIP_ROLES = new Set(['navigation', 'banner', 'contentinfo', 'complementary', 'search', 'menu', 'menubar', 'dialog']);
// The roles of WAI-ARIA 1.2 that a page can name. The role attribute is a list of tokens, and the first one that is
// a known role is the role of the element; a token the list does not know is a fallback that is passed over.
const KNOWN_ROLES = new Set([
  'alert', 'alertdialog', 'application', 'article', 'banner', 'blockquote', 'button', 'caption', 'cell', 'checkbox', 'code', 'columnheader', 'combobox',
  'complementary', 'contentinfo', 'definition', 'deletion', 'dialog', 'directory', 'document', 'emphasis', 'feed', 'figure', 'form', 'generic', 'grid',
  'gridcell', 'group', 'heading', 'img', 'insertion', 'link', 'list', 'listbox', 'listitem', 'log', 'main', 'marquee', 'math', 'menu', 'menubar',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'meter', 'navigation', 'none', 'note', 'option', 'paragraph', 'presentation', 'progressbar', 'radio',
  'radiogroup', 'region', 'row', 'rowgroup', 'rowheader', 'scrollbar', 'search', 'searchbox', 'separator', 'slider', 'spinbutton', 'status', 'strong',
  'subscript', 'superscript', 'switch', 'tab', 'table', 'tablist', 'tabpanel', 'term', 'textbox', 'time', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid',
  'treeitem',
]);
/** Whether the value of a role attribute names a left-out role: the first token that is a known role, read in
 * lower case after the ASCII white space around the tokens, is one of SKIP_ROLES (0.2.43, K2-F3). Up to 0.2.42 the whole
 * value was compared, so role="navigation foo" and role=" navigation " were compared as content. */
function hasSkippedRole(role: string | undefined): boolean {
  if (role === undefined) return false;
  for (const token of role.split(/[ \t\n\f\r]+/)) {
    const name = token.toLowerCase();
    if (KNOWN_ROLES.has(name)) return SKIP_ROLES.has(name);
  }
  return false;
}
const BLOCK_TAGS = new Set(['address', 'article', 'aside', 'blockquote', 'details', 'summary', 'dd', 'dl', 'dt', 'div', 'fieldset', 'figcaption', 'figure', 'footer', 'header', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hgroup', 'hr', 'li', 'main', 'ol', 'p', 'pre', 'section', 'table', 'ul', 'body', 'html', 'center', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'caption', 'menu', 'dir']);
/** The elements a browser shows as a list. menu and the old dir are bulleted lists like ul (0.3.0). */
const LIST_TAGS = new Set(['ul', 'ol', 'menu', 'dir']);
/** Whether an element is a block of the extraction. A tr, td, th, caption or row group in svg or math is none (0.2.55):
 * a browser reads it as an element of that namespace, which is no part of a table and no block, so its text stays in the
 * run around it. */
function isBlockEl(el: Element): boolean {
  return BLOCK_TAGS.has(el.name) && !(TABLE_PART_TAGS.has(el.name) && FOREIGN_NODES.has(el));
}
const HEADING_RE = /^h([1-6])$/;

interface Ctx {
  profile: 'generic' | 'starlight';
  base: string | null;
  source: string;
  lineStarts: number[];
  blocks: Block[];
  notes: string[];
  root: Element;
  /** Nesting level added to every list inside a Starlight tab panel, because starlight-llms-txt nests the panel
   * content inside the tab's list item. */
  listBase: number;
  /** The item numbers of each numbered list, computed once per list. */
  ordinals: Map<Element, Map<Element, number>>;
  /** The path segment of each element, computed once per parent and tag name. */
  segments: Map<Element, string>;
  /** The depth, the path head and the short path of each element a path was asked for, and of its ancestors (pathOf). */
  paths: Map<Element, PathInfo>;
  /** Coverage issues found deep in the walk (a spanned table, a reversed list); shares the array extractHtml
   * returns, the way pickRoot already pushes EXTRACTION_MULTIPLE_ROOTS into it (0.2.16). */
  issues: ExtractionIssue[];
  /** The Markdown that `source` was rendered from, when it was (HtmlExtractOptions.rendered). */
  rendered: Rendered | null;
  hiddenIn: HtmlExtractOptions['hiddenIn'];
  /** The page's own <base href> as it is written, when it is relative and no base URL is known (Link.baseRef). */
  relativeBase: string | null;
  /** Every written target read through relativeBase, so each is worked out once. */
  baseRefs: Map<string, string | null>;
  /** The resolved form of each link target, so a target that thousands of links repeat is resolved once (0.3.0). */
  resolved: Map<string, string | null>;
  /** Whether an element holds a block, computed once per element (holdsBlock). */
  holds: Map<Element, boolean>;
  /** The characters of the link targets and link texts read so far, against MAX_LINK_TARGET_TOTAL (addLink). */
  linkChars: number;
}

/** The index of the last entry that starts at or before `at`, or -1. */
function lastAtOrBefore<T>(list: readonly T[], at: number, startOf: (entry: T) => number): number {
  let lo = -1;
  let hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (startOf(list[mid]!) <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Where a node starts in the source. In rendered Markdown a text that runs on from the line break in front of it starts
 * at its first character that is no white space, because the break belongs to the block before. */
function startOf(ctx: Ctx, node: AnyNode): number | null {
  let at = node.startIndex;
  if (at === null || at < 0) return null;
  if (ctx.rendered !== null && node instanceof Text) {
    const end = node.endIndex ?? at;
    const first = at;
    while (at < end && isSpace(ctx.source.charCodeAt(at))) at++;
    if (at === end && isSpace(ctx.source.charCodeAt(at))) return first;
  }
  return at;
}
const isSpace = (c: number): boolean => c === 0x20 || (c >= 0x09 && c <= 0x0d);

function lineAt(ctx: Ctx, at: number): number {
  return lastAtOrBefore(ctx.lineStarts, at, (start) => start) + 1;
}

function lineOf(ctx: Ctx, node: AnyNode): number | undefined {
  const at = startOf(ctx, node);
  if (at === null) return undefined;
  if (ctx.rendered === null) return lineAt(ctx, at);
  const { stretches } = ctx.rendered;
  const stretch = stretches[lastAtOrBefore(stretches, at, (s) => s.start)];
  if (stretch === undefined || stretch.line === undefined || !stretch.raw) return stretch?.line;
  return stretch.line + lineAt(ctx, at) - lineAt(ctx, stretch.start);
}

/** The raw HTML block of the Markdown that a node starts in. */
function rawBlockOf(ctx: Ctx, node: AnyNode): RawBlock | undefined {
  if (ctx.rendered === null || ctx.rendered.raws.length === 0) return undefined;
  const at = startOf(ctx, node);
  if (at === null) return undefined;
  const raw = ctx.rendered.raws[lastAtOrBefore(ctx.rendered.raws, at, (r) => r.start)];
  return raw !== undefined && at < raw.end ? raw : undefined;
}

/** Records that the extraction read a piece of visible text, for the report on the raw HTML of a Markdown document. */
function noteText(ctx: Ctx, node: AnyNode, text: string): void {
  if (ctx.rendered !== null && text.trim() !== '') rawBlockOf(ctx, node)?.texts.push(text);
}

/** The most characters of an element name that a path shows. A custom element can have a name as long as the page. */
const PATH_NAME = 64;

/** An element's place for pathOf: its depth (the root, or the top of the tree, is 1), its ancestor at depth PATH_HEAD
 * (itself when it is not that deep), and its whole path when that is at most PATH_HEAD + PATH_TAIL + 1 segments. */
interface PathInfo {
  depth: number;
  head: Element;
  path?: string;
}

const PATH_HEAD = 8;
const PATH_TAIL = 16;

/**
 * The element's path from the extraction root, one segment per element joined with " > ". A path of more than
 * PATH_HEAD + PATH_TAIL + 1 segments shows its first PATH_HEAD segments, "(N more)" for the N segments left out, and its
 * last PATH_TAIL segments (0.2.52, S1 of Tek-958). Up to 0.2.51 every block carried its whole path, so a report grew
 * with the number of blocks times their depth, and the report masking reads every character of it: 30 000 paragraphs
 * under 800 wrapper elements made a JSON report of 154 million characters from a 244 kB page, against 14.5 million
 * with the shortened path. Shorter paths are the same as before. Each element's depth and head are kept in ctx, so a
 * block costs PATH_TAIL steps and not its depth.
 */
function pathOf(ctx: Ctx, el: Element): string {
  const own = pathInfo(ctx, el);
  if (own.path !== undefined) return own.path;
  const tail: string[] = [];
  let cur: Element = el;
  for (let i = 0; i < PATH_TAIL; i++) {
    tail.push(segment(ctx, cur));
    cur = cur.parent as Element;
  }
  return `${pathInfo(ctx, own.head).path!} > (${own.depth - PATH_HEAD - PATH_TAIL} more) > ${tail.reverse().join(' > ')}`;
}

function pathInfo(ctx: Ctx, el: Element): PathInfo {
  const known = ctx.paths.get(el);
  if (known !== undefined) return known;
  // The ancestors without a place yet, innermost first: the climb stops at the root, at the top of the tree, or at an
  // ancestor already known.
  const chain: Element[] = [];
  let above: PathInfo | undefined;
  let cur: Element | null = el;
  while (cur) {
    above = ctx.paths.get(cur);
    if (above !== undefined) break;
    chain.push(cur);
    if (cur === ctx.root) break;
    cur = cur.parent instanceof Element ? cur.parent : null;
  }
  let info: PathInfo = above!;
  for (let i = chain.length - 1; i >= 0; i--) {
    const e = chain[i]!;
    const depth = above === undefined ? 1 : above.depth + 1;
    info = { depth, head: depth <= PATH_HEAD ? e : above!.head };
    if (depth <= PATH_HEAD + PATH_TAIL + 1) info.path = above === undefined ? segment(ctx, e) : `${above.path!} > ${segment(ctx, e)}`;
    ctx.paths.set(e, info);
    above = info;
  }
  return info;
}

/**
 * The element's own part of a path: its tag name, with :nth-of-type(n) when the parent has more than one child of
 * that name. The positions of all same-named siblings are computed at once and kept in ctx. Up to 0.2.12 every
 * block counted its siblings again, so a list of 20 000 items took time quadratic in its length (found by an
 * independent review before 0.2.13 was released).
 */
function segment(ctx: Ctx, el: Element): string {
  const known = ctx.segments.get(el);
  if (known !== undefined) return known;
  const siblings = el.parent ? el.parent.children : [el];
  const same = siblings.filter((c): c is Element => c instanceof Element && c.name === el.name);
  const name = el.name.length > PATH_NAME ? `${el.name.slice(0, PATH_NAME)}(${el.name.length - PATH_NAME} more characters)` : el.name;
  same.forEach((c, i) => ctx.segments.set(c, same.length > 1 ? `${name}:nth-of-type(${i + 1})` : name));
  return ctx.segments.get(el) ?? name;
}

// The class names of each element, split once. hasClass runs on every ancestor of every block of a Starlight page,
// and up to 0.2.38 it split the class attribute again at each call, so a page with one element carrying a long class
// attribute and many pre blocks took time in the product of the two.
// The tree is not changed after parsing, so the answer for an element stays the same.
const classSets = new WeakMap<Element, Set<string>>();

function hasClass(el: Element, name: string): boolean {
  let set = classSets.get(el);
  if (set === undefined) {
    set = new Set((el.attribs.class ?? '').split(/\s+/));
    classSets.set(el, set);
  }
  return set.has(name);
}

function ancestor(el: Element, predicate: (node: Element) => boolean): Element | null {
  let parent = el.parent;
  while (parent instanceof Element) {
    if (predicate(parent)) return parent;
    parent = parent.parent;
  }
  return null;
}

/** The link starlight-llms-txt writes for an iframe. hast-util-to-mdast keeps an iframe only when it has both a
 * source and a title, as a link whose text is the title; any other iframe produces nothing. */
function iframeLink(el: Element): { src: string; title: string } | null {
  const src = el.attribs['src'] ?? '';
  const title = el.attribs['title'] ?? '';
  return src && title ? { src, title } : null;
}

/** The hidden and aria-hidden attributes alone, without the tag, role and page chrome rules of isSkipped. Used
 * where only those two attributes matter (a task checkbox, a hidden-ancestor test); code text uses isSkipped. */
function hiddenAttr(el: Element): boolean {
  return el.attribs['hidden'] !== undefined || el.attribs['aria-hidden'] === 'true';
}

/**
 * Text of code as the page shows it: every text node with its whitespace, except under an element the rest of the
 * extraction skips (isSkipped: the tag, role and page chrome rules, hidden and aria-hidden). Up to 0.2.12 code
 * used textContent, which also returns hidden descendants, so a hidden span inside a code block counted as code
 * while the same span in a paragraph did not (found by an outside review 2026-09-26). Up to 0.2.20 only hidden
 * and aria-hidden were applied here, so the text of a button, template or nav inside a pre was still code while
 * the same element in a paragraph was left out (found by an outside review 2026-10-02).
 */
function visibleCode(nodes: ChildNode[], profile: 'generic' | 'starlight' = 'generic', seen?: (node: Text) => void): string {
  let out = '';
  for (const node of nodes) {
    if (node instanceof Text) {
      out += node.data;
      seen?.(node);
    }
    // The root argument only matters for header and footer directly under body, which cannot occur inside a pre.
    else if (node instanceof Element && !isSkipped(node, node, profile)) {
      // A visible <br> is a line break in a pre; up to 0.2.21 it contributed nothing, so two lines read as one
      // joined word (0.2.22, found by an outside review 2026-10-02).
      if (node.name === 'br') out += '\n';
      // The Starlight profile reads an iframe by its title (iframeLink). What stands between its tags is shown by no
      // browser, inside a pre neither (0.3.0).
      else if (node.name !== 'iframe' || FOREIGN_NODES.has(node)) out += visibleCode(node.children, profile, seen);
    }
  }
  return out;
}

function isSkipped(el: Element, root: Element, profile: 'generic' | 'starlight' = 'generic', ignoreHidden = false): boolean {
  if (isSkippedTag(el) && !(profile === 'starlight' && el.name === 'iframe' && iframeLink(el))) return true;
  if (hasSkippedRole(el.attribs['role'])) return true;
  if (el.attribs['hidden'] !== undefined && !ignoreHidden) return true;
  const asideTitle = profile === 'starlight' && el.name === 'p' && hasClass(el, 'starlight-aside__title')
    && el.parent instanceof Element && el.parent.name === 'aside' && hasClass(el.parent, 'starlight-aside');
  if (el.attribs['aria-hidden'] === 'true' && !asideTitle) return true;
  // Expressive Code's terminal-frame label is UI text, not source code or a filename.
  if (profile === 'starlight' && el.name === 'span' && hasClass(el, 'sr-only')
    && el.parent instanceof Element && el.parent.name === 'figcaption'
    && ancestor(el, (node) => hasClass(node, 'expressive-code'))) return true;
  // header/footer are page chrome only when they sit directly under body (or the html root), not inside an
  // article, where they usually carry metadata that belongs to the content. An element of math that is called html or
  // body is no page (0.3.0).
  if ((el.name === 'header' || el.name === 'footer') && el.parent instanceof Element && (el.parent.name === 'body' || el.parent.name === 'html') && !FOREIGN_NODES.has(el.parent)) {
    return el !== root;
  }
  return false;
}

interface InlineRun {
  text: string;
  links: Link[];
  firstNode: AnyNode | null;
  /** The literal autolinks of the Markdown in the run, each with the place in `text` where it starts (maskRunLinks). */
  literals: Array<{ link: Link; at: number }>;
}

function newRun(): InlineRun {
  return { text: '', links: [], firstNode: null, literals: [] };
}

/** Masks the literal autolinks that stand in a hidden part of an address in the text of their block (0.3.1). markdown.ts
 * reads the source first, but there a line of a quotation, an emphasis or a tag can cut "https://user:" from the
 * "secret@host.example" behind it, while the text of the block shows them as one address. */
function maskRunLinks(ctx: Ctx, run: InlineRun): void {
  if (run.literals.length === 0 || ctx.hiddenIn === undefined) return;
  const hidden = ctx.hiddenIn(run.text);
  for (const { link, at } of run.literals) if (link.masked !== true && hidden(at)) link.masked = true;
}

/** Collects inline text of a node, recording links. Block-level descendants are treated as inline here. */
function inlineText(ctx: Ctx, node: ChildNode, run: InlineRun): void {
  if (node instanceof Text) {
    if (run.firstNode === null && node.data.trim() !== '') run.firstNode = node;
    run.text += node.data;
    noteText(ctx, node, node.data);
    return;
  }
  if (!(node instanceof Element)) return;
  if (isSkipped(node, ctx.root, ctx.profile)) return;
  if (run.firstNode === null && !REOPENED_NODES.has(node)) run.firstNode = node;
  if (node.name === 'br') {
    run.text += ' ';
    return;
  }
  if (node.name === 'img') {
    const alt = node.attribs['alt'];
    if (alt && alt.trim()) {
      run.text += ` ${alt} `;
      noteText(ctx, node, alt);
    }
    return;
  }
  // Read as inline text, the panels that are not shown would drop out with no trace (0.3.0).
  if (isStarlightTabs(ctx, node)) throw new HtmlExtractError('Starlight tabs inside a heading, a table cell or inline text cannot be compared.');
  if (ctx.profile === 'starlight' && node.name === 'iframe') {
    const link = iframeLink(node);
    if (link) {
      run.links.push(makeLink(ctx, link.title, link.src));
      run.text += link.title;
    }
    return;
  }
  if (node.name === 'a' && node.attribs['href'] !== undefined) {
    const inner = newRun();
    for (const child of node.children) inlineText(ctx, child, inner);
    const link = makeLink(ctx, inner.text, hrefOf(ctx, node));
    if (node.startIndex !== null && ctx.rendered?.maskedLinks.has(node.startIndex)) link.masked = true;
    if (node.startIndex !== null && ctx.rendered?.literalLinks.has(node.startIndex)) run.literals.push({ link, at: run.text.length });
    for (const l of inner.literals) run.literals.push({ link: l.link, at: run.text.length + l.at });
    run.links.push(link);
    for (const l of inner.links) run.links.push(l);
    run.text += inner.text;
    return;
  }
  if (isBlockEl(node)) run.text += ' ';
  for (const child of node.children) inlineText(ctx, child, run);
  if (isBlockEl(node)) run.text += ' ';
}

/** The written target of a link: the attribute, or for a link of the Markdown the target that render.ts keeps apart. */
function hrefOf(ctx: Ctx, a: Element): string {
  return (a.startIndex !== null ? ctx.rendered?.linkTargets.get(a.startIndex) : undefined) ?? a.attribs['href'] ?? '';
}

/** The target of a link, resolved once per written form. */
function resolved(ctx: Ctx, rawHref: string): string | null {
  let target = ctx.resolved.get(rawHref);
  if (target === undefined) {
    target = resolveHref(rawHref, ctx.base);
    ctx.resolved.set(rawHref, target);
  }
  return target;
}

/** Counts a link against MAX_LINK_TARGET_TOTAL while the document is read (0.3.0). Up to 0.2.77 the links were counted
 * when all of them had been made, so a page whose links pass the limit many times over could use up the memory first,
 * and a written target that resolves to a shorter one was not counted. The longer of the two counts. */
function countLink(ctx: Ctx, textLength: number, rawHref: string, target: string | null): void {
  ctx.linkChars += textLength + Math.max(rawHref.length, target?.length ?? 0);
  if (ctx.linkChars > MAX_LINK_TARGET_TOTAL) throw new LinkTotalError();
}

function makeLink(ctx: Ctx, text: string, rawHref: string): Link {
  const target = resolved(ctx, rawHref);
  const through = baseRefOf(ctx, rawHref, target);
  countLink(ctx, text.length, rawHref, target ?? through.baseRef ?? null);
  return { text: strictNormalize(text), ...shownField(text), rawHref, resolved: target, ...through };
}

/** Link.baseRef for a target that was not resolved, as an object to spread into the link: {} when the page declares no
 * relative <base href> or when it changes nothing for this target. */
function baseRefOf(ctx: Ctx, rawHref: string, target: string | null): { baseRef?: string | null } {
  if (ctx.relativeBase === null || target !== null) return {};
  let ref = ctx.baseRefs.get(rawHref);
  if (ref === undefined) {
    ref = referenceThrough(ctx.relativeBase, rawHref);
    ctx.baseRefs.set(rawHref, ref);
  }
  return ref !== null && relativeHrefRelation(ref, rawHref) === 'same' ? {} : { baseRef: ref };
}

function pushBlock(ctx: Ctx, partial: Omit<Block, 'loose' | 'numbers' | 'location'>, node: AnyNode, pathEl: Element): void {
  const raw = rawBlockOf(ctx, node);
  if (raw !== undefined) raw.blocks++;
  const block: Block = {
    ...partial,
    loose: looseNormalize(partial.text),
    numbers: extractNumbers(partial.text),
    // A Markdown document has no element path that its author would recognize.
    location: { line: lineOf(ctx, node), ...(ctx.rendered === null ? { path: pathOf(ctx, pathEl) } : {}), blockIndex: ctx.blocks.length },
  };
  ctx.blocks.push(block);
}

function flushRun(ctx: Ctx, run: InlineRun, container: Element, type: 'paragraph' | 'listItem' = 'paragraph', list?: ListInfo): void {
  const text = strictNormalize(run.text);
  if (text === '') return;
  const node = run.firstNode ?? container;
  maskRunLinks(ctx, run);
  pushBlock(ctx, { type, text, ...shownField(run.text), links: run.links, ...(type === 'listItem' && list ? { list } : {}) }, node, container);
}

/**
 * A link whose children hold a block element, such as a linked card (<a href><h2>..</h2><p>..</p></a>). Up to 0.2.29
 * inlineText flattened it into one run of text, so the card's heading stopped being a heading: a faithful Markdown
 * card (## [title](url)) failed with four errors, while a Markdown copy that wrote the title as a plain linked
 * paragraph passed, also under --strict (found on real sites, 2026-11-02). Such an anchor is now a container in the
 * walk (walkBlockAnchor). An anchor without href, or one with inline content only, is still inline text, and so is
 * one whose block children are all skipped.
 */
function isBlockAnchor(ctx: Ctx, el: Element): boolean {
  if (el.name !== 'a' || el.attribs['href'] === undefined) return false;
  if (isSkipped(el, ctx.root, ctx.profile)) return false;
  return holdsBlock(ctx, el);
}

/** Whether a block that is not left out stands in the element, as a child or inside inline elements only (0.3.0). */
function holdsBlock(ctx: Ctx, el: Element): boolean {
  let holds = ctx.holds.get(el);
  if (holds === undefined) {
    holds = el.children.some((c) => c instanceof Element && !isSkipped(c, ctx.root, ctx.profile) && (isBlockEl(c) || isStarlightTabs(ctx, c) || holdsBlock(ctx, c)));
    ctx.holds.set(el, holds);
  }
  return holds;
}

/** The children of an element as its container reads them: an inline element that holds a block, such as a <b> that was
 * left open in front of a list or a custom element around one, is a plain wrapper, and its own children stand in its
 * place (0.3.0). Up to 0.2.77 the page side read all the text in such an element as one paragraph. A link keeps its
 * element, because walkBlockAnchor puts the link on each block. */
function contents(ctx: Ctx, el: Element): ChildNode[] {
  const isWrapper = (c: ChildNode): c is Element =>
    c instanceof Element && !isBlockEl(c) && !isStarlightTabs(ctx, c) && !(c.name === 'a' && c.attribs['href'] !== undefined) && !isSkipped(c, ctx.root, ctx.profile) && holdsBlock(ctx, c);
  if (!el.children.some(isWrapper)) return el.children;
  const out: ChildNode[] = [];
  const add = (nodes: ChildNode[]): void => {
    for (const c of nodes) {
      if (isWrapper(c)) add(c.children);
      else out.push(c);
    }
  };
  add(el.children);
  return out;
}

function isStarlightTabs(ctx: Ctx, el: Element): boolean {
  return ctx.profile === 'starlight' && el.name === 'starlight-tabs';
}


/** Walks the children of a block anchor as blocks, then records the anchor's link on every block that came out of
 * it, with that block's own text as the link text, so a heading stays a heading of its depth and a paragraph a
 * paragraph. Markdown reads `## [t](u)` as a heading with the link t, which this matches exactly. */
function walkBlockAnchor(ctx: Ctx, a: Element): void {
  const start = ctx.blocks.length;
  walk(ctx, a);
  const rawHref = hrefOf(ctx, a);
  const target = resolved(ctx, rawHref);
  const through = baseRefOf(ctx, rawHref, target);
  const masked = a.startIndex !== null && ctx.rendered?.maskedLinks.has(a.startIndex) === true;
  for (let i = start; i < ctx.blocks.length; i++) {
    const block = ctx.blocks[i]!;
    countLink(ctx, block.text.length, rawHref, target ?? through.baseRef ?? null);
    block.links.unshift({ text: strictNormalize(block.text), ...(block.shown !== undefined ? { shown: block.shown } : {}), rawHref, resolved: target, ...through, ...(masked ? { masked } : {}) });
  }
}

/** In a list item, a link whose only content is one plain paragraph is the item's own text, as before: the item
 * stays a listItem and the link text is the paragraph text. Any other block anchor is a block child of the item. */
function isParagraphOnlyAnchor(ctx: Ctx, a: Element): boolean {
  const meaningful = contents(ctx, a).filter((c) => !(c instanceof Text && c.data.trim() === '') && !(c instanceof Element && isSkipped(c, ctx.root, ctx.profile)));
  const only = meaningful.length === 1 ? meaningful[0] : null;
  return only instanceof Element && only.name === 'p' && !holdsBlock(ctx, only);
}

function walk(ctx: Ctx, container: Element): void {
  // A container: inline runs between block children become paragraphs; block children recurse.
  let run = newRun();
  for (const child of contents(ctx, container)) {
    if (child instanceof Element && isSkipped(child, ctx.root, ctx.profile)) continue;
    if (child instanceof Element && (isBlockEl(child) || isBlockAnchor(ctx, child) || isStarlightTabs(ctx, child))) {
      flushRun(ctx, run, container);
      run = newRun();
      handleBlock(ctx, child);
    } else {
      inlineText(ctx, child, run);
    }
  }
  flushRun(ctx, run, container);
}

function handleBlock(ctx: Ctx, el: Element): void {
  if (el.name === 'a') {
    walkBlockAnchor(ctx, el);
    return;
  }
  if (isStarlightTabs(ctx, el)) {
    handleStarlightTabs(ctx, el);
    return;
  }
  const m = HEADING_RE.exec(el.name);
  if (m) {
    const run = newRun();
    for (const c of el.children) inlineText(ctx, c, run);
    const text = strictNormalize(run.text);
    maskRunLinks(ctx, run);
    if (text !== '') pushBlock(ctx, { type: 'heading', text, ...shownField(run.text), depth: Number(m[1]), links: run.links }, el, el);
    return;
  }
  if (el.name === 'p' || el.name === 'dt' || el.name === 'dd' || el.name === 'figcaption' || el.name === 'summary' || el.name === 'caption' || el.name === 'address') {
    if (holdsBlock(ctx, el)) {
      walk(ctx, el);
      return;
    }
    const run = newRun();
    for (const c of el.children) inlineText(ctx, c, run);
    flushRun(ctx, run, el);
    return;
  }
  if (el.name === 'pre') {
    const code = normalizeCode(ctx.profile === 'starlight' ? starlightCode(el) : visibleCode(el.children, ctx.profile, (t) => noteText(ctx, t, t.data)));
    // The shown text goes with a code block too (0.2.50, F29 of the outside review of 2026-12-05): a link around a <pre>
    // takes the block's text as its own, and that text showed a password after a tab whole.
    if (code.trim() !== '') pushBlock(ctx, { type: 'code', text: strictNormalize(code), ...shownField(code), code, links: [] }, el, el);
    return;
  }
  if (el.name === 'table') {
    handleTable(ctx, el);
    return;
  }
  if (LIST_TAGS.has(el.name)) {
    // A hidden item or list is skipped like any other hidden element (0.2.13; up to 0.2.12 it was read). The list is
    // read as a container (0.2.51, F30 of the outside review of 2026-12-05): up to 0.2.50 only li, ul and ol children
    // were read, so text, a paragraph, a heading or a div holding items directly inside a list vanished from the
    // comparison although a browser shows it. An li and a nested list are blocks of the container walk and reach
    // handleListItem and this branch as before.
    walk(ctx, el);
    return;
  }
  if (el.name === 'li') {
    handleListItem(ctx, el);
    return;
  }
  if (el.name === 'hr') return;
  // Generic container (div, section, article, blockquote, figure, details, header, footer, ...).
  walk(ctx, el);
}

/** The list an item belongs to: its parent, or the nearest list above it when only wrapper elements sit in between
 * (<ol><div><li>, 0.2.51, F30 of the outside review of 2026-12-05; a browser counts such an item in the list too).
 * An item inside another item, or a search that leaves the extraction root, has no such list and keeps its parent. */
function ownList(ctx: Ctx, li: Element): Element | null {
  for (let p: ParentNode | null = li.parent; p instanceof Element; p = p.parent) {
    if (LIST_TAGS.has(p.name)) return p;
    if (p.name === 'li' || p === ctx.root) return null;
  }
  return null;
}

/** The visible items of a list, in document order: its li children and those inside wrapper elements that are not
 * themselves lists or items (0.2.51, F30). */
function listItemsOf(ctx: Ctx, list: Element): Element[] {
  const out: Element[] = [];
  const visit = (nodes: ChildNode[]): void => {
    for (const c of nodes) {
      if (!(c instanceof Element) || isSkipped(c, ctx.root, ctx.profile)) continue;
      if (c.name === 'li') out.push(c);
      else if (!LIST_TAGS.has(c.name)) visit(c.children);
    }
  };
  visit(list.children);
  return out;
}

/**
 * Where an item sits in its list (0.2.13). Up to 0.2.12 a list item carried its text only, so a changed start
 * number, nesting level or task state passed unreported (found by an outside review 2026-09-26).
 */
function listInfo(ctx: Ctx, li: Element): ListInfo {
  const parent = li.parent instanceof Element ? (ownList(ctx, li) ?? li.parent) : null;
  const ordered = parent?.name === 'ol';
  let lists = 0;
  for (let p: ParentNode | null = li.parent; p instanceof Element; p = p.parent) {
    if (LIST_TAGS.has(p.name)) lists++;
    if (p === ctx.root) break;
  }
  const info: ListInfo = { ordered, depth: ctx.listBase + Math.max(0, lists - 1), checked: taskState(li, ctx.profile) };
  if (ordered && parent) {
    const reversed = parent.attribs['reversed'] !== undefined;
    const ordinal = listOrdinals(ctx, parent).get(li);
    // A reversed list's numbering is not compared (see listOrdinals); every item is left consistent instead of
    // comparing only the first one.
    if (ordinal !== undefined && !reversed) info.ordinal = ordinal;
  }
  return info;
}

/**
 * The numbers the visible items of a numbered list show, the way a browser's list counter counts them: from the
 * list's start, or from the item count for a reversed list without one, and an item's value attribute sets the
 * number from that item on. One pass per list, kept in ctx; the first version counted again for every item, and
 * a list of 20 000 items took seconds (found by an independent review before 0.2.13 was released). A reversed
 * list gives only its first item a number: Markdown has no reversed list and numbers every item from the first,
 * so the later numbers of a faithful Markdown copy can never match.
 */
function listOrdinals(ctx: Ctx, ol: Element): Map<Element, number> {
  const cached = ctx.ordinals.get(ol);
  if (cached) return cached;
  const out = new Map<Element, number>();
  const items = listItemsOf(ctx, ol);
  const reversed = ol.attribs['reversed'] !== undefined;
  const start = Number.parseInt(ol.attribs['start'] ?? '', 10);
  let n = Number.isFinite(start) ? start : reversed ? items.length : 1;
  items.forEach((item, i) => {
    const value = Number.parseInt(item.attribs['value'] ?? '', 10);
    if (Number.isFinite(value)) n = value;
    if (!reversed || i === 0) out.set(item, n);
    n += reversed ? -1 : 1;
  });
  // A reversed list only gives its first item a browser-shown number (see above); Markdown has no reversed list,
  // so the later numbers are never compared. Up to 0.2.15 that was silent; listInfo above now also leaves every
  // item's ordinal out, not only the ones already undefined (0.2.16, found by an outside review 2026-09-28).
  if (reversed && items.length > 0) {
    ctx.issues.push({ code: 'EXTRACTION_LIST_REVERSED_NOT_COMPARED', severity: 'info', message: 'This list is reversed. Its numbering is not compared, because Markdown has no reversed list to compare it against.', line: lineOf(ctx, ol) });
  }
  ctx.ordinals.set(ol, out);
  return out;
}

/** The state of the item's own checkbox, not one inside a nested list: true, false, or null without one. A
 * checkbox hidden by the hidden or aria-hidden attribute, or wrapped in a hidden ancestor, is skipped like any
 * other hidden content: its subtree is never pushed onto the stack, so an earlier hidden checkbox cannot answer
 * for a later visible one (0.2.16, found by an outside review 2026-09-28). */
function taskState(li: Element, profile: 'generic' | 'starlight' = 'generic'): boolean | null {
  const stack: ChildNode[] = [...li.children].reverse();
  while (stack.length > 0) {
    const node = stack.pop()!;
    // A <template> element's content is inert: the browser never renders it as part of the document, the
    // same reason hiddenInPage below treats it like a hidden ancestor for the main extraction. taskState had
    // no matching check, so a checkbox sitting in a <template> answered for a later, real checkbox in the
    // same item (found by an outside review 2026-09-28).
    if (!(node instanceof Element) || LIST_TAGS.has(node.name)) continue;
    // The checkbox itself is the one skipped tag whose state is wanted; a hidden one is still ignored.
    if (node.name === 'input' && !FOREIGN_NODES.has(node) && (node.attribs['type'] ?? '').toLowerCase() === 'checkbox') {
      // The checkbox's own role counts as well: a checkbox with an excluded role (navigation, dialog and the rest of
      // SKIP_ROLES) is left out like any other element with that role, so it cannot answer for the item (MP-10).
      if (hiddenAttr(node) || hasSkippedRole(node.attribs['role'])) continue;
      return node.attribs['checked'] !== undefined;
    }
    // Every other subtree the extraction leaves out (a form, a nav, a template, a role such as navigation, hidden
    // and aria-hidden) is never walked, so a checkbox inside one cannot answer for the item (0.2.22, found by an
    // outside review 2026-10-02).
    if (isSkipped(node, node, profile)) continue;
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
  return null;
}

function handleListItem(ctx: Ctx, li: Element): void {
  // The item's own inline text (and inline text of a leading <p>) becomes one listItem block; nested lists
  // and other block children recurse.
  const info = listInfo(ctx, li);
  let run = newRun();
  let ownFlushed = false;
  for (const child of contents(ctx, li)) {
    if (child instanceof Element && isSkipped(child, ctx.root, ctx.profile)) continue;
    const blockAnchor = child instanceof Element && isBlockAnchor(ctx, child) && !isParagraphOnlyAnchor(ctx, child);
    // An item with no text of its own that starts with a heading, code or a table carries its list context on that
    // first block, as the Markdown side does for the first child of an item (MP-06).
    let leading = false;
    if (child instanceof Element && (isBlockEl(child) || blockAnchor || isStarlightTabs(ctx, child))) {
      if (!ownFlushed && child.name === 'p' && !holdsBlock(ctx, child) && strictNormalize(run.text) === '') {
        for (const c of child.children) inlineText(ctx, c, run);
        if (run.firstNode === null) run.firstNode = child;
        continue;
      }
      if (!ownFlushed) {
        const pushed = ctx.blocks.length;
        flushRun(ctx, run, li, 'listItem', info);
        leading = ctx.blocks.length === pushed && (HEADING_RE.test(child.name) || child.name === 'pre' || child.name === 'table');
        ownFlushed = true;
        run = newRun();
      } else {
        flushRun(ctx, run, li, 'paragraph');
        run = newRun();
      }
      const first = ctx.blocks.length;
      handleBlock(ctx, child);
      const lead = ctx.blocks[first];
      if (leading && lead && ctx.blocks.length > first && lead.list === undefined) lead.list = { ...info };
    } else {
      inlineText(ctx, child, run);
    }
  }
  flushRun(ctx, run, li, ownFlushed ? 'paragraph' : 'listItem', info);
}

/** Read only recognized direct line wrappers; a shape that is not recognized falls back to visibleCode over all
 * children, so extra non-whitespace code children are never discarded by the shape test. Elements isSkipped
 * excludes are left out in every path, as in the generic profile. */
function starlightCode(pre: Element): string {
  if (!ancestor(pre, (node) => hasClass(node, 'expressive-code'))) return visibleCode(pre.children, 'starlight');
  const meaningful = pre.children.filter((node) => !(node instanceof Text && !node.data.trim()));
  const code = meaningful.length === 1 ? meaningful[0] : null;
  if (!(code instanceof Element) || code.name !== 'code') return visibleCode(pre.children, 'starlight');
  // The specialized shape below reads code.children directly and never passes through visibleCode, so a
  // hidden or aria-hidden <code> wrapper (the whole block, not one .ec-line inside it) was never checked and
  // its lines were exported as if visible (found by an outside review 2026-09-28). A hidden wrapper has no
  // visible code at all, the same outcome visibleCode itself gives a hidden element anywhere else.
  if (isSkipped(code, code, 'starlight')) return '';
  const lines = code.children.filter((node) => !(node instanceof Text && !node.data.trim()));
  if (lines.length === 0 || !lines.every((node) => node instanceof Element && node.name === 'div' && hasClass(node, 'ec-line'))) return visibleCode(pre.children, 'starlight');
  // A gutter (line numbers from a plugin) sits beside the code as a direct child of the line; it is not code text.
  const gutter = (node: ChildNode) => node instanceof Element && node.name === 'div' && hasClass(node, 'gutter');
  // starlight-llms-txt prefixes + or - to ins and del lines when the block has a language other than diff. The page
  // shows those lines only through styling, so the marker is in the export and not in the HTML text.
  const language = pre.attribs['data-language'];
  const diffMarkers = Boolean(language) && language !== 'diff'
    && lines.some((line) => line instanceof Element && (hasClass(line, 'ins') || hasClass(line, 'del')));
  // A line hidden with the hidden attribute is not exported either: up to 0.2.15 every .ec-line reached the text
  // regardless of visibility (0.2.16, found by an outside review 2026-09-28).
  const visibleLines = lines.filter((line) => !(line instanceof Element && isSkipped(line, line, 'starlight')));
  return visibleLines.map((line) => starlightLineText((line as Element).children.filter((node) => !gutter(node)), line as Element, diffMarkers)).join('\n');
}

/** One Expressive Code line as starlight-llms-txt exports it. The marker goes before the first text of the first
 * span that is not an indent span; a line whose first such span does not start with text gets no marker. */
function starlightLineText(children: ChildNode[], line: Element, diffMarkers: boolean): string {
  const inserted = hasClass(line, 'ins');
  if (!diffMarkers || !(inserted || hasClass(line, 'del'))) return visibleCode(children, 'starlight');
  const target = firstNonIndentSpan(children)?.children[0];
  if (!(target instanceof Text)) return visibleCode(children, 'starlight');
  let out = '';
  const collect = (nodes: ChildNode[]): void => {
    for (const node of nodes) {
      if (node instanceof Text) out += (node === target ? (inserted ? '+' : '-') : '') + node.data;
      else if (node instanceof Element && !isSkipped(node, node, 'starlight')) {
        if (node.name === 'br') out += '\n';
        else if (node.name !== 'iframe') collect(node.children);
      }
    }
  };
  collect(children);
  return out;
}

/** The first span without the indent class in document order, the element hast-util-select finds for
 * `span:not(.indent)` inside a line. */
function firstNonIndentSpan(nodes: ChildNode[]): Element | null {
  for (const node of nodes) {
    // An element the code text leaves out cannot carry the marker (0.2.51, F34 of the outside review of 2026-12-05):
    // collect() in starlightLineText skips it, so a marker bound to its text vanished with it.
    if (!(node instanceof Element) || isSkipped(node, node, 'starlight')) continue;
    if (node.name === 'span' && !hasClass(node, 'indent')) return node;
    const inner = firstNonIndentSpan(node.children);
    if (inner) return inner;
  }
  return null;
}

/** Starlight's Markdown exporter represents every tab as a labelled list item, including inactive panels. */
function handleStarlightTabs(ctx: Ctx, component: Element): void {
  // A tab counts only when nothing between it and the component hides it. A panel counts only as a direct child of
  // the component, the structure Starlight itself queries (':scope > [role="tabpanel"]'). A tab or panel inside a
  // hidden, aria-hidden or otherwise skipped wrapper stays hidden like any other content.
  const shown = (node: Element): boolean => {
    for (let cur: ParentNode | null = node; cur instanceof Element && cur !== component; cur = cur.parent) {
      if (isSkipped(cur, ctx.root, ctx.profile)) return false;
    }
    return true;
  };
  const own = (node: Element) => ancestor(node, (parent) => parent.name === 'starlight-tabs') === component;
  const tabs = selectAll('[role="tab"]', component).filter((node) => own(node) && shown(node));
  const panels = component.children.filter((node): node is Element => node instanceof Element && node.attribs.role === 'tabpanel'
    && !isSkipped(node, ctx.root, ctx.profile, true));
  if (!tabs.length || tabs.length !== panels.length) throw new HtmlExtractError('Starlight tabs need one panel per tab.');
  const panelById = new Map<string, Element>();
  for (const panel of panels) {
    const id = panel.attribs.id;
    if (!id || panelById.has(id)) throw new HtmlExtractError('Starlight panel identifiers are missing or ambiguous.');
    panelById.set(id, panel);
  }
  const controlNodes = new Set<Element>([...tabs, ...panels]);
  // Unknown content beside the tab controls/panels must not disappear from the comparison.
  const validateWrapper = (node: ChildNode): void => {
    if (node instanceof Text) {
      if (node.data.trim()) throw new HtmlExtractError('Unexpected text outside Starlight tab labels and panels.');
      return;
    }
    if (!(node instanceof Element) || controlNodes.has(node)) return;
    if (isSkipped(node, ctx.root, ctx.profile)) return;
    if (node.name === 'iframe') throw new HtmlExtractError('Unexpected content outside Starlight tab labels and panels.');
    // An image with alt text is visible text for inlineText, and it has no child that could carry the check on
    // (0.2.51, F36 of the outside review of 2026-12-05).
    if (node.name === 'img' && (node.attribs['alt'] ?? '').trim() !== '') throw new HtmlExtractError('Unexpected content outside Starlight tab labels and panels.');
    for (const child of node.children) validateWrapper(child);
  };
  for (const child of component.children) validateWrapper(child);
  const used = new Set<Element>();
  const ids = new Set<string>();
  for (const tab of tabs) {
    const id = tab.attribs.id;
    const target = tab.attribs['aria-controls'] ?? (tab.attribs.href?.startsWith('#') ? tab.attribs.href.slice(1) : undefined);
    if (!id || ids.has(id) || !target) throw new HtmlExtractError('Starlight tab identifiers are missing or ambiguous.');
    ids.add(id);
    const panel = panelById.get(target);
    if (!panel || panel.attribs['aria-labelledby'] !== id || used.has(panel)) throw new HtmlExtractError('Starlight tab/panel association is missing or ambiguous.');
    used.add(panel);
    // Only the associated panel's initial visibility is bypassed. Hidden descendants remain hidden.
    const label = newRun();
    for (const child of tab.children) inlineText(ctx, child, label);
    if (!strictNormalize(label.text)) throw new HtmlExtractError('Starlight tab label is empty.');
    flushRun(ctx, label, tab, 'listItem', { ordered: false, depth: ctx.listBase, checked: null });
    ctx.listBase++;
    walk(ctx, panel);
    ctx.listBase--;
  }
}

/** Whether a table cell carries a rowspan or colspan that actually spans more than one row or column; an
 * absent or "1" value is the default and is not a span. An empty or unparseable value is treated as a span,
 * because a plain grid reading cannot tell what it means either (Number.parseInt gives NaN for both). A
 * rowspan of 0 is a span, a colspan of 0 is not (see the comment inside). */
function hasSpan(el: Element): boolean {
  // rowspan="0" is a distinct HTML value: the cell extends through every remaining row of its row group, so
  // it moves a following row's cell into a different column just as rowspan="2" does, but it was read as
  // n > 1 like an ordinary count and 0 failed that test (found by an outside review 2026-09-28). colspan has
  // no such magic zero value in the HTML parsing algorithm, so its own zero stays "not a span".
  const spans = (attr: string, zeroIsSpan: boolean): boolean => {
    const v = el.attribs[attr];
    if (v === undefined) return false;
    const n = Number.parseInt(v, 10);
    if (!Number.isFinite(n)) return true;
    return n > 1 || (zeroIsSpan && n === 0);
  };
  return spans('rowspan', true) || spans('colspan', false);
}

// The parts of a table's structure.
const TABLE_PART_TAGS = new Set(['caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']);

function handleTable(ctx: Ctx, table: Element): void {
  // What does not belong to the table structure is not here: the parser has moved it in front of the table (0.3.0).
  // The caption is content: a paragraph before the table, the way a Markdown table's title has to be written. Up to
  // 0.2.12 it was dropped with its text, numbers and links (found by an outside review 2026-09-26).
  for (const child of table.children) {
    if (child instanceof Element && child.name === 'caption' && !isSkipped(child, ctx.root, ctx.profile)) {
      const run = newRun();
      for (const c of child.children) inlineText(ctx, c, run);
      flushRun(ctx, run, child);
    }
  }
  // Hidden rows, row groups and cells are skipped like any other hidden element (0.2.13; up to 0.2.12 they were read).
  const shown = (tr: Element): boolean => {
    for (let cur: ParentNode | null = tr; cur instanceof Element && cur !== table; cur = cur.parent) {
      if (isSkipped(cur, ctx.root, ctx.profile)) return false;
    }
    return true;
  };
  const rows = selectAll('tr', table).filter((tr) => !FOREIGN_NODES.has(tr) && closestTable(tr) === table && shown(tr));
  // A rowspan or colspan moves a cell's value into a column a plain row/column reading does not predict, so the
  // table body is not compared, the way a footnote's content is not: the block is still pushed, so it keeps
  // aligning with its Markdown counterpart instead of showing up as a missing and an added block, but compare.ts
  // skips the cell-by-cell check for it once it sees the flag (0.2.16, found by an outside review 2026-09-28); the
  // caption above is unaffected and stays compared either way.
  const spanned = rows.some((tr) => tr.children.some((c) => c instanceof Element && (c.name === 'td' || c.name === 'th') && !isSkipped(c, ctx.root, ctx.profile) && hasSpan(c)));
  if (spanned) {
    ctx.issues.push({ code: 'EXTRACTION_TABLE_SPAN_NOT_COMPARED', severity: 'info', message: 'A table cell carries a rowspan or colspan attribute. A plain row/column reading cannot place its value reliably, so the table body was not compared.', line: lineOf(ctx, table) });
  }
  const cells: string[][] = [];
  const cellsShown: string[][] = [];
  let anyShown = false;
  const links: Link[] = [];
  for (const tr of rows) {
    const row: string[] = [];
    const rowShown: string[] = [];
    for (const cell of tr.children) {
      if (cell instanceof Element && (cell.name === 'td' || cell.name === 'th') && !isSkipped(cell, ctx.root, ctx.profile)) {
        const run = newRun();
        for (const c of cell.children) inlineText(ctx, c, run);
        maskRunLinks(ctx, run);
        row.push(strictNormalize(run.text));
        const shownCell = shownNormalize(run.text);
        if (shownCell !== undefined) anyShown = true;
        rowShown.push(shownCell ?? row[row.length - 1]!);
        for (const l of run.links) links.push(l);
      }
    }
    if (row.length > 0) {
      cells.push(row);
      cellsShown.push(rowShown);
    }
  }
  if (cells.length === 0) return;
  const text = cells.map((r) => r.join(' | ')).join(' \n ');
  const shownTable = anyShown ? { shown: strictNormalize(cellsShown.map((r) => r.join(' | ')).join(' \n ')), cellsShown } : {};
  pushBlock(ctx, { type: 'table', text: strictNormalize(text), ...shownTable, cells, links, ...(spanned ? { spanned: true } : {}) }, table, table);
}

function closestTable(el: Element): Element | null {
  let cur: AnyNode | null = el.parent;
  while (cur) {
    if (cur instanceof Element && cur.name === 'table') return cur;
    cur = cur.parent;
  }
  return null;
}

/** Whether the page hides an element: it or an ancestor carries hidden or aria-hidden, or sits in a template. */
function hiddenInPage(el: Element): boolean {
  for (let cur: ParentNode | null = el; cur instanceof Element; cur = cur.parent) {
    if (hiddenAttr(cur) || (cur.name === 'template' && !FOREIGN_NODES.has(cur))) return true;
  }
  return false;
}

/** Whether the element, or any ancestor, is a subtree the extraction leaves out (navigation, a dialog, a banner
 * role and the rest of isSkipped). A candidate root inside one is page chrome, not main content. A plain <form> is
 * the one exception: a page-wide form (ASP.NET WebForms) wraps the real content, so a candidate inside it is kept
 * (the maintainer's decision of 2026-10-02). A form with a left-out role still counts. */
function inExcludedSubtree(el: Element): boolean {
  for (let cur: ParentNode | null = el; cur instanceof Element; cur = cur.parent) {
    if (cur.name === 'form' && !FOREIGN_NODES.has(cur) && cur !== el && !hasSkippedRole(cur.attribs['role'])) continue;
    if (isSkipped(cur, el)) return true;
  }
  return false;
}

/** The selector as an error names it. One that holds an at sign is read as an address: the reading a link target gets,
 * or everything up to the last at sign as ***, so a selector that is a pasted URL with a password never reaches a
 * report whole (0.2.43). */
function selectorValue(selector: string): string {
  return maskEnteredValue(selector, 'selector');
}

/** The elements whose content the parser reads as text up to their own end tag. */
const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);

/** Reports a </script> or the like that the Markdown writes in a code span or as escaped text inside an open <script>
 * (0.2.51, F6). HTML reads it as text, so the element goes on and hides what follows, while a Markdown reader that removes
 * such tags, as GitHub does, shows it. */
function reportShownEndTags(doc: Document, rendered: Rendered, issues: ExtractionIssue[]): void {
  const stack: ChildNode[] = [...doc.children];
  while (stack.length > 0) {
    const el = stack.pop()!;
    if (!(el instanceof Element)) continue;
    for (const c of el.children) stack.push(c);
    if (!RAW_TEXT_TAGS.has(el.name) || FOREIGN_NODES.has(el)) continue;
    const text = el.children[0];
    if (!(text instanceof Text) || text.startIndex === null) continue;
    const written = rendered.html.slice(text.startIndex, (text.endIndex ?? text.startIndex) + 1);
    const at = text.startIndex + written.toLowerCase().indexOf(`&lt;/${el.name}`);
    if (at < text.startIndex || rendered.raws.some((r) => at >= r.start && at < r.end)) continue;
    const line = rendered.stretches[lastAtOrBefore(rendered.stretches, at, (s) => s.start)]?.line;
    issues.push({ code: 'MARKDOWN_INLINE_HTML_UNSUPPORTED', severity: 'warning', message: `A </${el.name}> in a code span or in escaped text does not end the left-out inline <${el.name}>, because HTML reads it as text. The text after it was left out until a </${el.name}> that HTML reads ends the element, as in a browser.`, line, excerpt: excerpt(text.data) });
  }
}

/** Finds the footnotes of rendered Markdown that stand in no left-out element. The comment of one inside an element that
 * the parser reads as raw text, such as an xmp, is no comment of the tree, and that footnote counts as shown. */
function findShownFootnotes(root: Element, rendered: Rendered): void {
  for (const at of rendered.footnotes.keys()) rendered.shownFootnotes.add(at);
  const stack: Array<[ChildNode, boolean]> = root.children.map((c) => [c, false]);
  while (stack.length > 0) {
    const [node, hidden] = stack.pop()!;
    if (node instanceof Comment && node.startIndex !== null && hidden) rendered.shownFootnotes.delete(node.startIndex);
    if (!(node instanceof Element)) continue;
    const skipped = hidden || isSkipped(node, root);
    for (const c of node.children) stack.push([c, skipped]);
  }
}

/** The body of a document, or null for a page of frames. */
function bodyOf(doc: Document): Element | null {
  const named = (nodes: ChildNode[], name: string): Element | undefined => nodes.find((n): n is Element => n instanceof Element && n.name === name);
  return named(named(doc.children, 'html')?.children ?? [], 'body') ?? null;
}

function pickRoot(doc: Document, selector: string | undefined, notes: string[], issues: ExtractionIssue[]): { root: Element; strategy: string; confidence: 'high' | 'low' } {
  if (selector) {
    let matches: Element[];
    try {
      matches = (selectAll(selector, doc.children) as AnyNode[]).filter((n): n is Element => n instanceof Element);
    } catch (err) {
      // The parser's message quotes the selector, so it is capped like the value (0.2.39, found by an outside review 2026-11-14).
      // It quotes a piece of it in lower case or from the middle, where no masking can tell what the piece was, so a
      // selector that holds a URL with a credential or a query value gets no quotation at all.
      // An at sign alone is enough (0.2.43, PF5 of the second outside masking run): the parser's message quotes the
      // text around it in lower case, and the value it names is masked by the reading a link target gets.
      const quotes = selector.includes('@') || redactText(selector) !== stripControlChars(selector);
      throw new HtmlExtractError(`Invalid selector: ${quotes ? 'the selector is not repeated, because it holds a URL with user information, a query value or a fragment' : capValue((err as Error).message)}`, selectorValue(selector));
    }
    if (matches.length === 0) throw new HtmlExtractError('Selector matched no element.', selectorValue(selector));
    // The selector is read as an address before it is cut to 120 characters (0.2.47): a cut that fell inside a password
    // left a part of it with no at sign to recognize, and a selector that was written without a scheme showed whole.
    const shown = capValue(redactText(selectorValue(selector)));
    if (matches.length > 1) notes.push(`Selector "${shown}" matched ${matches.length} elements. The first in document order was used.`);
    return { root: matches[0] as Element, strategy: `selector:${shown}`, confidence: 'high' };
  }
  // A candidate the page hides is not its main content. Up to 0.2.12 the first candidate was taken as it was, so a
  // hidden <main> before the visible one was compared in its place and the visible content not at all. Candidates
  // that do not sit inside one another are separate content, and only the first is compared, so that is a warning;
  // one nested inside another (an <article> inside an <article>) is part of it (found by an outside review 2026-09-26).
  for (const tag of ['main', 'article', '[role=main]']) {
    // A main or an article in svg or math is an element of that namespace and no main content (0.3.0).
    const matches = (selectAll(tag, doc.children) as AnyNode[]).filter((n): n is Element => n instanceof Element && !FOREIGN_NODES.has(n));
    const shown = matches.filter((el) => !hiddenInPage(el));
    // A candidate inside excluded content, such as an <article> inside a <nav>, is left out the same way: up to
    // 0.2.21 it became the root and the real body was never compared (0.2.22, found by an outside review 2026-10-02).
    const visible = shown.filter((el) => !inExcludedSubtree(el));
    // The name as the messages write it: an element name in angle brackets, a selector as it is ("<[role=main]>" is no element).
    const shownTag = tag.startsWith('[') ? tag : `<${tag}>`;
    if (matches.length > shown.length) notes.push(`${matches.length - shown.length} hidden ${shownTag} element(s) were not used as the main content.`);
    if (shown.length > visible.length) notes.push(`${shown.length - visible.length} ${shownTag} element(s) inside left-out content (navigation, a form, a dialog and the like) were not used as the main content.`);
    if (visible.length >= 1) {
      const set = new Set(visible);
      const outer = visible.filter((el) => {
        for (let cur: ParentNode | null = el.parent; cur instanceof Element; cur = cur.parent) if (set.has(cur)) return false;
        return true;
      });
      if (outer.length > 1) {
        issues.push({ code: 'EXTRACTION_MULTIPLE_ROOTS', severity: 'warning', message: `${outer.length} visible ${shownTag} elements that do not contain one another were found. Only the first in document order was compared. Use --selector to choose the content.` });
      } else if (visible.length > 1) {
        notes.push(`${visible.length} ${shownTag} elements found, nested inside the first. The first was used.`);
      }
      return { root: outer[0] as Element, strategy: tag, confidence: 'high' };
    }
  }
  // The parser adds a body where the source writes none. Such a body has no place in the source and is not used: a file
  // with no <body> tag and no candidate is not a page this tool can tell the content of.
  const body = bodyOf(doc);
  if (body !== null && body.startIndex !== null) {
    notes.push('No eligible visible main-content element was found. The extraction fell back to <body> with lower confidence.');
    return { root: body, strategy: 'body-fallback', confidence: 'low' };
  }
  throw new HtmlExtractError('Document has no <body> element.');
}

/** The parser opened formatting elements again more often than the limit allows (ParseReopenStop). */
export class HtmlReopenError extends HtmlExtractError {}

/** The nesting limit was exceeded. A subclass so a caller that otherwise tolerates a parse failure (raw HTML
 * inside Markdown) can tell a limit from any other failure and let the limit through. */
export class HtmlDepthError extends HtmlExtractError {
  /** `atLeast`: the parse stopped at this depth (ParseDepthStop), so the document is nested this deep or deeper. */
  constructor(readonly depth: number, readonly limit: number, readonly atLeast = false) {
    super(`HTML nesting depth ${depth} exceeds the limit of ${limit} levels. ${atLeast ? 'The parse stopped at that depth and the' : 'The'} comparison was not run.`);
  }
}

/** The scheme of a base address that a browser does not use. */
const UNUSED_BASE = /^(?:data|javascript):/i;

export function extractHtml(source: string, options: HtmlExtractOptions = {}): Extraction {
  const profile = options.profile ?? 'generic';
  if (profile !== 'generic' && profile !== 'starlight') throw new HtmlExtractError('Unknown HTML profile.');
  const maxDepth = options.maxDepth ?? MAX_NESTING_DEPTH;
  const rendered = options.rendered ?? null;
  // The parse itself stops at a tree far past the limit (tree.ts), so a page nested a hundred thousand levels is rejected
  // once the parse reaches that depth; one nested less deep is read whole and reported exactly.
  let doc: Document;
  try {
    doc = parseHtmlDocument(source, maxDepth);
  } catch (err) {
    if (err instanceof ParseDepthStop) throw new HtmlDepthError(err.depth, maxDepth, true);
    if (err instanceof ParseReopenStop) throw new HtmlReopenError(err.message);
    throw err;
  }
  // The body tag of rendered Markdown is none of the document's own, so it is no level of nesting either.
  const renderedBody = rendered === null ? null : bodyOf(doc);
  if (renderedBody !== null) renderedBody.startIndex = null;
  // Before any selector runs: the selector engine and the extraction below both recurse over the tree.
  const depth = nestingDepth(doc, rendered?.uncounted);
  if (depth > maxDepth) throw new HtmlDepthError(depth, maxDepth);
  const notes: string[] = [];
  const issues: ExtractionIssue[] = [];
  // Only the <base> the browser acts on sets the base: the first one with an href that is an HTML element of the document.
  // One in svg or math belongs to that namespace, and one in a template is not part of the document (0.3.0).
  const baseEl = (selectAll('base[href]', doc.children) as AnyNode[]).find((n): n is Element => n instanceof Element && !FOREIGN_NODES.has(n)
    && ancestor(n, (p) => p.name === 'template' && !FOREIGN_NODES.has(p)) === null) ?? null;
  let base: string | null = options.baseUrl ?? null;
  // The page declares a base of its own (0.2.47): the Markdown side cannot know it.
  let declaredBase = false;
  // Its <base href> is relative and there is no address to resolve it against: a target is then read through it as far as
  // that can be told without the address (0.3.1; up to 0.3.0 such a base was passed over in silence).
  let relativeBase: string | null = null;
  if (baseEl instanceof Element && baseEl.attribs['href']) {
    const written = baseEl.attribs['href'];
    const resolved = resolveHref(written, base);
    // A browser passes over a base whose scheme is data or javascript and uses the address of the page (0.3.0).
    if (resolved && !UNUSED_BASE.test(resolved)) {
      declaredBase = true;
      base = resolved;
    } else if (resolved === null && base === null && URL.canParse(written, 'https://base.invalid/')) relativeBase = written;
  }
  if (rendered !== null) reportShownEndTags(doc, rendered, issues);
  const { root, strategy, confidence } = renderedBody === null ? pickRoot(doc, options.selector, notes, issues) : { root: renderedBody, strategy: 'markdown', confidence: 'high' as const };
  // The body of rendered Markdown is a plain container: a header or footer under it is not page chrome (isSkipped).
  if (renderedBody !== null) renderedBody.name = 'div';
  if (rendered !== null && rendered.footnotes.size > 0) findShownFootnotes(root, rendered);
  const lineStarts = [0];
  // A line break is LF, CRLF or a lone CR, as the Markdown parser counts them: the CR of a CRLF pair is not a second one.
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    if (c === 10 || (c === 13 && source.charCodeAt(i + 1) !== 10)) lineStarts.push(i + 1);
  }
  if (profile === 'starlight') notes.push('Starlight profile: all associated tab panels are compared, including inactive panels. Expressive Code line boundaries and aside titles are retained.');
  const ctx: Ctx = { profile, base, source, lineStarts, blocks: [], notes, root, listBase: 0, ordinals: new Map(), segments: new Map(), paths: new Map(), issues, rendered, hiddenIn: options.hiddenIn, relativeBase, baseRefs: new Map(), resolved: new Map(), holds: new Map(), linkChars: 0 };
  // A selector that picks a heading, list item, table or pre keeps that block type, so the root goes
  // through handleBlock. Every other root is read as a container, a list included. Since 0.2.51 (F30 of the outside
  // review of 2026-12-05) handleBlock's list branch is the container walk as well, so a root list and a nested list
  // lose nothing either way.
  if (rendered === null && (HEADING_RE.test(root.name) || root.name === 'li' || root.name === 'table' || root.name === 'pre' || (profile === 'starlight' && root.name === 'starlight-tabs'))) handleBlock(ctx, root);
  // A body or html tag in raw HTML gives its attributes to the page, so a hidden one hides the whole document (0.3.0).
  else if (renderedBody === null || !hiddenInPage(renderedBody)) walk(ctx, root);
  // A link that the page's own <base href> sends to another address than the caller's base does is marked, because the
  // comparison cannot tell where the same text points on a side that has no base (compare.ts, 0.2.47). Up to 0.3.0 it was
  // marked only when the caller gave no base for this side.
  if (declaredBase) {
    const without = new Map<string, string | null>();
    for (const b of ctx.blocks) {
      for (const l of b.links) {
        if (!without.has(l.rawHref)) without.set(l.rawHref, resolveHref(l.rawHref, options.baseUrl ?? null));
        if (l.resolved !== null && l.resolved !== without.get(l.rawHref)) l.viaDeclaredBase = true;
      }
    }
  }
  // The written <base href> is read too: its resolved form has lost the backslash that marks the shape.
  markBaseMaskedLinks(ctx.blocks, [options.baseUrl, base, baseEl instanceof Element ? baseEl.attribs['href'] : null], options.baseMasked ?? false, { base: options.baseUrl, shown: options.shownBase });
  return { blocks: ctx.blocks, strategy: profile === 'generic' ? strategy : `${strategy};profile:starlight`, confidence, notes, issues };
}
